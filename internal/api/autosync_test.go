package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rudyorre/glowink/internal/api"
	"github.com/rudyorre/glowink/internal/auth"
	"github.com/rudyorre/glowink/internal/git"
	"github.com/rudyorre/glowink/internal/index"
	"github.com/rudyorre/glowink/internal/vault"
)

func setupGitAPIServer(t *testing.T) (*api.Server, string, string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}

	bareDir := t.TempDir()
	workDir := t.TempDir()

	runGit := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}

	runGit(bareDir, "init", "--bare")
	runGit(workDir, "init", "-b", "master")
	runGit(workDir, "config", "user.name", "Test User")
	runGit(workDir, "config", "user.email", "test@example.com")
	runGit(workDir, "remote", "add", "origin", bareDir)

	if err := os.WriteFile(filepath.Join(workDir, "README.md"), []byte("# Init\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(workDir, "add", "README.md")
	runGit(workDir, "commit", "-m", "initial")
	runGit(workDir, "push", "-u", "origin", "master")

	v, err := vault.Open(workDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = v.Close() })

	idx, err := index.New(v)
	if err != nil {
		t.Fatal(err)
	}
	authMgr, err := auth.New(auth.Config{InsecureNoAuth: true})
	if err != nil {
		t.Fatal(err)
	}
	gitClient := git.New(workDir)
	srv := api.New(v, idx, authMgr, gitClient, nil)
	t.Cleanup(srv.Close)

	return srv, workDir, bareDir
}

func TestPutGitConfigAndAutoSyncCommitsAndPushes(t *testing.T) {
	srv, workDir, bareDir := setupGitAPIServer(t)
	srv.SetAutoSyncIntervalForTest(80 * time.Millisecond)

	// Invalid interval rejected with 400.
	badReq := httptest.NewRequest(http.MethodPut, "/api/git/config", strings.NewReader(`{"autoSyncEnabled":true,"autoSyncIntervalMinutes":2}`))
	badRec := httptest.NewRecorder()
	srv.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for interval < 5, got %d: %s", badRec.Code, badRec.Body.String())
	}

	// Enable auto-sync via PUT /api/git/config.
	req := httptest.NewRequest(http.MethodPut, "/api/git/config", bytes.NewBufferString(`{"autoSyncEnabled":true,"autoSyncIntervalMinutes":1440}`))
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT /api/git/config = %d, want 200: %s", rec.Code, rec.Body.String())
	}

	// Write a note so there are dirty files to auto-sync.
	putNote := httptest.NewRequest(http.MethodPut, "/api/note?path=AutoNote.md", strings.NewReader(`{"content":"# Auto\n"}`))
	putRec := httptest.NewRecorder()
	srv.ServeHTTP(putRec, putNote)
	if putRec.Code != http.StatusCreated {
		t.Fatalf("PUT /api/note = %d, want 201: %s", putRec.Code, putRec.Body.String())
	}

	// Wait for background auto-sync to commit and push.
	deadline := time.Now().Add(5 * time.Second)
	var lastStatus git.Status
	for time.Now().Before(deadline) {
		stReq := httptest.NewRequest(http.MethodGet, "/api/git/status", nil)
		stRec := httptest.NewRecorder()
		srv.ServeHTTP(stRec, stReq)
		if stRec.Code != http.StatusOK {
			t.Fatalf("GET /api/git/status = %d", stRec.Code)
		}
		if err := json.Unmarshal(stRec.Body.Bytes(), &lastStatus); err != nil {
			t.Fatal(err)
		}
		if !lastStatus.Dirty && lastStatus.Ahead == 0 && lastStatus.AutoSync != nil && lastStatus.AutoSync.LastSyncAt != "" {
			break
		}
		time.Sleep(40 * time.Millisecond)
	}

	if lastStatus.Dirty || lastStatus.Ahead != 0 {
		t.Fatalf("expected auto-sync to commit & push dirty files, last status: %+v", lastStatus)
	}
	if lastStatus.AutoSync == nil || !lastStatus.AutoSync.Enabled || lastStatus.AutoSync.LastSyncAt == "" || lastStatus.AutoSync.NextSyncAt == "" {
		t.Fatalf("expected populated autoSync runtime status, got: %+v", lastStatus.AutoSync)
	}

	// Verify commit reached the bare remote repo with AutoNote.md.
	out, err := exec.Command("git", "-C", bareDir, "log", "-n", "1", "--format=%s", "master").CombinedOutput()
	if err != nil {
		t.Fatalf("git log bare failed: %v\n%s", err, string(out))
	}
	if !strings.Contains(string(out), "glowink: auto-sync") {
		t.Errorf("expected bare remote commit message 'glowink: auto-sync', got %q", strings.TrimSpace(string(out)))
	}
	if _, err := os.Stat(filepath.Join(workDir, ".obsidian", "glowink-git.json")); err != nil {
		t.Errorf("expected .obsidian/glowink-git.json to be persisted: %v", err)
	}

	// Disabling auto-sync stops scheduling cleanly.
	offReq := httptest.NewRequest(http.MethodPut, "/api/git/config", strings.NewReader(`{"autoSyncEnabled":false,"autoSyncIntervalMinutes":1440}`))
	offRec := httptest.NewRecorder()
	srv.ServeHTTP(offRec, offReq)
	if offRec.Code != http.StatusOK {
		t.Fatalf("disable auto-sync failed: %d", offRec.Code)
	}
	stReq := httptest.NewRequest(http.MethodGet, "/api/git/status", nil)
	stRec := httptest.NewRecorder()
	srv.ServeHTTP(stRec, stReq)
	var disabledStatus git.Status
	_ = json.Unmarshal(stRec.Body.Bytes(), &disabledStatus)
	if disabledStatus.AutoSync == nil || disabledStatus.AutoSync.Enabled || disabledStatus.AutoSync.NextSyncAt != "" {
		t.Fatalf("expected disabled autoSync with empty nextSyncAt, got: %+v", disabledStatus.AutoSync)
	}
}
