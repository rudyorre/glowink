package git

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestGitDisabledWithoutRepo(t *testing.T) {
	dir := t.TempDir()
	c := New(dir)
	if c.Enabled() {
		t.Fatal("expected git disabled when .git absent")
	}
	st, err := c.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if st.Enabled || len(st.Files) != 0 {
		t.Fatalf("unexpected disabled status: %+v", st)
	}
	if _, err := c.Pull(context.Background()); err != ErrDisabled {
		t.Fatalf("expected ErrDisabled on Pull, got %v", err)
	}
	if _, err := c.Sync(context.Background(), ""); err != ErrDisabled {
		t.Fatalf("expected ErrDisabled on Sync, got %v", err)
	}
}

func TestGitStatusSyncExcludesWorkspaceAndTrash(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}

	bareDir := t.TempDir()
	workDir := t.TempDir()

	runGit := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
		return string(out)
	}

	runGit(bareDir, "init", "--bare")
	runGit(workDir, "init", "-b", "master")
	runGit(workDir, "config", "user.name", "Test User")
	runGit(workDir, "config", "user.email", "test@example.com")
	runGit(workDir, "remote", "add", "origin", bareDir)

	// Seed initial commit and push.
	if err := os.WriteFile(filepath.Join(workDir, "README.md"), []byte("# Init\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(workDir, "add", "README.md")
	runGit(workDir, "commit", "-m", "initial")
	runGit(workDir, "push", "-u", "origin", "master")

	// Create a real note edit, plus workspace*.json (root & nested) and .trash/ files.
	mustWrite := func(rel, content string) {
		t.Helper()
		p := filepath.Join(workDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	mustWrite("Note.md", "# New Note\n")
	mustWrite(".obsidian/workspace.json", `{"a":1}`)
	mustWrite(".obsidian/workspace-mobile.json", `{"b":2}`)
	mustWrite("Projects/.obsidian/workspace-mobile.json", `{"c":3}`)
	mustWrite(".trash/20261226T100000Z/Old.md", "trashed\n")

	c := New(workDir)
	if !c.Enabled() {
		t.Fatal("expected git enabled")
	}

	st, err := c.Status(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || st.Branch != "master" || !st.Dirty || st.Changed != 1 || st.LastCommit == "" {
		t.Fatalf("unexpected status (expected only Note.md): %+v", st)
	}
	if len(st.Changes) != 1 || st.Changes[0].Path != "Note.md" || st.Changes[0].Status != "untracked" || st.Changes[0].Code != "??" {
		t.Fatalf("unexpected structured changes: %+v", st.Changes)
	}

	res, err := c.Sync(context.Background(), "test web sync")
	if err != nil {
		t.Fatalf("Sync failed: %v", err)
	}
	if !res.OK || !res.Committed || !res.Pushed {
		t.Fatalf("unexpected sync result: %+v", res)
	}

	// Verify committed files include Note.md and NEVER include workspace*.json or .trash/.
	committedFiles := runGit(workDir, "show", "--pretty=", "--name-only", "HEAD")
	if !strings.Contains(committedFiles, "Note.md") {
		t.Errorf("expected Note.md in commit, got:\n%s", committedFiles)
	}
	for _, forbidden := range []string{"workspace.json", "workspace-mobile.json", ".trash"} {
		if strings.Contains(committedFiles, forbidden) {
			t.Errorf("forbidden file %q was committed:\n%s", forbidden, committedFiles)
		}
	}

	// After sync, Status must report clean even though .trash/ and workspace*.json remain untracked.
	stAfter, err := c.Status(context.Background())
	if err != nil {
		t.Fatalf("Status after sync failed: %v", err)
	}
	if stAfter.Dirty || stAfter.Changed != 0 {
		t.Fatalf("expected clean status after sync, got: %+v", stAfter)
	}

	// Pull should succeed cleanly.
	pullRes, err := c.Pull(context.Background())
	if err != nil || !pullRes.OK {
		t.Fatalf("Pull failed: res=%+v err=%v", pullRes, err)
	}
}

func TestGitStatusReportsNestedUntrackedModifiedDeletedAndRenamedFiles(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}

	workDir := t.TempDir()
	runGit := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", workDir}, args...)...)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
	mustWrite := func(rel, content string) {
		t.Helper()
		p := filepath.Join(workDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	runGit("init", "-b", "main")
	runGit("config", "user.name", "Test User")
	runGit("config", "user.email", "test@example.com")
	mustWrite("Keep.md", "v1\n")
	mustWrite("DeleteMe.md", "bye\n")
	mustWrite("Old Name.md", "hello\n")
	runGit("add", "-A")
	runGit("commit", "-m", "initial")

	// Modify, delete, rename (staged), and add two files in a brand-new untracked directory (with spaces + unicode).
	mustWrite("Keep.md", "v2\n")
	if err := os.Remove(filepath.Join(workDir, "DeleteMe.md")); err != nil {
		t.Fatal(err)
	}
	runGit("mv", "Old Name.md", "New Name.md")
	mustWrite("Daily/2027/Note One.md", "# 1\n")
	mustWrite("Daily/2027/Café Note.md", "# 2\n")

	c := New(workDir)
	st, err := c.Status(context.Background())
	if err != nil {
		t.Fatalf("Status failed: %v", err)
	}
	if !st.Dirty || st.Changed != 5 || len(st.Changes) != 5 {
		t.Fatalf("expected 5 individual changes (including nested untracked files), got %d: %+v", st.Changed, st.Changes)
	}

	byPath := map[string]FileChange{}
	for _, ch := range st.Changes {
		byPath[ch.Path] = ch
	}
	if byPath["Keep.md"].Status != "modified" {
		t.Errorf("Keep.md = %+v, want modified", byPath["Keep.md"])
	}
	if byPath["DeleteMe.md"].Status != "deleted" {
		t.Errorf("DeleteMe.md = %+v, want deleted", byPath["DeleteMe.md"])
	}
	if ren := byPath["New Name.md"]; ren.Status != "renamed" || ren.OldPath != "Old Name.md" {
		t.Errorf("New Name.md = %+v, want renamed from Old Name.md", ren)
	}
	if byPath["Daily/2027/Note One.md"].Status != "untracked" {
		t.Errorf("Daily/2027/Note One.md = %+v, want untracked", byPath["Daily/2027/Note One.md"])
	}
	if byPath["Daily/2027/Café Note.md"].Status != "untracked" {
		t.Errorf("Daily/2027/Café Note.md = %+v, want untracked", byPath["Daily/2027/Café Note.md"])
	}
}
