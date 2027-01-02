package api

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/rudyorre/glowink/internal/git"
	"github.com/rudyorre/glowink/internal/vault"
)

type autoSyncRunner struct {
	server *Server

	lifecycleMu sync.Mutex
	closed      bool
	cancelRun   context.CancelFunc
	resetCh     chan struct{}
	doneCh      chan struct{}
	wg          sync.WaitGroup

	stateMu          sync.Mutex
	cfg              vault.GitSyncConfig
	intervalOverride time.Duration
	lastSyncAt       time.Time
	nextSyncAt       time.Time
	lastErr          string
}

func newAutoSyncRunner(s *Server, initial vault.GitSyncConfig) *autoSyncRunner {
	r := &autoSyncRunner{
		server: s,
		cfg:    initial,
	}
	if initial.AutoSyncEnabled && s.git != nil && s.git.Enabled() {
		r.configure(initial)
	}
	return r
}

func (r *autoSyncRunner) effectiveIntervalLocked() time.Duration {
	if r.intervalOverride > 0 {
		return r.intervalOverride
	}
	mins := r.cfg.AutoSyncIntervalMinutes
	if mins <= 0 {
		mins = vault.DefaultAutoSyncIntervalMinutes
	}
	return time.Duration(mins) * time.Minute
}

func (r *autoSyncRunner) currentInterval() time.Duration {
	r.stateMu.Lock()
	defer r.stateMu.Unlock()
	return r.effectiveIntervalLocked()
}

func (r *autoSyncRunner) status() *git.AutoSyncStatus {
	if r == nil || r.server.git == nil || !r.server.git.Enabled() {
		return nil
	}
	r.stateMu.Lock()
	defer r.stateMu.Unlock()

	st := &git.AutoSyncStatus{
		Enabled:         r.cfg.AutoSyncEnabled,
		IntervalMinutes: r.cfg.AutoSyncIntervalMinutes,
		LastError:       r.lastErr,
	}
	if !r.lastSyncAt.IsZero() {
		st.LastSyncAt = r.lastSyncAt.UTC().Format(time.RFC3339)
	}
	if r.cfg.AutoSyncEnabled && !r.nextSyncAt.IsZero() {
		st.NextSyncAt = r.nextSyncAt.UTC().Format(time.RFC3339)
	}
	return st
}

func (r *autoSyncRunner) isEnabled() bool {
	r.stateMu.Lock()
	defer r.stateMu.Unlock()
	return r.cfg.AutoSyncEnabled
}

func (r *autoSyncRunner) configure(cfg vault.GitSyncConfig) {
	if r == nil {
		return
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()

	if r.doneCh != nil {
		select {
		case <-r.doneCh:
			r.stopWorkerLocked()
		default:
		}
	}

	r.stateMu.Lock()
	prev := r.cfg
	r.cfg = cfg
	if !cfg.AutoSyncEnabled {
		r.nextSyncAt = time.Time{}
		r.lastErr = ""
	}
	interval := r.effectiveIntervalLocked()
	r.stateMu.Unlock()

	if r.closed {
		return
	}
	if !cfg.AutoSyncEnabled || r.server.git == nil || !r.server.git.Enabled() {
		r.stopWorkerLocked()
		return
	}

	if r.cancelRun == nil {
		r.stateMu.Lock()
		r.nextSyncAt = time.Now().UTC().Add(interval)
		r.stateMu.Unlock()
		r.startWorkerLocked()
		return
	}
	if prev == cfg {
		return
	}
	r.stateMu.Lock()
	r.nextSyncAt = time.Now().UTC().Add(interval)
	r.stateMu.Unlock()
	select {
	case r.resetCh <- struct{}{}:
	default:
	}
}

func (r *autoSyncRunner) notifyManualSync() {
	if r == nil {
		return
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()

	r.stateMu.Lock()
	r.lastErr = ""
	enabled := r.cfg.AutoSyncEnabled
	interval := r.effectiveIntervalLocked()
	if enabled && !r.closed && r.cancelRun != nil {
		r.nextSyncAt = time.Now().UTC().Add(interval)
	}
	r.stateMu.Unlock()

	if enabled && r.resetCh != nil {
		select {
		case r.resetCh <- struct{}{}:
		default:
		}
	}
}

func (r *autoSyncRunner) setIntervalOverride(d time.Duration) {
	if r == nil {
		return
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()

	r.stateMu.Lock()
	r.intervalOverride = d
	enabled := r.cfg.AutoSyncEnabled
	interval := r.effectiveIntervalLocked()
	if enabled && !r.closed && r.cancelRun != nil {
		r.nextSyncAt = time.Now().UTC().Add(interval)
	}
	r.stateMu.Unlock()

	if enabled && r.resetCh != nil {
		select {
		case r.resetCh <- struct{}{}:
		default:
		}
	}
}

func (r *autoSyncRunner) close() {
	if r == nil {
		return
	}
	r.lifecycleMu.Lock()
	defer r.lifecycleMu.Unlock()
	r.closed = true
	r.stopWorkerLocked()

	r.stateMu.Lock()
	r.nextSyncAt = time.Time{}
	r.stateMu.Unlock()
}

func (r *autoSyncRunner) startWorkerLocked() {
	ctx, cancel := context.WithCancel(context.Background())
	resetCh := make(chan struct{}, 1)
	doneCh := make(chan struct{})
	r.cancelRun = cancel
	r.resetCh = resetCh
	r.doneCh = doneCh
	r.wg.Add(1)
	go r.loop(ctx, resetCh, doneCh)
}

func (r *autoSyncRunner) stopWorkerLocked() {
	if r.cancelRun == nil {
		return
	}
	r.cancelRun()
	r.wg.Wait()
	r.cancelRun = nil
	r.resetCh = nil
	r.doneCh = nil
}

func (r *autoSyncRunner) loop(ctx context.Context, resetCh <-chan struct{}, doneCh chan struct{}) {
	defer func() {
		close(doneCh)
		r.wg.Done()
	}()

	interval := r.currentInterval()
	timer := time.NewTimer(interval)
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-resetCh:
			interval = r.currentInterval()
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
			timer.Reset(interval)
			r.setNextSyncAt(time.Now().UTC().Add(interval))
		case <-timer.C:
			r.runOnce(ctx)
			if ctx.Err() != nil || !r.isEnabled() {
				return
			}
			interval = r.currentInterval()
			timer.Reset(interval)
			r.setNextSyncAt(time.Now().UTC().Add(interval))
		}
	}
}

func (r *autoSyncRunner) setNextSyncAt(t time.Time) {
	r.stateMu.Lock()
	if r.cfg.AutoSyncEnabled {
		r.nextSyncAt = t
	} else {
		r.nextSyncAt = time.Time{}
	}
	r.stateMu.Unlock()
}

func (r *autoSyncRunner) runOnce(ctx context.Context) {
	st, err := r.server.git.Status(ctx)
	if ctx.Err() != nil {
		return
	}
	if err != nil {
		log.Printf("glowink auto-sync status error: %v", err)
		r.stateMu.Lock()
		r.lastErr = err.Error()
		r.stateMu.Unlock()
		r.server.events.publish(VaultEvent{Type: "git_status"})
		return
	}
	if !st.Dirty && st.Ahead == 0 {
		r.stateMu.Lock()
		r.lastErr = ""
		r.stateMu.Unlock()
		return
	}

	if _, err := r.server.git.Sync(ctx, "glowink: auto-sync"); err != nil {
		if ctx.Err() != nil {
			return
		}
		log.Printf("glowink auto-sync failed: %v", err)
		r.stateMu.Lock()
		r.lastErr = err.Error()
		r.stateMu.Unlock()
		r.server.events.publish(VaultEvent{Type: "git_status"})
		return
	}

	newCfg := r.server.vault.ReadGitSyncConfig()
	r.stateMu.Lock()
	r.cfg = newCfg
	r.lastSyncAt = time.Now().UTC()
	r.lastErr = ""
	if !newCfg.AutoSyncEnabled {
		r.nextSyncAt = time.Time{}
	}
	r.stateMu.Unlock()

	changes, _ := r.server.index.SyncIncrementalChanges()
	if !changes.Empty() {
		r.server.events.publish(VaultEvent{
			Type:    "vault_changed",
			Updated: changes.Updated,
			Deleted: changes.Deleted,
		})
	}
	r.server.events.publish(VaultEvent{Type: "git_status"})
	log.Printf("glowink auto-sync completed (%d changed, %d ahead)", st.Changed, st.Ahead)
}
