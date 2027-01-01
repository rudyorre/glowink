package vault

import (
	"bytes"
	"errors"
	"io/fs"
	"path"
	"strings"
)

// ErrHeadingNotFound is returned by AppendNote when a requested target heading does not exist
// and CreateHeading is false.
var ErrHeadingNotFound = errors.New("heading not found")

// AppendOptions controls section-safe note appends via Vault.AppendNote.
type AppendOptions struct {
	Heading         string
	CreateIfMissing bool
	CreateHeading   bool
	HeadingLevel    int
	ExpectedETag    string
}

// AppendResult describes the written note after AppendNote succeeds.
type AppendResult struct {
	WriteResult
	HeadingCreated bool
}

// AppendNote atomically appends addition to the end of a note or under a target ATX heading,
// preserving existing CRLF line endings and checking optional ETag concurrency under the vault lock.
func (v *Vault) AppendNote(rel, addition string, opts AppendOptions) (AppendResult, error) {
	clean, err := ValidateNotePath(rel)
	if err != nil {
		return AppendResult{}, err
	}
	if strings.TrimSpace(addition) == "" {
		return AppendResult{}, errors.New("append content must not be empty")
	}

	v.mu.Lock()
	defer v.mu.Unlock()

	var existingRaw []byte
	var existingPerm fs.FileMode = 0o644
	created := false

	info, err := v.root.Lstat(clean)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			return AppendResult{}, mapRootErr(err)
		}
		if !opts.CreateIfMissing {
			return AppendResult{}, ErrNotFound
		}
		if opts.ExpectedETag != "" {
			return AppendResult{}, &ConflictError{CurrentETag: ""}
		}
		created = true
	} else {
		if info.IsDir() {
			return AppendResult{}, ErrInvalidPath
		}
		if info.Mode()&fs.ModeSymlink != 0 {
			st, stErr := v.root.Stat(clean)
			if stErr != nil || st.IsDir() {
				return AppendResult{}, ErrInvalidPath
			}
			info = st
		}
		existingRaw, err = v.root.ReadFile(clean)
		if err != nil {
			return AppendResult{}, mapRootErr(err)
		}
		if opts.ExpectedETag != "" {
			curETag := ETag(existingRaw)
			if curETag != opts.ExpectedETag {
				return AppendResult{}, &ConflictError{
					CurrentETag:  curETag,
					CurrentMtime: info.ModTime().UTC(),
				}
			}
		}
		if perm := info.Mode().Perm(); perm != 0 {
			existingPerm = perm
		}
	}

	updated, headingCreated, err := AppendToMarkdown(
		string(existingRaw),
		addition,
		opts.Heading,
		opts.CreateHeading,
		opts.HeadingLevel,
	)
	if err != nil {
		return AppendResult{}, err
	}

	useCRLF := !created && bytes.Contains(existingRaw, []byte("\r\n"))
	outStr := updated
	if useCRLF {
		outStr = strings.ReplaceAll(strings.ReplaceAll(updated, "\r\n", "\n"), "\n", "\r\n")
	}
	outBytes := []byte(outStr)

	if parent := path.Dir(clean); parent != "." && parent != "" {
		if err := v.root.MkdirAll(parent, 0o755); err != nil {
			return AppendResult{}, mapRootErr(err)
		}
	}

	if err := v.atomicWriteLocked(clean, outBytes, existingPerm); err != nil {
		return AppendResult{}, err
	}

	st, err := v.root.Stat(clean)
	if err != nil {
		return AppendResult{}, mapRootErr(err)
	}

	return AppendResult{
		WriteResult: WriteResult{
			Path:    clean,
			ETag:    ETag(outBytes),
			Mtime:   st.ModTime().UTC(),
			Size:    st.Size(),
			Created: created,
		},
		HeadingCreated: headingCreated,
	}, nil
}

// AppendToMarkdown inserts addition at the end of existing or at the end of the named ATX heading's
// section, skipping YAML frontmatter and fenced code blocks. Always returns LF-normalized text.
func AppendToMarkdown(existing, addition, heading string, createHeading bool, headingLevel int) (string, bool, error) {
	normExisting := strings.ReplaceAll(existing, "\r\n", "\n")
	add := strings.Trim(strings.ReplaceAll(addition, "\r\n", "\n"), "\n")
	if strings.TrimSpace(add) == "" {
		return "", false, errors.New("append content must not be empty")
	}

	cleanHeading := normalizeTargetHeading(heading)
	if cleanHeading == "" {
		if normExisting == "" {
			return add + "\n", false, nil
		}
		if strings.HasSuffix(normExisting, "\n") {
			return normExisting + add + "\n", false, nil
		}
		return normExisting + "\n" + add + "\n", false, nil
	}

	var lines []string
	if normExisting != "" {
		trimmedTrailing := strings.TrimSuffix(normExisting, "\n")
		lines = strings.Split(trimmedTrailing, "\n")
	}

	startIdx := skipFrontmatterLines(lines)
	targetLower := strings.ToLower(cleanHeading)

	foundIdx := -1
	foundLevel := 0
	inFence := false
	var fenceChar byte
	fenceLen := 0

	for i := startIdx; i < len(lines); i++ {
		if ch, fl, ok := parseFenceLine(lines[i]); ok {
			if !inFence {
				inFence = true
				fenceChar = ch
				fenceLen = fl
			} else if ch == fenceChar && fl >= fenceLen && strings.TrimSpace(lines[i][leadingSpaces(lines[i])+fl:]) == "" {
				inFence = false
			}
			continue
		}
		if inFence {
			continue
		}
		if lvl, text, ok := parseATXHeadingLine(lines[i]); ok {
			if strings.ToLower(text) == targetLower {
				foundIdx = i
				foundLevel = lvl
				break
			}
		}
	}

	if foundIdx >= 0 {
		sectionEnd := len(lines)
		inFence = false
		fenceChar = 0
		fenceLen = 0
		for i := foundIdx + 1; i < len(lines); i++ {
			if ch, fl, ok := parseFenceLine(lines[i]); ok {
				if !inFence {
					inFence = true
					fenceChar = ch
					fenceLen = fl
				} else if ch == fenceChar && fl >= fenceLen && strings.TrimSpace(lines[i][leadingSpaces(lines[i])+fl:]) == "" {
					inFence = false
				}
				continue
			}
			if inFence {
				continue
			}
			if lvl, _, ok := parseATXHeadingLine(lines[i]); ok && lvl <= foundLevel {
				sectionEnd = i
				break
			}
		}

		// Insert right after the last non-blank line in the section so trailing blank lines
		// separating this section from the next heading stay intact.
		insertIdx := sectionEnd
		for insertIdx > foundIdx+1 && strings.TrimSpace(lines[insertIdx-1]) == "" {
			insertIdx--
		}

		addLines := strings.Split(add, "\n")
		out := make([]string, 0, len(lines)+len(addLines))
		out = append(out, lines[:insertIdx]...)
		out = append(out, addLines...)
		out = append(out, lines[insertIdx:]...)
		return strings.Join(out, "\n") + "\n", false, nil
	}

	if !createHeading {
		return "", false, ErrHeadingNotFound
	}

	lvl := headingLevel
	if lvl < 1 || lvl > 6 {
		lvl = 2
	}
	headingLine := strings.Repeat("#", lvl) + " " + cleanHeading
	if strings.TrimSpace(normExisting) == "" {
		return headingLine + "\n" + add + "\n", true, nil
	}
	trimmed := strings.TrimRight(normExisting, "\n")
	return trimmed + "\n\n" + headingLine + "\n" + add + "\n", true, nil
}

func normalizeTargetHeading(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimLeft(s, "#")
	s = strings.TrimSpace(s)
	// Strip optional closing ATX hashes ("## Heading ##").
	if trimmed := strings.TrimRight(s, "#"); len(trimmed) < len(s) && (trimmed == "" || strings.HasSuffix(trimmed, " ") || strings.HasSuffix(trimmed, "\t")) {
		s = strings.TrimSpace(trimmed)
	}
	return s
}

func skipFrontmatterLines(lines []string) int {
	if len(lines) < 2 {
		return 0
	}
	first := strings.TrimPrefix(lines[0], "\uFEFF")
	if strings.TrimRight(first, " \t") != "---" {
		return 0
	}
	for i := 1; i < len(lines); i++ {
		t := strings.TrimRight(lines[i], " \t")
		if t == "---" || t == "..." {
			return i + 1
		}
	}
	return 0
}

func parseATXHeadingLine(line string) (int, string, bool) {
	trimmed := strings.TrimLeft(line, " ")
	if len(line)-len(trimmed) > 3 {
		return 0, "", false
	}
	lvl := 0
	for lvl < len(trimmed) && lvl < 6 && trimmed[lvl] == '#' {
		lvl++
	}
	if lvl == 0 || lvl >= len(trimmed) || (trimmed[lvl] != ' ' && trimmed[lvl] != '\t') {
		return 0, "", false
	}
	text := strings.TrimSpace(trimmed[lvl+1:])
	if cleaned := strings.TrimRight(text, "#"); len(cleaned) < len(text) && (cleaned == "" || strings.HasSuffix(cleaned, " ") || strings.HasSuffix(cleaned, "\t")) {
		text = strings.TrimSpace(cleaned)
	}
	if text == "" {
		return 0, "", false
	}
	return lvl, text, true
}
