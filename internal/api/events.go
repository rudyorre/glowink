package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/rudyorre/glowink/internal/auth"
	"github.com/rudyorre/glowink/internal/index"
)

const (
	defaultEventPollInterval      = 2 * time.Second
	defaultEventKeepaliveInterval = 25 * time.Second
)

// VaultEvent is streamed over GET /api/events as Server-Sent Events (event: vault).
type VaultEvent struct {
	Type    string   `json:"type"`
	Path    string   `json:"path,omitempty"`
	ETag    string   `json:"etag,omitempty"`
	From    string   `json:"from,omitempty"`
	To      string   `json:"to,omitempty"`
	Updated []string `json:"updated,omitempty"`
	Deleted []string `json:"deleted,omitempty"`
}

type eventSubscriber struct {
	ch    chan VaultEvent
	scope *auth.TokenScope
}

type eventHub struct {
	mu                sync.Mutex
	subs              map[*eventSubscriber]struct{}
	watchStop         chan struct{}
	done              chan struct{}
	closed            bool
	pollInterval      time.Duration
	keepaliveInterval time.Duration
	syncFn            func() (index.VaultChanges, error)
}

func newEventHub(syncFn func() (index.VaultChanges, error)) *eventHub {
	return &eventHub{
		subs:              make(map[*eventSubscriber]struct{}),
		done:              make(chan struct{}),
		pollInterval:      defaultEventPollInterval,
		keepaliveInterval: defaultEventKeepaliveInterval,
		syncFn:            syncFn,
	}
}

func (h *eventHub) setPollInterval(d time.Duration) {
	if d <= 0 {
		return
	}
	h.mu.Lock()
	h.pollInterval = d
	h.mu.Unlock()
}

func (h *eventHub) close() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	close(h.done)
	if h.watchStop != nil {
		close(h.watchStop)
		h.watchStop = nil
	}
	h.mu.Unlock()
}

func (h *eventHub) subscribe(scope *auth.TokenScope) (*eventSubscriber, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return nil, false
	}
	sub := &eventSubscriber{
		ch:    make(chan VaultEvent, 32),
		scope: scope,
	}
	h.subs[sub] = struct{}{}
	if len(h.subs) == 1 && h.syncFn != nil && h.watchStop == nil {
		stop := make(chan struct{})
		h.watchStop = stop
		interval := h.pollInterval
		go h.watchLoop(stop, interval)
	}
	return sub, true
}

func (h *eventHub) unsubscribe(sub *eventSubscriber) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.subs, sub)
	if len(h.subs) == 0 && h.watchStop != nil {
		close(h.watchStop)
		h.watchStop = nil
	}
}

func (h *eventHub) publish(ev VaultEvent) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for sub := range h.subs {
		select {
		case sub.ch <- ev:
		default:
			// Slow consumer: drop oldest buffered event so latest state is never blocked.
			select {
			case <-sub.ch:
			default:
			}
			select {
			case sub.ch <- ev:
			default:
			}
		}
	}
}

func (h *eventHub) watchLoop(stop <-chan struct{}, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			return
		case <-h.done:
			return
		case <-ticker.C:
			changes, err := h.syncFn()
			if err != nil || changes.Empty() {
				continue
			}
			h.publish(VaultEvent{
				Type:    "vault_changed",
				Updated: changes.Updated,
				Deleted: changes.Deleted,
			})
		}
	}
}

func (s *Server) filterEventForScope(ev VaultEvent, scope *auth.TokenScope) (VaultEvent, bool) {
	if scope == nil || !scope.IsRestricted() {
		return ev, true
	}

	switch ev.Type {
	case "connected":
		return ev, true
	case "note_updated":
		if !scope.AllowPath(ev.Path) || s.existingNoteOptedOut(ev.Path, scope) {
			return VaultEvent{}, false
		}
		return ev, true
	case "note_deleted":
		if !scope.AllowPath(ev.Path) {
			return VaultEvent{}, false
		}
		return ev, true
	case "note_renamed":
		allowFrom := scope.AllowPath(ev.From)
		allowTo := scope.AllowPath(ev.To) && !s.existingNoteOptedOut(ev.To, scope)
		switch {
		case allowFrom && allowTo:
			return ev, true
		case allowTo:
			return VaultEvent{Type: "note_updated", Path: ev.To}, true
		case allowFrom:
			return VaultEvent{Type: "note_deleted", Path: ev.From}, true
		default:
			return VaultEvent{}, false
		}
	case "vault_changed":
		var upd, del []string
		for _, p := range ev.Updated {
			if scope.AllowPath(p) && !s.existingNoteOptedOut(p, scope) {
				upd = append(upd, p)
			}
		}
		for _, p := range ev.Deleted {
			if scope.AllowPath(p) {
				del = append(del, p)
			}
		}
		if len(upd) == 0 && len(del) == 0 {
			return VaultEvent{}, false
		}
		return VaultEvent{Type: "vault_changed", Updated: upd, Deleted: del}, true
	default:
		return VaultEvent{}, false
	}
}

// handleEvents serves GET /api/events as an authenticated Server-Sent Events stream.
func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unsupported", "streaming_unsupported")
		return
	}

	// Disable the server's per-request WriteTimeout so long-lived SSE streams stay open.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Time{})

	scope := auth.ScopeFromContext(r.Context())
	sub, subscribed := s.events.subscribe(scope)
	if !subscribed {
		writeError(w, http.StatusServiceUnavailable, "server shutting down", "shutting_down")
		return
	}
	defer s.events.unsubscribe(sub)

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	writeSSE := func(ev VaultEvent) bool {
		payload, err := json.Marshal(ev)
		if err != nil {
			return true
		}
		if _, err := fmt.Fprintf(w, "event: vault\ndata: %s\n\n", payload); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	if !writeSSE(VaultEvent{Type: "connected"}) {
		return
	}

	keepalive := time.NewTicker(s.events.keepaliveInterval)
	defer keepalive.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-s.events.done:
			return
		case ev := <-sub.ch:
			filtered, allowed := s.filterEventForScope(ev, sub.scope)
			if !allowed {
				continue
			}
			if !writeSSE(filtered) {
				return
			}
		case <-keepalive.C:
			if _, err := fmt.Fprint(w, ": ping\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}
