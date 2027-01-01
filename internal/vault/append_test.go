package vault

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAppendToMarkdownSectionsAndFences(t *testing.T) {
	doc := strings.Join([]string{
		"---",
		"title: Daily",
		"---",
		"# Daily",
		"",
		"```markdown",
		"## Tasks",
		"not the real heading",
		"```",
		"",
		"## Tasks",
		"- [ ] First",
		"",
		"## Notes",
		"Some notes.",
		"",
	}, "\n")

	// Appends under the real ## Tasks heading (ignoring fenced code block) and preserves blank line before ## Notes.
	out, createdHeading, err := AppendToMarkdown(doc, "- [ ] Second", "Tasks", false, 2)
	if err != nil {
		t.Fatalf("AppendToMarkdown failed: %v", err)
	}
	if createdHeading {
		t.Fatal("expected headingCreated=false")
	}
	want := strings.Join([]string{
		"---",
		"title: Daily",
		"---",
		"# Daily",
		"",
		"```markdown",
		"## Tasks",
		"not the real heading",
		"```",
		"",
		"## Tasks",
		"- [ ] First",
		"- [ ] Second",
		"",
		"## Notes",
		"Some notes.",
		"",
	}, "\n")
	if out != want {
		t.Fatalf("unexpected section append:\ngot:\n%s\nwant:\n%s", out, want)
	}

	// Missing heading returns ErrHeadingNotFound when createHeading=false.
	if _, _, err := AppendToMarkdown(doc, "log entry", "Missing", false, 2); !errors.Is(err, ErrHeadingNotFound) {
		t.Fatalf("expected ErrHeadingNotFound, got %v", err)
	}

	// Missing heading creates section cleanly when createHeading=true.
	outCreated, createdHeading, err := AppendToMarkdown(doc, "log entry", "## Log", true, 3)
	if err != nil || !createdHeading {
		t.Fatalf("createHeading failed: created=%t err=%v", createdHeading, err)
	}
	if !strings.HasSuffix(outCreated, "Some notes.\n\n### Log\nlog entry\n") {
		t.Fatalf("unexpected created heading output:\n%s", outCreated)
	}

	// Appending without heading adds to bottom cleanly.
	outBottom, _, err := AppendToMarkdown("# Hello", "World", "", false, 2)
	if err != nil || outBottom != "# Hello\nWorld\n" {
		t.Fatalf("bottom append = %q err=%v", outBottom, err)
	}
}

func TestVaultAppendNotePreservesCRLFAndChecksETag(t *testing.T) {
	dir := t.TempDir()
	crlfPath := filepath.Join(dir, "CRLF.md")
	initial := "## Tasks\r\n- [ ] One\r\n\r\n## Log\r\nStart\r\n"
	if err := os.WriteFile(crlfPath, []byte(initial), 0o644); err != nil {
		t.Fatal(err)
	}

	v, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()

	// Stale ETag returns ConflictError.
	if _, err := v.AppendNote("CRLF.md", "- [ ] Two", AppendOptions{Heading: "Tasks", ExpectedETag: "sha256-stale"}); err == nil {
		t.Fatal("expected conflict error on stale etag")
	} else {
		var ce *ConflictError
		if !errors.As(err, &ce) {
			t.Fatalf("expected ConflictError, got %T: %v", err, err)
		}
	}

	// Valid append preserves CRLF on disk.
	res, err := v.AppendNote("CRLF.md", "- [ ] Two", AppendOptions{Heading: "Tasks", ExpectedETag: ETag([]byte(initial))})
	if err != nil {
		t.Fatalf("AppendNote failed: %v", err)
	}
	if res.Created || res.HeadingCreated {
		t.Fatalf("unexpected flags: %+v", res)
	}
	disk, err := os.ReadFile(crlfPath)
	if err != nil {
		t.Fatal(err)
	}
	wantDisk := "## Tasks\r\n- [ ] One\r\n- [ ] Two\r\n\r\n## Log\r\nStart\r\n"
	if string(disk) != wantDisk {
		t.Fatalf("disk bytes = %q, want %q", string(disk), wantDisk)
	}

	// Nonexistent note rejected unless CreateIfMissing=true.
	if _, err := v.AppendNote("Inbox/New.md", "hi", AppendOptions{}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
	createdRes, err := v.AppendNote("Inbox/New.md", "Captured item", AppendOptions{
		Heading:         "Inbox",
		CreateIfMissing: true,
		CreateHeading:   true,
	})
	if err != nil || !createdRes.Created || !createdRes.HeadingCreated {
		t.Fatalf("AppendNote createIfMissing failed: res=%+v err=%v", createdRes, err)
	}
	newDisk, _ := os.ReadFile(filepath.Join(dir, "Inbox/New.md"))
	if string(newDisk) != "## Inbox\nCaptured item\n" {
		t.Fatalf("new note content = %q", string(newDisk))
	}
}
