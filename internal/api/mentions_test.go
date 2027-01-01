package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rudyorre/glowink/internal/index"
)

func TestNoteBlocksUnlinkedMentionsAndLinkMentionAPI(t *testing.T) {
	env := setupScopedTestServer(t)
	defer env.srv.Close()

	// Add a note with a block ID and an unlinked mention in Projects/Notes.md and Private/Diary.md.
	if code := env.doCookie(
		http.MethodPut,
		"/api/note?path=Projects/Spec.md",
		`{"content":"# Spec ^spec-head\nKey decision here. ^decision-1\n"}`,
	).Code; code != http.StatusOK {
		t.Fatalf("update Spec.md = %d", code)
	}
	if code := env.doCookie(
		http.MethodPut,
		"/api/note?path=Projects/Notes.md",
		`{"content":"# Notes\nRemember to check the Spec before release.\n"}`,
	).Code; code != http.StatusOK {
		t.Fatalf("update Notes.md = %d", code)
	}
	if code := env.doCookie(
		http.MethodPut,
		"/api/note?path=Private/Diary.md",
		`{"content":"# Diary\nThinking about the Spec today.\n"}`,
	).Code; code != http.StatusOK {
		t.Fatalf("update Diary.md = %d", code)
	}

	// GET /api/note with scoped token returns blocks & ONLY in-scope unlinked mentions (hides Private/Diary.md).
	rr := env.doBearer(http.MethodGet, "/api/note?path=Projects/Spec.md", env.readTok, "")
	if rr.Code != http.StatusOK {
		t.Fatalf("GET Spec.md = %d body=%s", rr.Code, rr.Body.String())
	}
	var noteResp struct {
		Blocks           []index.BlockRef        `json:"blocks"`
		Backlinks        []index.Backlink        `json:"backlinks"`
		UnlinkedMentions []index.UnlinkedMention `json:"unlinkedMentions"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &noteResp); err != nil {
		t.Fatal(err)
	}
	if len(noteResp.Blocks) != 2 || noteResp.Blocks[1].ID != "decision-1" || noteResp.Blocks[1].Line != 2 {
		t.Fatalf("unexpected blocks: %+v", noteResp.Blocks)
	}
	if len(noteResp.UnlinkedMentions) != 1 || noteResp.UnlinkedMentions[0].Path != "Projects/Notes.md" {
		t.Fatalf("expected only Projects/Notes.md unlinked mention for scoped token, got %+v", noteResp.UnlinkedMentions)
	}

	// Read-only token cannot call POST /api/note/link-mention -> 403.
	if code := env.doBearer(
		http.MethodPost,
		"/api/note/link-mention",
		env.readTok,
		`{"sourcePath":"Projects/Notes.md","targetPath":"Projects/Spec.md","line":2,"matched":"Spec"}`,
	).Code; code != http.StatusForbidden {
		t.Fatalf("read token link-mention = %d, want 403", code)
	}

	// Scoped read-write token cannot link mentions inside Private/Diary.md -> 403.
	if code := env.doBearer(
		http.MethodPost,
		"/api/note/link-mention",
		env.rwTok,
		`{"sourcePath":"Private/Diary.md","targetPath":"Projects/Spec.md","line":2,"matched":"Spec"}`,
	).Code; code != http.StatusForbidden {
		t.Fatalf("rw token denied source link-mention = %d, want 403", code)
	}

	// Scoped read-write token converts Projects/Notes.md mention -> 200 and turns it into a backlink.
	rr = env.doBearer(
		http.MethodPost,
		"/api/note/link-mention",
		env.rwTok,
		`{"sourcePath":"Projects/Notes.md","targetPath":"Projects/Spec.md","line":2,"matched":"Spec"}`,
	)
	if rr.Code != http.StatusOK {
		t.Fatalf("link-mention = %d body=%s", rr.Code, rr.Body.String())
	}
	disk, _ := os.ReadFile(filepath.Join(env.dir, "Projects/Notes.md"))
	if !strings.Contains(string(disk), "check the [[Spec]] before release.") {
		t.Fatalf("expected [[Spec]] inserted in Notes.md, got:\n%s", string(disk))
	}

	// Calling again returns 409 mention_not_found.
	if code := env.doBearer(
		http.MethodPost,
		"/api/note/link-mention",
		env.rwTok,
		`{"sourcePath":"Projects/Notes.md","targetPath":"Projects/Spec.md","line":2,"matched":"Spec"}`,
	).Code; code != http.StatusConflict {
		t.Fatalf("duplicate link-mention = %d, want 409", code)
	}

	// Verify GET /api/note now shows Projects/Notes.md in backlinks and 0 unlinkedMentions.
	rr = env.doBearer(http.MethodGet, "/api/note?path=Projects/Spec.md", env.readTok, "")
	_ = json.Unmarshal(rr.Body.Bytes(), &noteResp)
	if len(noteResp.Backlinks) != 1 || noteResp.Backlinks[0].Path != "Projects/Notes.md" {
		t.Fatalf("expected Projects/Notes.md in backlinks, got %+v", noteResp.Backlinks)
	}
	if len(noteResp.UnlinkedMentions) != 0 {
		t.Fatalf("expected 0 unlinkedMentions after linking, got %+v", noteResp.UnlinkedMentions)
	}
}
