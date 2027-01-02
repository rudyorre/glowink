package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestGitSyncConfigDefaultsAndSave(t *testing.T) {
	dir := t.TempDir()
	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	// Defaults when .obsidian/glowink-git.json is absent.
	def := v.ReadGitSyncConfig()
	if def.AutoSyncEnabled || def.AutoSyncIntervalMinutes != DefaultAutoSyncIntervalMinutes {
		t.Fatalf("unexpected defaults: %+v", def)
	}

	// Reject out-of-range intervals.
	if _, err := v.SaveGitSyncConfig(GitSyncConfig{AutoSyncEnabled: true, AutoSyncIntervalMinutes: 1}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for interval < min, got %v", err)
	}
	if _, err := v.SaveGitSyncConfig(GitSyncConfig{AutoSyncEnabled: true, AutoSyncIntervalMinutes: MaxAutoSyncIntervalMinutes + 1}); !errors.Is(err, ErrInvalidPath) {
		t.Fatalf("expected ErrInvalidPath for interval > max, got %v", err)
	}

	// Seed existing file with CRLF + unknown key and verify both are preserved.
	obsDir := filepath.Join(dir, ".obsidian")
	if err := os.MkdirAll(obsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	seed := "{\r\n  \"customFlag\": \"keep-me\",\r\n  \"autoSyncEnabled\": false\r\n}\r\n"
	if err := os.WriteFile(filepath.Join(obsDir, "glowink-git.json"), []byte(seed), 0o644); err != nil {
		t.Fatal(err)
	}

	saved, err := v.SaveGitSyncConfig(GitSyncConfig{
		AutoSyncEnabled:         true,
		AutoSyncIntervalMinutes: 720,
	})
	if err != nil {
		t.Fatalf("SaveGitSyncConfig failed: %v", err)
	}
	if !saved.AutoSyncEnabled || saved.AutoSyncIntervalMinutes != 720 {
		t.Fatalf("unexpected saved config: %+v", saved)
	}

	raw, err := os.ReadFile(filepath.Join(obsDir, "glowink-git.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "\r\n") {
		t.Errorf("expected CRLF line endings to be preserved, got:\n%q", string(raw))
	}
	if !strings.Contains(string(raw), `"customFlag": "keep-me"`) {
		t.Errorf("expected unknown key customFlag to be preserved, got:\n%s", string(raw))
	}

	// Zero interval defaults to daily (1440m).
	savedDefault, err := v.SaveGitSyncConfig(GitSyncConfig{
		AutoSyncEnabled:         false,
		AutoSyncIntervalMinutes: 0,
	})
	if err != nil {
		t.Fatalf("SaveGitSyncConfig default interval failed: %v", err)
	}
	if savedDefault.AutoSyncEnabled || savedDefault.AutoSyncIntervalMinutes != DefaultAutoSyncIntervalMinutes {
		t.Fatalf("unexpected default interval save: %+v", savedDefault)
	}
}
