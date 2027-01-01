package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAppendNoteEndpointAndScopes(t *testing.T) {
	env := setupScopedTestServer(t)
	defer env.srv.Close()

	// Append under missing heading with createHeading=false -> 404 heading_not_found.
	rr := env.doBearer(
		http.MethodPost,
		"/api/note/append",
		env.rwTok,
		`{"path":"Projects/Spec.md","heading":"Tasks","content":"- [ ] Ship"}`,
	)
	if rr.Code != http.StatusNotFound {
		t.Fatalf("missing heading status = %d body=%s, want 404", rr.Code, rr.Body.String())
	}

	// Append creating heading -> 200 and writes section cleanly.
	rr = env.doBearer(
		http.MethodPost,
		"/api/note/append",
		env.rwTok,
		`{"path":"Projects/Spec.md","heading":"Tasks","createHeading":true,"content":"- [ ] First"}`,
	)
	if rr.Code != http.StatusOK {
		t.Fatalf("append createHeading = %d body=%s", rr.Code, rr.Body.String())
	}
	var resp struct {
		Path           string `json:"path"`
		ETag           string `json:"etag"`
		Created        bool   `json:"created"`
		HeadingCreated bool   `json:"headingCreated"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.HeadingCreated || resp.ETag == "" {
		t.Fatalf("unexpected append response: %+v", resp)
	}

	// Second append under existing heading with matching ETag succeeds.
	rr = env.doBearer(
		http.MethodPost,
		"/api/note/append",
		env.rwTok,
		`{"path":"Projects/Spec.md","heading":"Tasks","content":"- [ ] Second","etag":"`+resp.ETag+`"}`,
	)
	if rr.Code != http.StatusOK {
		t.Fatalf("second append = %d body=%s", rr.Code, rr.Body.String())
	}
	disk, _ := os.ReadFile(filepath.Join(env.dir, "Projects/Spec.md"))
	if !strings.Contains(string(disk), "## Tasks\n- [ ] First\n- [ ] Second\n") {
		t.Fatalf("unexpected note after section appends:\n%s", string(disk))
	}

	// Stale ETag returns 409 Conflict.
	rr = env.doBearer(
		http.MethodPost,
		"/api/note/append",
		env.rwTok,
		`{"path":"Projects/Spec.md","content":"stale","etag":"sha256-stale"}`,
	)
	if rr.Code != http.StatusConflict {
		t.Fatalf("stale etag append = %d, want 409", rr.Code)
	}

	// Daily note append creates and appends in one call.
	rr = env.doBearer(
		http.MethodPost,
		"/api/note/append",
		env.rwTok,
		`{"daily":true,"vault":"Projects","date":"2026-12-31","heading":"Log","createHeading":true,"content":"- Captured item"}`,
	)
	if rr.Code != http.StatusCreated {
		t.Fatalf("daily append = %d body=%s, want 201", rr.Code, rr.Body.String())
	}
	dailyDisk, err := os.ReadFile(filepath.Join(env.dir, "Projects/Daily/2026-12-31.md"))
	if err != nil {
		t.Fatalf("expected daily note created: %v", err)
	}
	if !strings.Contains(string(dailyDisk), "## Log\n- Captured item\n") {
		t.Fatalf("unexpected daily note content:\n%s", string(dailyDisk))
	}

	// Scoped restrictions enforced: read token -> 403, denied path -> 403, opted-out note -> 403, Work daily -> 403.
	if code := env.doBearer(http.MethodPost, "/api/note/append", env.readTok, `{"path":"Projects/Spec.md","content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("read token append = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/note/append", env.rwTok, `{"path":"Private/Diary.md","content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("denied path append = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/note/append", env.rwTok, `{"path":"Projects/HiddenNote.md","content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("opted-out note append = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/note/append", env.rwTok, `{"daily":true,"vault":"Work","date":"2026-12-31","content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("denied vault daily append = %d, want 403", code)
	}
}

func readNextVaultEvent(t *testing.T, scanner *bufio.Scanner, ch chan VaultEvent) {
	t.Helper()
	go func() {
		for scanner.Scan() {
			line := scanner.Text()
			if raw, ok := strings.CutPrefix(line, "data: "); ok {
				var ev VaultEvent
				if err := json.Unmarshal([]byte(raw), &ev); err == nil {
					ch <- ev
				}
			}
		}
		close(ch)
	}()
}

func waitEvent(t *testing.T, ch <-chan VaultEvent, timeout time.Duration) VaultEvent {
	t.Helper()
	select {
	case ev, ok := <-ch:
		if !ok {
			t.Fatal("SSE stream closed unexpectedly")
		}
		return ev
	case <-time.After(timeout):
		t.Fatal("timed out waiting for SSE event")
		return VaultEvent{}
	}
}

func TestEventsSSEStreamsAPIAndExternalChangesWithScopeFiltering(t *testing.T) {
	env := setupScopedTestServer(t)
	env.srv.SetEventPollInterval(25 * time.Millisecond)
	t.Cleanup(func() { env.srv.Close() })

	ts := httptest.NewServer(env.srv)
	defer ts.Close()

	// Unauthenticated SSE returns 401.
	unauthedResp, err := http.Get(ts.URL + "/api/events")
	if err != nil {
		t.Fatal(err)
	}
	_ = unauthedResp.Body.Close()
	if unauthedResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthed /api/events = %d, want 401", unauthedResp.StatusCode)
	}

	// Open scoped Bearer SSE stream (Projects/** minus Projects/Secret/** and private:true).
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events", nil)
	req.Header.Set("Authorization", "Bearer "+env.readTok)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("authed /api/events = %d", resp.StatusCode)
	}

	evCh := make(chan VaultEvent, 16)
	readNextVaultEvent(t, bufio.NewScanner(resp.Body), evCh)

	first := waitEvent(t, evCh, 2*time.Second)
	if first.Type != "connected" {
		t.Fatalf("first SSE event = %+v, want connected", first)
	}

	// Edit Private/Diary.md and Projects/HiddenNote.md via interactive cookie -> MUST NOT reach scoped subscriber.
	if code := env.doCookie(http.MethodPut, "/api/note?path=Private/Diary.md", `{"content":"# Diary\nUpdated\n"}`).Code; code != http.StatusOK {
		t.Fatalf("cookie update Private/Diary.md = %d", code)
	}
	if code := env.doCookie(http.MethodPut, "/api/note?path=Projects/HiddenNote.md", `{"content":"---\nprivate: true\n---\nStill private\n"}`).Code; code != http.StatusOK {
		t.Fatalf("cookie update HiddenNote.md = %d", code)
	}

	// Now append to allowed Projects/Spec.md -> subscriber MUST receive ONLY Projects/Spec.md.
	if code := env.doBearer(http.MethodPost, "/api/note/append", env.rwTok, `{"path":"Projects/Spec.md","content":"Appended line"}`).Code; code != http.StatusOK {
		t.Fatalf("append Projects/Spec.md = %d", code)
	}

	got := waitEvent(t, evCh, 2*time.Second)
	if got.Type != "note_updated" || got.Path != "Projects/Spec.md" || got.ETag == "" {
		t.Fatalf("expected note_updated for Projects/Spec.md (no private leaks), got %+v", got)
	}

	// External raw disk edit on Projects/Notes.md -> detected by incremental watcher and streamed.
	notesPath := filepath.Join(env.dir, "Projects/Notes.md")
	newBody := []byte("# Notes\nEdited directly on disk!\n")
	if err := os.WriteFile(notesPath, newBody, 0o644); err != nil {
		t.Fatal(err)
	}
	// Ensure mtime advances in case filesystem granularity is coarse.
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(notesPath, future, future)

	diskEv := waitEvent(t, evCh, 2*time.Second)
	if diskEv.Type != "vault_changed" || len(diskEv.Updated) != 1 || diskEv.Updated[0] != "Projects/Notes.md" {
		t.Fatalf("expected vault_changed for Projects/Notes.md, got %+v", diskEv)
	}
}
