package index

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/rudyorre/glowink/internal/vault"
)

func TestParseBlockRefsAndHeadingStrip(t *testing.T) {
	doc := strings.Join([]string{
		"---",
		"title: Anchors",
		"---",
		"# Intro ^heading-id",
		"",
		"Important paragraph here. ^para-1",
		"- Task item ^task-2",
		"",
		"```",
		"Not a block ^inside-code",
		"```",
		"Inline `^not-block` code",
		"%% Hidden comment ^in-comment %%",
	}, "\n")

	parsed := ParseMarkdown("Anchors.md", doc)
	if len(parsed.Headings) != 1 || parsed.Headings[0].Text != "Intro" || parsed.Headings[0].Line != 4 {
		t.Fatalf("unexpected headings: %+v", parsed.Headings)
	}
	if len(parsed.Blocks) != 3 {
		t.Fatalf("expected 3 block refs, got %+v", parsed.Blocks)
	}
	want := []BlockRef{
		{ID: "heading-id", Line: 4},
		{ID: "para-1", Line: 6},
		{ID: "task-2", Line: 7},
	}
	for i, w := range want {
		if parsed.Blocks[i] != w {
			t.Errorf("block[%d] = %+v, want %+v", i, parsed.Blocks[i], w)
		}
	}
}

func TestUnlinkedMentionsAndReplaceMention(t *testing.T) {
	dir := t.TempDir()
	write := func(rel, body string) {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		_ = os.MkdirAll(filepath.Dir(full), 0o755)
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	write("Projects/Glowink.md", "---\naliases: [Glowink App]\n---\n# Glowink\n")
	write("Projects/Plan.md", strings.Join([]string{
		"---",
		"note: Glowink in frontmatter should be skipped",
		"---",
		"We are shipping Glowink soon.",
		"Already linked [[Glowink]] and [Glowink](https://example.com) and https://example.com/Glowink.",
		"Code `Glowink` and tag #Glowink and %% Glowink %% should be skipped.",
		"Also mention Glowink App as an alias!",
		"Substring Glowinker should not match.",
		"```",
		"Glowink in fenced code",
		"```",
	}, "\n"))
	write("Private/Secret.md", "Glowink mentioned in private note.")

	v, err := vault.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	idx, err := New(v)
	if err != nil {
		t.Fatal(err)
	}

	// Unrestricted sees both Projects/Plan.md (2 mentions) and Private/Secret.md (1 mention).
	all := idx.UnlinkedMentions("Projects/Glowink.md", 50)
	if len(all) != 3 {
		t.Fatalf("expected 3 unlinked mentions, got %+v", all)
	}
	if all[0].Path != "Private/Secret.md" || all[0].Matched != "Glowink" {
		t.Errorf("unexpected mention[0]: %+v", all[0])
	}
	if all[1].Path != "Projects/Plan.md" || all[1].Line != 4 || all[1].Matched != "Glowink" {
		t.Errorf("unexpected mention[1]: %+v", all[1])
	}
	if all[2].Path != "Projects/Plan.md" || all[2].Line != 7 || all[2].Matched != "Glowink App" {
		t.Errorf("unexpected mention[2]: %+v", all[2])
	}

	// Scoped filter hides Private/Secret.md.
	scoped := idx.UnlinkedMentions("Projects/Glowink.md", 50, &Filter{
		AllowNote: func(rel string, _ map[string]any) bool {
			return strings.HasPrefix(rel, "Projects/")
		},
	})
	if len(scoped) != 2 {
		t.Fatalf("expected 2 scoped mentions, got %+v", scoped)
	}

	// FormatShortestWikilink emits bare link for exact match and aliased link for alias match.
	if got := idx.FormatShortestWikilink("Projects/Glowink.md", "Glowink"); got != "[[Glowink]]" {
		t.Errorf("FormatShortestWikilink exact = %q", got)
	}
	if got := idx.FormatShortestWikilink("Projects/Glowink.md", "Glowink App"); got != "[[Glowink|Glowink App]]" {
		t.Errorf("FormatShortestWikilink alias = %q", got)
	}

	// ReplaceMentionInMarkdown converts exact mention while preserving CRLF.
	src := "Line 1\r\nWe love Glowink App today.\r\n"
	updated, ok := ReplaceMentionInMarkdown(src, 2, "Glowink App", "[[Glowink|Glowink App]]", 8)
	if !ok {
		t.Fatal("expected ReplaceMentionInMarkdown to succeed")
	}
	want := "Line 1\r\nWe love [[Glowink|Glowink App]] today.\r\n"
	if updated != want {
		t.Fatalf("replaced = %q, want %q", updated, want)
	}
	// Repeating on the now-linked line returns false (idempotent).
	if _, ok := ReplaceMentionInMarkdown(updated, 2, "Glowink App", "[[Glowink|Glowink App]]", 8); ok {
		t.Fatal("expected already-linked mention to be skipped")
	}
}
