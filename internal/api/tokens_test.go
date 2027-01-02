package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rudyorre/glowink/internal/auth"
	"github.com/rudyorre/glowink/internal/git"
	"github.com/rudyorre/glowink/internal/index"
	"github.com/rudyorre/glowink/internal/ui"
	"github.com/rudyorre/glowink/internal/vault"
)

type scopedTestEnv struct {
	srv      *Server
	dir      string
	readTok  string
	rwTok    string
	pinCook  *http.Cookie
}

func setupScopedTestServer(t *testing.T) scopedTestEnv {
	t.Helper()
	dir := t.TempDir()

	writeFile := func(rel, content string) {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	writeFile(".obsidian/app.json", `{"alwaysUpdateLinks":true}`)
	writeFile(".obsidian/daily-notes.json", `{"folder":"Daily","format":"YYYY-MM-DD"}`)
	writeFile("Projects/.obsidian/daily-notes.json", `{"folder":"Daily","format":"YYYY-MM-DD"}`)
	writeFile("Work/.obsidian/daily-notes.json", `{"folder":"Daily","format":"YYYY-MM-DD"}`)

	writeFile("README.md", "# Home\nLinks: [[Projects/Spec]], [[Private/Diary]], [[Projects/HiddenNote]] #public\n")
	writeFile("Projects/Spec.md", "# Spec\nSee [[Projects/Notes]], [[Private/Diary]], and [[Projects/HiddenNote]] #project\n")
	writeFile("Projects/Notes.md", "# Notes\nBack to [[Projects/Spec]] #project\n")
	writeFile("Projects/HiddenNote.md", "---\nprivate: true\ntags: [topsecret]\n---\nSecret project note linking [[Projects/Spec]]\n")
	writeFile("Projects/NoAgent.md", "---\nagent: false\ntags: [internalonly]\n---\nOpted out note linking [[Projects/Spec]]\n")
	writeFile("Projects/Secret/Classified.md", "# Classified\nClassified details referencing [[Projects/Spec]] #classified\n")
	writeFile("Private/Diary.md", "# Diary\nPersonal entry mentioning [[Projects/Spec]] #diary\n")
	writeFile("Work/Roadmap.md", "# Roadmap\nWork plan #work\n")

	// Minimal valid PNG header bytes for asset tests.
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0x00, 0x00, 0x00, 0x0d}
	_ = os.WriteFile(filepath.Join(dir, "Projects/diagram.png"), pngBytes, 0o644)
	_ = os.WriteFile(filepath.Join(dir, "Projects/Secret/secret.png"), pngBytes, 0o644)

	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = v.Close() })

	idx, err := index.New(v)
	if err != nil {
		t.Fatal(err)
	}

	pinHash, err := auth.HashPIN("123456")
	if err != nil {
		t.Fatal(err)
	}
	readTok, readHash, err := auth.GenerateAPIToken()
	if err != nil {
		t.Fatal(err)
	}
	rwTok, rwHash, err := auth.GenerateAPIToken()
	if err != nil {
		t.Fatal(err)
	}

	authMgr, err := auth.New(auth.Config{
		AllowedEmails: []string{"rudyorre@gmail.com"},
		PinHash:       pinHash,
		APITokens: []auth.TokenConfig{
			{
				Name:   "agent-read",
				Hash:   readHash,
				Access: auth.AccessRead,
				Allow:  []string{"Projects/**"},
				Deny:   []string{"Projects/Secret/**"},
			},
			{
				Name:   "agent-rw",
				Hash:   rwHash,
				Access: auth.AccessReadWrite,
				Allow:  []string{"Projects/**"},
				Deny:   []string{"Projects/Secret/**"},
			},
		},
		SessionSecret: []byte("scoped-api-test-session-secret32"),
	})
	if err != nil {
		t.Fatal(err)
	}

	srv := New(v, idx, authMgr, git.New(dir), ui.Handler())

	// Obtain interactive PIN session cookie.
	loginReq := httptest.NewRequest(http.MethodPost, "http://vault.test/api/auth/pin", strings.NewReader(`{"pin":"123456"}`))
	loginReq.Header.Set("Origin", "http://vault.test")
	rr := httptest.NewRecorder()
	srv.ServeHTTP(rr, loginReq)
	if rr.Code != http.StatusOK {
		t.Fatalf("PIN login failed: %d %s", rr.Code, rr.Body.String())
	}

	return scopedTestEnv{
		srv:     srv,
		dir:     dir,
		readTok: readTok,
		rwTok:   rwTok,
		pinCook: rr.Result().Cookies()[0],
	}
}

func (e scopedTestEnv) doBearer(method, url, token, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://vault.test"+url, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	rr := httptest.NewRecorder()
	e.srv.ServeHTTP(rr, req)
	return rr
}

func (e scopedTestEnv) doCookie(method, url, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "http://vault.test"+url, strings.NewReader(body))
	req.AddCookie(e.pinCook)
	req.Header.Set("Origin", "http://vault.test")
	req.Header.Set("Sec-Fetch-Site", "same-origin")
	rr := httptest.NewRecorder()
	e.srv.ServeHTTP(rr, req)
	return rr
}

func collectTreePaths(nodes []index.TreeNode, out *[]string) {
	for _, n := range nodes {
		*out = append(*out, n.Path)
		collectTreePaths(n.Children, out)
	}
}

func TestScopedReadTokenEnforcesBoundariesAcrossAllReadEndpoints(t *testing.T) {
	env := setupScopedTestServer(t)

	// Interactive session still sees all 8 markdown notes.
	rr := env.doCookie(http.MethodGet, "/api/tree", "")
	if rr.Code != http.StatusOK {
		t.Fatalf("cookie /api/tree = %d", rr.Code)
	}
	var fullTree index.TreeResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &fullTree); err != nil {
		t.Fatal(err)
	}
	if fullTree.NoteCount != 8 {
		t.Fatalf("interactive tree NoteCount = %d, want 8", fullTree.NoteCount)
	}

	// 1. GET /api/tree: only Projects/Spec.md, Projects/Notes.md, and Projects/diagram.png.
	rr = env.doBearer(http.MethodGet, "/api/tree", env.readTok, "")
	if rr.Code != http.StatusOK {
		t.Fatalf("token /api/tree = %d body=%s", rr.Code, rr.Body.String())
	}
	var scopedTree index.TreeResponse
	if err := json.Unmarshal(rr.Body.Bytes(), &scopedTree); err != nil {
		t.Fatal(err)
	}
	if scopedTree.NoteCount != 2 {
		t.Fatalf("scoped tree NoteCount = %d, want 2", scopedTree.NoteCount)
	}
	var treePaths []string
	collectTreePaths(scopedTree.Root, &treePaths)
	joined := strings.Join(treePaths, ",")
	for _, forbidden := range []string{"Private", "Secret", "HiddenNote", "NoAgent", "README", "Work"} {
		if strings.Contains(joined, forbidden) {
			t.Errorf("scoped /api/tree leaked %q: %v", forbidden, treePaths)
		}
	}
	for _, expected := range []string{"Projects", "Projects/Spec.md", "Projects/Notes.md", "Projects/diagram.png"} {
		if !strings.Contains(joined, expected) {
			t.Errorf("scoped /api/tree missing %q: %v", expected, treePaths)
		}
	}

	// 2. GET /api/files: only allowed non-opted-out notes.
	rr = env.doBearer(http.MethodGet, "/api/files", env.readTok, "")
	var filesResp struct {
		Files []index.FileEntry `json:"files"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &filesResp)
	if len(filesResp.Files) != 2 {
		t.Fatalf("scoped /api/files len = %d (%+v), want 2", len(filesResp.Files), filesResp.Files)
	}

	// 3. GET /api/search: excluded notes and tags never surface.
	for _, q := range []string{"q=Secret", "q=Personal", "q=Classified", "q=Opted", "tag=topsecret", "tag=diary", "tag=work"} {
		rr = env.doBearer(http.MethodGet, "/api/search?"+q, env.readTok, "")
		var sr index.SearchResponse
		_ = json.Unmarshal(rr.Body.Bytes(), &sr)
		if len(sr.Results) != 0 {
			t.Errorf("scoped /api/search?%s leaked results: %+v", q, sr.Results)
		}
	}
	// Searching a term that appears in an allowed note (linking to Private/Diary) returns only the allowed note.
	rr = env.doBearer(http.MethodGet, "/api/search?q=Diary", env.readTok, "")
	var diarySR index.SearchResponse
	_ = json.Unmarshal(rr.Body.Bytes(), &diarySR)
	if len(diarySR.Results) != 1 || diarySR.Results[0].Path != "Projects/Spec.md" {
		t.Errorf("scoped /api/search?q=Diary = %+v, want only Projects/Spec.md", diarySR.Results)
	}
	rr = env.doBearer(http.MethodGet, "/api/search?q=Spec", env.readTok, "")
	var sr index.SearchResponse
	_ = json.Unmarshal(rr.Body.Bytes(), &sr)
	if len(sr.Results) != 2 {
		t.Errorf("scoped /api/search?q=Spec got %d results (%+v), want 2", len(sr.Results), sr.Results)
	}

	// 4. GET /api/tags: only #project (count 2).
	rr = env.doBearer(http.MethodGet, "/api/tags", env.readTok, "")
	var tagsResp struct {
		Tags []index.TagCount `json:"tags"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &tagsResp)
	if len(tagsResp.Tags) != 1 || tagsResp.Tags[0].Tag != "project" || tagsResp.Tags[0].Count != 2 {
		t.Errorf("scoped /api/tags = %+v, want [{project 2}]", tagsResp.Tags)
	}

	// 5. GET /api/graph: only 2 visible nodes and edges between them.
	rr = env.doBearer(http.MethodGet, "/api/graph", env.readTok, "")
	var graph index.GraphResponse
	_ = json.Unmarshal(rr.Body.Bytes(), &graph)
	if len(graph.Nodes) != 2 || len(graph.Edges) != 2 {
		t.Errorf("scoped /api/graph nodes=%+v edges=%+v, want 2 nodes & 2 edges", graph.Nodes, graph.Edges)
	}

	// 6. GET /api/resolve: denied and opted-out targets return found=false.
	for _, target := range []string{"Diary", "Private/Diary", "HiddenNote", "NoAgent", "Classified", "secret.png", "README"} {
		rr = env.doBearer(http.MethodGet, "/api/resolve?target="+target, env.readTok, "")
		var res index.ResolveResponse
		_ = json.Unmarshal(rr.Body.Bytes(), &res)
		if res.Found {
			t.Errorf("scoped /api/resolve?target=%s unexpectedly resolved to %q", target, res.Path)
		}
	}
	rr = env.doBearer(http.MethodGet, "/api/resolve?target=Spec", env.readTok, "")
	var okRes index.ResolveResponse
	_ = json.Unmarshal(rr.Body.Bytes(), &okRes)
	if !okRes.Found || okRes.Path != "Projects/Spec.md" {
		t.Errorf("scoped /api/resolve?target=Spec = %+v", okRes)
	}

	// 7. GET /api/note: allowed note filters backlinks and outgoing resolvedPaths.
	rr = env.doBearer(http.MethodGet, "/api/note?path=Projects/Spec.md", env.readTok, "")
	if rr.Code != http.StatusOK {
		t.Fatalf("scoped GET Projects/Spec.md = %d", rr.Code)
	}
	var noteResp struct {
		Links     []index.Link     `json:"links"`
		Backlinks []index.Backlink `json:"backlinks"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &noteResp)
	if len(noteResp.Backlinks) != 1 || noteResp.Backlinks[0].Path != "Projects/Notes.md" {
		t.Errorf("scoped backlinks leaked excluded notes: %+v", noteResp.Backlinks)
	}
	for _, l := range noteResp.Links {
		if l.Target == "Projects/Notes" && l.ResolvedPath != "Projects/Notes.md" {
			t.Errorf("expected allowed link Projects/Notes to resolve, got %+v", l)
		}
		if (l.Target == "Private/Diary" || l.Target == "Projects/HiddenNote") && l.ResolvedPath != "" {
			t.Errorf("excluded link %q leaked resolvedPath %q", l.Target, l.ResolvedPath)
		}
	}

	// 8. GET /api/note: denied paths -> 403; frontmatter opt-out notes -> 404 (same as nonexistent).
	for _, denied := range []string{"Private/Diary.md", "Projects/Secret/Classified.md", "README.md"} {
		if code := env.doBearer(http.MethodGet, "/api/note?path="+denied, env.readTok, "").Code; code != http.StatusForbidden {
			t.Errorf("GET denied %s = %d, want 403", denied, code)
		}
	}
	for _, hidden := range []string{"Projects/HiddenNote.md", "Projects/NoAgent.md", "Projects/DoesNotExist.md"} {
		if code := env.doBearer(http.MethodGet, "/api/note?path="+hidden, env.readTok, "").Code; code != http.StatusNotFound {
			t.Errorf("GET opted-out/missing %s = %d, want 404", hidden, code)
		}
	}

	// 9. GET /api/asset: allowed asset 200, denied asset 403.
	if code := env.doBearer(http.MethodGet, "/api/asset?path=Projects/diagram.png", env.readTok, "").Code; code != http.StatusOK {
		t.Errorf("GET allowed asset = %d, want 200", code)
	}
	if code := env.doBearer(http.MethodGet, "/api/asset?path=Projects/Secret/secret.png", env.readTok, "").Code; code != http.StatusForbidden {
		t.Errorf("GET denied asset = %d, want 403", code)
	}

	// 10. GET /api/config: filters sub-vault dailyNotes to allowed scope and disables gitEnabled.
	rr = env.doBearer(http.MethodGet, "/api/config", env.readTok, "")
	var cfgResp struct {
		GitEnabled bool                    `json:"gitEnabled"`
		DailyNotes []vault.DailyNoteConfig `json:"dailyNotes"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &cfgResp)
	if cfgResp.GitEnabled {
		t.Error("expected gitEnabled=false for scoped token")
	}
	if len(cfgResp.DailyNotes) != 1 || cfgResp.DailyNotes[0].Vault != "Projects" {
		t.Errorf("scoped /api/config dailyNotes = %+v, want only Projects", cfgResp.DailyNotes)
	}

	// 11. GET /api/git/status blocked for scoped token; all mutations blocked for read-only token.
	if code := env.doBearer(http.MethodGet, "/api/git/status", env.readTok, "").Code; code != http.StatusForbidden {
		t.Errorf("GET /api/git/status for scoped token = %d, want 403", code)
	}
	mutations := []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPut, "/api/note?path=Projects/New.md", `{"content":"hi"}`},
		{http.MethodDelete, "/api/note?path=Projects/Notes.md", ``},
		{http.MethodPost, "/api/note/rename", `{"from":"Projects/Notes.md","to":"Projects/Notes2.md"}`},
		{http.MethodPost, "/api/folder", `{"path":"Projects/Sub"}`},
		{http.MethodPost, "/api/daily-note", `{"vault":"Projects","date":"2026-12-31"}`},
		{http.MethodPost, "/api/asset?path=Projects/new.png", `png`},
		{http.MethodPut, "/api/fonts", `{"vault":"Projects"}`},
		{http.MethodPut, "/api/hotkeys", `{"hotkeys":{}}`},
		{http.MethodPut, "/api/daily-note/config", `{"vault":"Projects","folder":"Daily","format":"YYYY-MM-DD"}`},
		{http.MethodPut, "/api/git/config", `{"autoSyncEnabled":true,"autoSyncIntervalMinutes":1440}`},
		{http.MethodPost, "/api/git/pull", ``},
		{http.MethodPost, "/api/git/sync", `{}`},
	}
	for _, m := range mutations {
		if code := env.doBearer(m.method, m.path, env.readTok, m.body).Code; code != http.StatusForbidden {
			t.Errorf("read token %s %s = %d, want 403", m.method, m.path, code)
		}
	}
}

func TestScopedReadWriteTokenEnforcesWriteAndRenameBoundaries(t *testing.T) {
	env := setupScopedTestServer(t)

	// Allowed note create, update, and soft delete succeed.
	if code := env.doBearer(http.MethodPut, "/api/note?path=Projects/AgentDraft.md", env.rwTok, `{"content":"# Draft\n"}`).Code; code != http.StatusCreated {
		t.Fatalf("rw token PUT allowed note = %d, want 201", code)
	}
	if code := env.doBearer(http.MethodDelete, "/api/note?path=Projects/AgentDraft.md", env.rwTok, "").Code; code != http.StatusOK {
		t.Fatalf("rw token DELETE allowed note = %d, want 200", code)
	}

	// Allowed folder & daily note creation succeed.
	if code := env.doBearer(http.MethodPost, "/api/folder", env.rwTok, `{"path":"Projects/2026"}`).Code; code != http.StatusCreated {
		t.Fatalf("rw token POST allowed folder = %d, want 201", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/daily-note", env.rwTok, `{"vault":"Projects","date":"2026-12-31"}`).Code; code != http.StatusCreated {
		t.Fatalf("rw token POST allowed daily note = %d, want 201", code)
	}

	// Denied paths & opted-out notes cannot be overwritten, deleted, or created.
	if code := env.doBearer(http.MethodPut, "/api/note?path=Private/Hack.md", env.rwTok, `{"content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token PUT Private/Hack.md = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPut, "/api/note?path=Projects/Secret/Hack.md", env.rwTok, `{"content":"x"}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token PUT Projects/Secret/Hack.md = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPut, "/api/note?path=Projects/HiddenNote.md", env.rwTok, `{"content":"clobber","force":true}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token overwrite opted-out note = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodDelete, "/api/note?path=Projects/HiddenNote.md", env.rwTok, "").Code; code != http.StatusNotFound {
		t.Errorf("rw token DELETE opted-out note = %d, want 404", code)
	}
	if _, err := os.Stat(filepath.Join(env.dir, "Projects/HiddenNote.md")); err != nil {
		t.Fatalf("opted-out note was unexpectedly removed: %v", err)
	}

	// Denied folders, daily notes, vault settings, and git mutations are all rejected.
	if code := env.doBearer(http.MethodPost, "/api/folder", env.rwTok, `{"path":"Projects/Secret/Sub"}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token POST denied folder = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/daily-note", env.rwTok, `{"vault":"Work","date":"2026-12-31"}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token POST Work daily note = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/daily-note", env.rwTok, `{"vault":"","date":"2026-12-31"}`).Code; code != http.StatusForbidden {
		t.Errorf("rw token POST root daily note = %d, want 403", code)
	}
	for _, m := range []struct{ method, path, body string }{
		{http.MethodPut, "/api/fonts", `{"vault":"Projects","baseFontSize":18}`},
		{http.MethodPut, "/api/hotkeys", `{"hotkeys":{}}`},
		{http.MethodPut, "/api/daily-note/config", `{"vault":"Projects","folder":"Daily","format":"YYYY-MM-DD"}`},
		{http.MethodPut, "/api/git/config", `{"autoSyncEnabled":true,"autoSyncIntervalMinutes":1440}`},
		{http.MethodPost, "/api/git/pull", ``},
		{http.MethodPost, "/api/git/sync", `{}`},
	} {
		if code := env.doBearer(m.method, m.path, env.rwTok, m.body).Code; code != http.StatusForbidden {
			t.Errorf("rw token %s %s = %d, want 403", m.method, m.path, code)
		}
	}

	// Rename inside allowed scope updates ONLY in-scope referrers and does not mutate or leak out-of-scope notes.
	rr := env.doBearer(http.MethodPost, "/api/note/rename", env.rwTok, `{"from":"Projects/Spec.md","to":"Projects/SpecV2.md","updateLinks":true}`)
	if rr.Code != http.StatusOK {
		t.Fatalf("rw token rename allowed note = %d body=%s", rr.Code, rr.Body.String())
	}
	var renResp struct {
		UpdatedFiles []string `json:"updatedFiles"`
	}
	_ = json.Unmarshal(rr.Body.Bytes(), &renResp)
	if len(renResp.UpdatedFiles) != 1 || renResp.UpdatedFiles[0] != "Projects/Notes.md" {
		t.Errorf("rename updatedFiles = %v, want only [Projects/Notes.md]", renResp.UpdatedFiles)
	}
	diaryRaw, _ := os.ReadFile(filepath.Join(env.dir, "Private/Diary.md"))
	if !bytes.Contains(diaryRaw, []byte("[[Projects/Spec]]")) {
		t.Errorf("out-of-scope Private/Diary.md was unexpectedly rewritten: %s", string(diaryRaw))
	}
	hiddenRaw, _ := os.ReadFile(filepath.Join(env.dir, "Projects/HiddenNote.md"))
	if !bytes.Contains(hiddenRaw, []byte("[[Projects/Spec]]")) {
		t.Errorf("opted-out Projects/HiddenNote.md was unexpectedly rewritten: %s", string(hiddenRaw))
	}

	// Moving out of scope, moving opted-out note, or moving a directory containing denied/opted-out notes must fail.
	if code := env.doBearer(http.MethodPost, "/api/note/rename", env.rwTok, `{"from":"Projects/Notes.md","to":"Private/Notes.md"}`).Code; code != http.StatusForbidden {
		t.Errorf("rename into denied scope = %d, want 403", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/note/rename", env.rwTok, `{"from":"Projects/HiddenNote.md","to":"Projects/Revealed.md"}`).Code; code != http.StatusNotFound {
		t.Errorf("rename opted-out note = %d, want 404", code)
	}
	if code := env.doBearer(http.MethodPost, "/api/note/rename", env.rwTok, `{"from":"Projects","to":"ProjectsMoved"}`).Code; code != http.StatusForbidden {
		t.Errorf("rename directory containing excluded paths = %d, want 403", code)
	}
}
