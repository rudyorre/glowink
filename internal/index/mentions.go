package index

import (
	"path"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	defaultUnlinkedMentionLimit = 50
	maxMentionsPerNote          = 5
)

// UnlinkedMention represents a plain-text mention of a note's title or alias in another note.
type UnlinkedMention struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Line    int    `json:"line"`
	Start   int    `json:"start"`
	End     int    `json:"end"`
	Matched string `json:"matched"`
	Context string `json:"context"`
}

// UnlinkedMentions scans visible notes for unlinked plain-text mentions of targetPath's basename and aliases.
func (idx *Index) UnlinkedMentions(targetPath string, limit int, filters ...*Filter) []UnlinkedMention {
	f := firstFilter(filters)
	idx.RefreshIfStale()

	idx.mu.RLock()
	defer idx.mu.RUnlock()
	return idx.unlinkedMentionsLocked(targetPath, limit, f)
}

func (idx *Index) unlinkedMentionsLocked(targetPath string, limit int, f *Filter) []UnlinkedMention {
	if limit <= 0 {
		limit = defaultUnlinkedMentionLimit
	}
	if limit > 200 {
		limit = 200
	}

	target, ok := idx.notes[targetPath]
	if !ok {
		return []UnlinkedMention{}
	}

	terms := collectMentionTerms(target.Basename, target.Parsed.Aliases)
	if len(terms) == 0 {
		return []UnlinkedMention{}
	}

	notePaths := make([]string, 0, len(idx.notes))
	for p := range idx.notes {
		if p == targetPath {
			continue
		}
		notePaths = append(notePaths, p)
	}
	sort.Strings(notePaths)

	out := make([]UnlinkedMention, 0)
	for _, p := range notePaths {
		if len(out) >= limit {
			break
		}
		n := idx.notes[p]
		if !f.allowsNote(n.Path, n.Parsed.Frontmatter) {
			continue
		}

		// Fast pre-check against lowercased full body to skip non-matching notes quickly.
		hasCandidate := false
		for _, term := range terms {
			if strings.Contains(n.Lower, term.lower) {
				hasCandidate = true
				break
			}
		}
		if !hasCandidate {
			continue
		}

		found := scanNoteUnlinkedMentions(n, terms, min(maxMentionsPerNote, limit-len(out)))
		out = append(out, found...)
	}

	return out
}

type mentionTerm struct {
	raw        string
	lower      string
	lowerRunes []rune
}

func collectMentionTerms(basename string, aliases []string) []mentionTerm {
	seen := make(map[string]struct{})
	terms := make([]mentionTerm, 0, 1+len(aliases))
	add := func(raw string) {
		trimmed := strings.TrimSpace(raw)
		if utf8.RuneCountInString(trimmed) < 2 {
			return
		}
		lower := strings.ToLower(trimmed)
		if _, dup := seen[lower]; dup {
			return
		}
		seen[lower] = struct{}{}
		terms = append(terms, mentionTerm{
			raw:        trimmed,
			lower:      lower,
			lowerRunes: []rune(lower),
		})
	}
	add(basename)
	for _, a := range aliases {
		add(a)
	}
	// Longest terms first so longer aliases match before shorter substrings.
	sort.Slice(terms, func(i, j int) bool {
		if len(terms[i].lowerRunes) != len(terms[j].lowerRunes) {
			return len(terms[i].lowerRunes) > len(terms[j].lowerRunes)
		}
		return terms[i].lower < terms[j].lower
	})
	return terms
}

func scanNoteUnlinkedMentions(n *indexedNote, terms []mentionTerm, capPerNote int) []UnlinkedMention {
	if capPerNote <= 0 {
		return nil
	}
	norm := strings.TrimPrefix(n.Content, "\uFEFF")
	norm = strings.ReplaceAll(norm, "\r\n", "\n")
	lines := strings.Split(norm, "\n")

	startIdx := 0
	if len(lines) >= 2 && strings.TrimRight(lines[0], " \t") == "---" {
		for i := 1; i < len(lines); i++ {
			t := strings.TrimRight(lines[i], " \t")
			if t == "---" || t == "..." {
				startIdx = i + 1
				break
			}
		}
	}

	var out []UnlinkedMention
	inFence := false
	var fenceChar byte
	fenceLen := 0
	inComment := false

	for i := startIdx; i < len(lines); i++ {
		if len(out) >= capPerNote {
			break
		}
		line := lines[i]
		if !inComment {
			if fChar, fLen, ok := parseFence(line); ok {
				if !inFence {
					inFence = true
					fenceChar = fChar
					fenceLen = fLen
				} else if fChar == fenceChar && fLen >= fenceLen && strings.TrimSpace(line[leadingSpaces(line)+fLen:]) == "" {
					inFence = false
				}
				continue
			}
		}
		if inFence {
			continue
		}

		masked, nextInComment := maskLineForMentions(line, inComment)
		inComment = nextInComment
		if strings.TrimSpace(masked) == "" {
			continue
		}

		spans := findUnlinkedTermSpans(masked, line, terms)
		for _, sp := range spans {
			if len(out) >= capPerNote {
				break
			}
			ctxSnippet, _, _ := makeMatchSnippet(line, sp.byteStart, sp.byteEnd-sp.byteStart)
			out = append(out, UnlinkedMention{
				Path:    n.Path,
				Name:    n.Name,
				Line:    i + 1,
				Start:   sp.runeStart,
				End:     sp.runeEnd,
				Matched: line[sp.byteStart:sp.byteEnd],
				Context: strings.TrimSpace(ctxSnippet),
			})
		}
	}
	return out
}

type mentionSpan struct {
	runeStart int
	runeEnd   int
	byteStart int
	byteEnd   int
}

// maskLineForMentions replaces %%comments%%, inline code, [[wikilinks]]/![[embeds]],
// full markdown links [text](url), bare URLs, and #tags with spaces of equal rune length
// so character offsets remain exact even with multi-byte Unicode text.
func maskLineForMentions(line string, inComment bool) (string, bool) {
	runes := []rune(line)
	n := len(runes)

	// 1. Mask %%...%% comments.
	for i := 0; i < n; {
		if !inComment {
			if i+1 < n && runes[i] == '%' && runes[i+1] == '%' {
				runes[i], runes[i+1] = ' ', ' '
				inComment = true
				i += 2
				continue
			}
			i++
		} else {
			if i+1 < n && runes[i] == '%' && runes[i+1] == '%' {
				runes[i], runes[i+1] = ' ', ' '
				inComment = false
				i += 2
				continue
			}
			runes[i] = ' '
			i++
		}
	}

	// 2. Mask inline code spans (`...`).
	for i := 0; i < n; {
		if runes[i] != '`' {
			i++
			continue
		}
		ticks := 0
		for i+ticks < n && runes[i+ticks] == '`' {
			ticks++
		}
		j := i + ticks
		found := -1
		for j < n {
			if runes[j] == '`' {
				run := 0
				for j+run < n && runes[j+run] == '`' {
					run++
				}
				if run == ticks {
					found = j + run
					break
				}
				j += run
				continue
			}
			j++
		}
		if found > 0 {
			for k := i; k < found; k++ {
				runes[k] = ' '
			}
			i = found
		} else {
			i += ticks
		}
	}

	// 3. Mask [[wikilinks]] and ![[embeds]].
	for i := 0; i < n; {
		start := i
		prefixLen := 0
		if i+2 < n && runes[i] == '!' && runes[i+1] == '[' && runes[i+2] == '[' {
			prefixLen = 3
		} else if i+1 < n && runes[i] == '[' && runes[i+1] == '[' {
			prefixLen = 2
		}
		if prefixLen == 0 {
			i++
			continue
		}
		closeIdx := -1
		for j := i + prefixLen; j+1 < n; j++ {
			if runes[j] == ']' && runes[j+1] == ']' {
				closeIdx = j + 2
				break
			}
		}
		if closeIdx < 0 {
			break
		}
		for k := start; k < closeIdx; k++ {
			runes[k] = ' '
		}
		i = closeIdx
	}

	// 4. Mask full Markdown links [label](url) and images ![alt](url).
	for i := 0; i < n; i++ {
		if runes[i] != '[' {
			continue
		}
		start := i
		if start > 0 && runes[start-1] == '!' {
			start--
		}
		closeBracket := -1
		for j := i + 1; j < n; j++ {
			if runes[j] == '\\' {
				j++
				continue
			}
			if runes[j] == ']' {
				closeBracket = j
				break
			}
		}
		if closeBracket < 0 || closeBracket+1 >= n || runes[closeBracket+1] != '(' {
			continue
		}
		depth := 1
		j := closeBracket + 2
		for j < n && depth > 0 {
			if runes[j] == '\\' {
				j += 2
				continue
			}
			if runes[j] == '(' {
				depth++
			} else if runes[j] == ')' {
				depth--
			}
			j++
		}
		if depth == 0 {
			for k := start; k < j; k++ {
				runes[k] = ' '
			}
			i = j - 1
		}
	}

	// 5. Mask bare URLs (scheme://...).
	for i := 0; i+2 < n; i++ {
		if runes[i] != ':' || runes[i+1] != '/' || runes[i+2] != '/' {
			continue
		}
		start := i
		for start > 0 {
			r := runes[start-1]
			if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '+' || r == '.' {
				start--
			} else {
				break
			}
		}
		if start == i {
			continue
		}
		end := i + 3
		for end < n && !unicode.IsSpace(runes[end]) && runes[end] != ')' && runes[end] != '>' && runes[end] != '"' && runes[end] != '\'' {
			end++
		}
		for k := start; k < end; k++ {
			runes[k] = ' '
		}
		i = end - 1
	}

	// 6. Mask inline #tags.
	for i := 0; i < n; i++ {
		if runes[i] != '#' {
			continue
		}
		if i > 0 && !unicode.IsSpace(runes[i-1]) {
			continue
		}
		j := i + 1
		for j < n && isTagRune(runes[j]) {
			j++
		}
		if j > i+1 && isValidTag(strings.Trim(string(runes[i+1:j]), "/")) {
			for k := i; k < j; k++ {
				runes[k] = ' '
			}
			i = j - 1
		}
	}

	return string(runes), inComment
}

func isWordRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r)
}

func findUnlinkedTermSpans(masked, original string, terms []mentionTerm) []mentionSpan {
	maskedRunes := []rune(masked)
	origRunes := []rune(original)
	if len(maskedRunes) != len(origRunes) {
		return nil
	}

	// Build rune index -> byte offset lookup for original line.
	byteOffsets := make([]int, len(origRunes)+1)
	off := 0
	for i, r := range origRunes {
		byteOffsets[i] = off
		off += utf8.RuneLen(r)
	}
	byteOffsets[len(origRunes)] = off

	lowerRunes := make([]rune, len(maskedRunes))
	for i, r := range maskedRunes {
		lowerRunes[i] = unicode.ToLower(r)
	}

	used := make([]bool, len(lowerRunes))
	var spans []mentionSpan

	for _, term := range terms {
		tLen := len(term.lowerRunes)
		if tLen == 0 || tLen > len(lowerRunes) {
			continue
		}
		needLeftBoundary := isWordRune(term.lowerRunes[0])
		needRightBoundary := isWordRune(term.lowerRunes[tLen-1])

		for i := 0; i <= len(lowerRunes)-tLen; i++ {
			if used[i] {
				continue
			}
			if needLeftBoundary && i > 0 && isWordRune(origRunes[i-1]) {
				continue
			}
			if needRightBoundary && i+tLen < len(origRunes) && isWordRune(origRunes[i+tLen]) {
				continue
			}
			match := true
			for k := 0; k < tLen; k++ {
				if used[i+k] || lowerRunes[i+k] != term.lowerRunes[k] {
					match = false
					break
				}
			}
			if !match {
				continue
			}
			for k := 0; k < tLen; k++ {
				used[i+k] = true
			}
			spans = append(spans, mentionSpan{
				runeStart: i,
				runeEnd:   i + tLen,
				byteStart: byteOffsets[i],
				byteEnd:   byteOffsets[i+tLen],
			})
			i += tLen - 1
		}
	}

	sort.Slice(spans, func(i, j int) bool { return spans[i].runeStart < spans[j].runeStart })
	return spans
}

// FormatShortestWikilink formats an Obsidian wikilink to targetPath that renders as matchedText.
// Uses bare basename when unique across vault files, or vault-relative path without .md when ambiguous.
func (idx *Index) FormatShortestWikilink(targetPath, matchedText string) string {
	idx.mu.RLock()
	base := strings.TrimSuffix(path.Base(targetPath), ".md")
	baseLower := strings.ToLower(base)
	count := 0
	for p := range idx.notes {
		if strings.ToLower(strings.TrimSuffix(path.Base(p), ".md")) == baseLower {
			count++
		}
	}
	idx.mu.RUnlock()

	linkTarget := strings.TrimSuffix(targetPath, ".md")
	if count <= 1 {
		linkTarget = base
	}
	if matchedText == "" || matchedText == linkTarget {
		return "[[" + linkTarget + "]]"
	}
	return "[[" + linkTarget + "|" + matchedText + "]]"
}

// ReplaceMentionInMarkdown converts a single unlinked mention of matched on 1-based lineNum
// into wikilink, skipping frontmatter, code blocks/spans, comments, existing links, and tags.
func ReplaceMentionInMarkdown(content string, lineNum int, matched, wikilink string, preferredStart int) (string, bool) {
	if lineNum < 1 || strings.TrimSpace(matched) == "" || wikilink == "" {
		return content, false
	}
	hasCRLF := strings.Contains(content, "\r\n")
	norm := strings.ReplaceAll(content, "\r\n", "\n")
	lines := strings.Split(norm, "\n")
	if lineNum > len(lines) {
		return content, false
	}

	// Walk up to lineNum to verify the target line is outside frontmatter, code fences, and comments.
	startIdx := 0
	if len(lines) >= 2 && strings.TrimRight(strings.TrimPrefix(lines[0], "\uFEFF"), " \t") == "---" {
		for i := 1; i < len(lines); i++ {
			t := strings.TrimRight(lines[i], " \t")
			if t == "---" || t == "..." {
				startIdx = i + 1
				break
			}
		}
	}
	targetIdx := lineNum - 1
	if targetIdx < startIdx {
		return content, false
	}

	inFence := false
	var fenceChar byte
	fenceLen := 0
	inComment := false
	for i := startIdx; i < targetIdx; i++ {
		if !inComment {
			if fChar, fLen, ok := parseFence(lines[i]); ok {
				if !inFence {
					inFence = true
					fenceChar = fChar
					fenceLen = fLen
				} else if fChar == fenceChar && fLen >= fenceLen && strings.TrimSpace(lines[i][leadingSpaces(lines[i])+fLen:]) == "" {
					inFence = false
				}
				continue
			}
		}
		if inFence {
			continue
		}
		_, inComment = maskLineForMentions(lines[i], inComment)
	}
	if inFence {
		return content, false
	}

	targetLine := lines[targetIdx]
	masked, _ := maskLineForMentions(targetLine, inComment)
	terms := collectMentionTerms(matched, nil)
	if len(terms) == 0 {
		return content, false
	}
	spans := findUnlinkedTermSpans(masked, targetLine, terms)
	if len(spans) == 0 {
		return content, false
	}

	chosen := spans[0]
	if preferredStart >= 0 {
		bestDist := absInt(chosen.runeStart - preferredStart)
		for _, sp := range spans[1:] {
			if d := absInt(sp.runeStart - preferredStart); d < bestDist {
				bestDist = d
				chosen = sp
			}
		}
	}

	lines[targetIdx] = targetLine[:chosen.byteStart] + wikilink + targetLine[chosen.byteEnd:]
	out := strings.Join(lines, "\n")
	if hasCRLF {
		out = strings.ReplaceAll(out, "\n", "\r\n")
	}
	return out, true
}

func absInt(x int) int {
	if x < 0 {
		return -x
	}
	return x
}
