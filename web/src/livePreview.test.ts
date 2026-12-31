import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./editor";
import {
  createLivePreviewExtensions,
  createSourceWikilinkExtension,
  findFrontmatterRange,
  initialCursorAfterFrontmatter,
  refreshLinksEffect,
} from "./livePreview";
import type { FileEntry } from "./types";

function makeFile(path: string): FileEntry {
  const name = path.split("/").pop() ?? path;
  const basename = name.replace(/\.md$/i, "");
  return { path, name, basename, aliases: [], mtime: "" };
}

function createLiveView(doc: string, options?: {
  files?: FileEntry[] | (() => FileEntry[]);
  currentNotePath?: string;
  onWikilinkClick?: ReturnType<typeof vi.fn>;
  onExternalUrlClick?: ReturnType<typeof vi.fn>;
  onTagClick?: ReturnType<typeof vi.fn>;
}): { view: EditorView; host: HTMLElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const filesOpt = options?.files;
  const getFiles: () => FileEntry[] =
    typeof filesOpt === "function"
      ? filesOpt
      : () => filesOpt ?? [];
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.length }, // place cursor at very end so earlier lines are non-active
    extensions: [
      createLivePreviewExtensions({
        getFiles,
        getCurrentNotePath: () => options?.currentNotePath ?? "",
        onWikilinkClick: options?.onWikilinkClick ?? vi.fn(),
        onExternalUrlClick: options?.onExternalUrlClick ?? vi.fn(),
        onTagClick: options?.onTagClick,
      }),
    ],
  });
  const view = new EditorView({ state, parent: host });
  return { view, host };
}

describe("CodeMirror Live Preview & Interactive TableWidget", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders headings, bold, inline code, links, and interactive checkboxes while revealing raw syntax on the active line", () => {
    const doc = [
      "# Main Heading",
      "Some **bold** and `code` with [[Target|Custom Alias]] and #notes",
      "- [ ] Buy milk",
      "Cursor sits on this bottom line",
    ].join("\n");

    const onWikilinkClick = vi.fn();
    const { view, host } = createLiveView(doc, { onWikilinkClick });

    // Heading line has h1 class and hides `# `
    const h1Line = host.querySelector(".cm-lp-h1");
    expect(h1Line).not.toBeNull();
    expect(h1Line?.textContent).toBe("Main Heading");

    // Inline formatting & aliased wikilink rendered cleanly
    expect(host.querySelector(".cm-lp-strong")?.textContent).toBe("bold");
    expect(host.querySelector(".cm-lp-code")?.textContent).toBe("code");
    const linkEl = host.querySelector<HTMLElement>(".cm-lp-link")!;
    expect(linkEl.textContent).toBe("Custom Alias");
    expect(host.querySelector(".cm-lp-tag")?.textContent).toBe("#notes");

    // Clicking rendered wikilink navigates directly
    linkEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(onWikilinkClick).toHaveBeenCalledWith(
      expect.objectContaining({ target: "Target", alias: "Custom Alias" }),
    );

    // Clicking Live Preview checkbox toggles `[ ]` -> `[x]` in the CM6 document
    const checkbox = host.querySelector<HTMLInputElement>(".cm-lp-checkbox")!;
    expect(checkbox.checked).toBe(false);
    checkbox.click();
    expect(view.state.doc.toString()).toContain("- [x] Buy milk");

    // Moving cursor onto line 1 reveals raw `# Main Heading`
    view.dispatch({ selection: { anchor: 0 } });
    expect(host.querySelector(".cm-lp-h1")?.textContent).toBe("# Main Heading");

    view.destroy();
  });

  it("replaces GFM tables with an interactive TableWidget that commits cell edits and new rows back to Markdown", () => {
    const doc = [
      "# Tasks",
      "",
      "| Item | Status |",
      "| --- | --- |",
      "| Ship themes | Done |",
      "",
      "Footer line",
    ].join("\n");

    const { view, host } = createLiveView(doc);

    const tableWidget = host.querySelector(".cm-table-widget");
    expect(tableWidget).not.toBeNull();

    // Edit cell (row 0, col 1) and blur to commit
    const cell = host.querySelector<HTMLElement>('.cm-table-cell[data-row="0"][data-col="1"]')!;
    expect(cell.textContent).toBe("Done");
    cell.textContent = "Merged";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
    cell.dispatchEvent(new Event("blur", { bubbles: true }));

    expect(view.state.doc.toString()).toContain("| Ship themes | Merged |");

    // Click "+ Row" adds a row directly into the Markdown document
    const addRowBtn = Array.from(host.querySelectorAll<HTMLButtonElement>(".cm-table-btn")).find(
      (b) => b.textContent === "+ Row",
    )!;
    addRowBtn.click();
    const lines = view.state.doc.toString().split("\n");
    expect(lines.filter((l) => l.startsWith("|")).length).toBe(4); // header + delim + 2 body rows

    // Click "</>" toggles back to raw Markdown source lines
    const rawBtn = host.querySelector<HTMLButtonElement>(".cm-table-btn-raw")!;
    rawBtn.click();
    expect(host.querySelector(".cm-table-widget")).toBeNull();
    expect(host.querySelector(".cm-lp-raw-table-line")).not.toBeNull();

    view.destroy();
  });

  it("renders YAML frontmatter fields and values in a collapsible Properties card with interactive chips and links", () => {
    const doc = [
      "---",
      "status: active",
      "tags: [work, project/glowink]",
      "aliases:",
      '  - "Glowink App"',
      "  - Notes",
      "published: true",
      'parent: "[[Projects/Index|Index]]"',
      "url: https://github.com/rudyorre/glowink",
      "empty_field:",
      "---",
      "",
      "# Note body",
    ].join("\n");

    const onTagClick = vi.fn();
    const onWikilinkClick = vi.fn();
    const onExternalUrlClick = vi.fn();
    const { view, host } = createLiveView(doc, {
      onTagClick,
      onWikilinkClick,
      onExternalUrlClick,
    });

    const card = host.querySelector(".cm-lp-frontmatter");
    expect(card).not.toBeNull();
    expect(host.querySelector(".cm-lp-fm-count")?.textContent).toBe("7 fields");

    const rows = Array.from(host.querySelectorAll<HTMLElement>(".cm-lp-fm-row"));
    expect(rows.map((r) => r.dataset.fmKey)).toEqual([
      "status",
      "tags",
      "aliases",
      "published",
      "parent",
      "url",
      "empty_field",
    ]);

    // Scalar value
    expect(
      host.querySelector('.cm-lp-fm-row[data-fm-key="status"] .cm-lp-fm-val')?.textContent,
    ).toBe("active");

    // Clickable #tag chips
    const tagChips = Array.from(
      host.querySelectorAll<HTMLButtonElement>(".cm-lp-fm-chip.is-tag"),
    );
    expect(tagChips.map((c) => c.textContent)).toEqual(["#work", "#project/glowink"]);
    tagChips[1].click();
    expect(onTagClick).toHaveBeenCalledWith("project/glowink");
    // Clicking a tag chip keeps the Properties card rendered (does not jump into raw YAML)
    expect(host.querySelector(".cm-lp-frontmatter")).not.toBeNull();

    // Block list chips
    const aliasChips = Array.from(
      host.querySelectorAll<HTMLElement>(
        '.cm-lp-fm-row[data-fm-key="aliases"] .cm-lp-fm-chip',
      ),
    );
    expect(aliasChips.map((c) => c.textContent)).toEqual(["Glowink App", "Notes"]);

    // Boolean badge & empty placeholder
    expect(
      host.querySelector('.cm-lp-fm-row[data-fm-key="published"] .cm-lp-fm-bool.is-true')
        ?.textContent,
    ).toBe("true");
    expect(
      host.querySelector('.cm-lp-fm-row[data-fm-key="empty_field"] .cm-lp-fm-empty')
        ?.textContent,
    ).toBe("—");

    // Wikilink & URL inside property values
    const wikiBtn = host.querySelector<HTMLButtonElement>(
      '.cm-lp-fm-row[data-fm-key="parent"] .cm-lp-fm-link',
    )!;
    expect(wikiBtn.textContent).toBe("Index");
    wikiBtn.click();
    expect(onWikilinkClick).toHaveBeenCalledWith(
      expect.objectContaining({ target: "Projects/Index", alias: "Index" }),
    );

    const urlLink = host.querySelector<HTMLAnchorElement>(
      '.cm-lp-fm-row[data-fm-key="url"] a.cm-lp-fm-link',
    )!;
    urlLink.click();
    expect(onExternalUrlClick).toHaveBeenCalledWith("https://github.com/rudyorre/glowink");

    // Collapse & expand toggle
    const toggleBtn = host.querySelector<HTMLButtonElement>(".cm-lp-fm-toggle")!;
    toggleBtn.click();
    expect(host.querySelector(".cm-lp-frontmatter.is-collapsed")).not.toBeNull();
    expect(host.querySelector(".cm-lp-fm-body")).toBeNull();
    host.querySelector<HTMLButtonElement>(".cm-lp-fm-toggle")!.click();
    expect(host.querySelector(".cm-lp-fm-body")).not.toBeNull();

    // Clicking </> reveals raw YAML with cursor inside frontmatter
    const editYamlBtn = host.querySelector<HTMLButtonElement>(".cm-lp-fm-edit-btn")!;
    editYamlBtn.click();
    expect(host.querySelector(".cm-lp-frontmatter")).toBeNull();
    const curLine = view.state.doc.lineAt(view.state.selection.main.head);
    expect(curLine.text).toBe("status: active");

    // Moving cursor back into body restores the Properties card
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    expect(host.querySelector(".cm-lp-frontmatter")).not.toBeNull();

    view.destroy();
  });

  it("supports inline editing, toggling, adding, renaming, and removing frontmatter properties in Live Preview", () => {
    const doc = [
      "---",
      "# keep comment",
      "kanban-plugin: board",
      "status: active",
      "tags: [work, project/glowink]",
      "aliases:",
      '  - "Glowink App"',
      "  - Notes",
      "published: true",
      "date: 2026-12-31",
      "summary: |",
      "  Multi-line text",
      "---",
      "",
      "# Note body",
    ].join("\n");

    const { view, host } = createLiveView(doc);

    // 1. Edit scalar value inline
    host
      .querySelector<HTMLButtonElement>('.cm-lp-fm-row[data-fm-key="status"] .cm-lp-fm-val-btn')!
      .click();
    const statusInput = host.querySelector<HTMLInputElement>(
      '.cm-lp-fm-row[data-fm-key="status"] .cm-lp-fm-text-input',
    )!;
    expect(statusInput).not.toBeNull();
    statusInput.value = "done";
    statusInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(view.state.doc.toString()).toContain("status: done");
    expect(host.querySelector(".cm-lp-frontmatter")).not.toBeNull();

    // 2. Toggle boolean checkbox inline
    const pubCb = host.querySelector<HTMLInputElement>(
      '.cm-lp-fm-row[data-fm-key="published"] .cm-lp-fm-checkbox',
    )!;
    expect(pubCb.checked).toBe(true);
    pubCb.checked = false;
    pubCb.dispatchEvent(new Event("change", { bubbles: true }));
    expect(view.state.doc.toString()).toContain("published: false");

    // 3. Add and remove tag chips (preserving flow-list format)
    const tagInput = host.querySelector<HTMLInputElement>(
      '.cm-lp-fm-row[data-fm-key="tags"] .cm-lp-fm-chip-input',
    )!;
    tagInput.value = "#urgent";
    tagInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(view.state.doc.toString()).toContain("tags: [work, project/glowink, urgent]");

    host
      .querySelector<HTMLButtonElement>(
        '.cm-lp-fm-row[data-fm-key="tags"] .cm-lp-fm-chip-remove[aria-label="Remove #work"]',
      )!
      .click();
    expect(view.state.doc.toString()).toContain("tags: [project/glowink, urgent]");

    // 4. Edit ISO date inline
    const dateInput = host.querySelector<HTMLInputElement>(
      '.cm-lp-fm-row[data-fm-key="date"] .cm-lp-fm-date-input',
    )!;
    expect(dateInput.value).toBe("2026-12-31");
    dateInput.value = "2027-01-15";
    dateInput.dispatchEvent(new Event("change", { bubbles: true }));
    expect(view.state.doc.toString()).toContain("date: 2027-01-15");

    // 5. Rename a property key inline
    host
      .querySelector<HTMLButtonElement>('.cm-lp-fm-row[data-fm-key="status"] .cm-lp-fm-key-btn')!
      .click();
    const keyInput = host.querySelector<HTMLInputElement>(
      '.cm-lp-fm-row[data-fm-key="status"] .cm-lp-fm-key-input',
    )!;
    keyInput.value = "state";
    keyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(view.state.doc.toString()).toContain("state: done");
    expect(view.state.doc.toString()).not.toContain("status: done");

    // 6. Add a new boolean property (auto-inferred for "private")
    host.querySelector<HTMLButtonElement>(".cm-lp-fm-add-btn")!.click();
    const addKey = host.querySelector<HTMLInputElement>(".cm-lp-fm-add-key")!;
    addKey.value = "private";
    addKey.dispatchEvent(new Event("input", { bubbles: true }));
    const typeSelect = host.querySelector<HTMLSelectElement>(".cm-lp-fm-type-select")!;
    expect(typeSelect.value).toBe("boolean");
    host.querySelector<HTMLButtonElement>(".cm-lp-fm-add-confirm")!.click();
    expect(view.state.doc.toString()).toContain("private: true\n---");

    // 7. Remove a block-list property cleanly
    host
      .querySelector<HTMLButtonElement>(
        '.cm-lp-fm-row[data-fm-key="aliases"] .cm-lp-fm-remove-btn',
      )!
      .click();
    expect(view.state.doc.toString()).not.toContain("aliases:");
    expect(view.state.doc.toString()).not.toContain("Glowink App");

    // Comments, plugin key, and multi-line block scalar remained intact
    const finalDoc = view.state.doc.toString();
    expect(finalDoc).toContain("# keep comment\nkanban-plugin: board");
    expect(finalDoc).toContain("summary: |\n  Multi-line text");

    // 8. Clicking complex multi-line block scalar jumps cleanly to raw YAML
    host
      .querySelector<HTMLButtonElement>('.cm-lp-fm-row[data-fm-key="summary"] .cm-lp-fm-complex')!
      .click();
    expect(host.querySelector(".cm-lp-frontmatter")).toBeNull();
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe("summary: |");

    view.destroy();
  });

  it("parses frontmatter edge cases and computes initial cursor offset after frontmatter", () => {
    const doc = [
      "---",
      'title: "Quoted: true"',
      'note: "a" and "b"',
      "summary: |",
      "  First line",
      "  Second line",
      "tags: alpha, beta",
      "draft: false",
      "...",
      "",
      "Body",
    ].join("\n");

    const state = EditorState.create({ doc });
    const fm = findFrontmatterRange(state);
    expect(fm).not.toBeNull();
    expect(fm?.fields.map((f) => [f.key, f.value])).toEqual([
      ["title", { kind: "scalar", value: "Quoted: true" }],
      ["note", { kind: "scalar", value: '"a" and "b"' }],
      ["summary", { kind: "scalar", value: "First line Second line" }],
      ["tags", { kind: "scalar", value: "alpha, beta" }],
      ["draft", { kind: "boolean", value: false }],
    ]);

    const afterPos = initialCursorAfterFrontmatter(doc);
    expect(afterPos).toBe(state.doc.line(10).from);

    // CRLF produces the exact same CM6 LF-normalized offset
    expect(initialCursorAfterFrontmatter(doc.replace(/\n/g, "\r\n"))).toBe(afterPos);

    // Notes without frontmatter or without a body line stay at offset 0
    expect(initialCursorAfterFrontmatter("# Heading\nBody")).toBe(0);
    expect(initialCursorAfterFrontmatter("---\na: 1\n---")).toBe(0);
  });

  it("shows the rendered Properties card immediately on NoteEditor.setContent in live mode and resets collapse state between notes", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const editor = new NoteEditor({
      parent: host,
      vimMode: false,
      showLineNumber: false,
      livePreview: true,
      getFiles: () => [],
      onChange: vi.fn(),
      onSaveShortcut: vi.fn(),
      onWikilinkClick: vi.fn(),
      onImagePaste: vi.fn(),
    });

    const noteA = "---\nstatus: draft\ntags: [one]\n---\n\n# Note A";
    editor.setContent(noteA);
    expect(host.querySelector(".cm-lp-frontmatter")).not.toBeNull();
    expect(host.querySelector(".cm-lp-fm-body")).not.toBeNull();

    // Collapse on Note A, then load Note B — Note B should open expanded again
    host.querySelector<HTMLButtonElement>(".cm-lp-fm-toggle")!.click();
    expect(host.querySelector(".cm-lp-fm-body")).toBeNull();

    const noteB = "---\nowner: rudy\n---\n\n# Note B";
    editor.setContent(noteB);
    expect(host.querySelector(".cm-lp-frontmatter")).not.toBeNull();
    expect(host.querySelector(".cm-lp-fm-body")).not.toBeNull();
    expect(
      host.querySelector('.cm-lp-fm-row[data-fm-key="owner"] .cm-lp-fm-val')?.textContent,
    ).toBe("rudy");

    editor.destroy();
  });

  it("distinguishes existing vs non-existent wikilinks in Live Preview, Properties card, active lines, and updates live on vault changes", () => {
    let vaultFiles: FileEntry[] = [makeFile("Existing Note.md"), makeFile("Projects/Index.md")];
    const doc = [
      "---",
      'parent: "[[Projects/Index|Index]]"',
      'next: "[[Planned Note]]"',
      "---",
      "",
      "Links: [[Existing Note]], [[Missing Note]], [[Missing Note | Ghost Alias]], and [[#Overview]]",
      "Active cursor line",
    ].join("\n");

    const { view, host } = createLiveView(doc, {
      files: () => vaultFiles,
      currentNotePath: "Daily/Today.md",
    });

    // Properties card: resolved vs unresolved
    const parentLink = host.querySelector<HTMLButtonElement>(
      '.cm-lp-fm-row[data-fm-key="parent"] .cm-lp-fm-link',
    )!;
    const nextLink = host.querySelector<HTMLButtonElement>(
      '.cm-lp-fm-row[data-fm-key="next"] .cm-lp-fm-link',
    )!;
    expect(parentLink.classList.contains("is-unresolved")).toBe(false);
    expect(nextLink.classList.contains("is-unresolved")).toBe(true);
    expect(nextLink.title).toContain("not created yet");

    // Non-active Live Preview body line
    const bodyLinks = Array.from(host.querySelectorAll<HTMLElement>(".cm-lp-link"));
    expect(bodyLinks.map((el) => [el.textContent, el.classList.contains("is-unresolved")])).toEqual([
      ["Existing Note", false],
      ["Missing Note", true],
      ["Ghost Alias", true],
      ["#Overview", false],
    ]);

    // Move cursor onto the links line: raw [[...]] syntax appears while keeping resolved vs unresolved distinction
    const linksLineStart = view.state.doc.line(6).from;
    view.dispatch({ selection: { anchor: linksLineStart + 1 } });
    const rawLinks = Array.from(host.querySelectorAll<HTMLElement>(".cm-wikilink"));
    expect(rawLinks.some((el) => el.textContent === "Existing Note" && !el.classList.contains("is-unresolved"))).toBe(true);
    expect(rawLinks.some((el) => el.textContent === "Missing Note" && el.classList.contains("is-unresolved"))).toBe(true);
    expect(host.querySelectorAll(".cm-wikilink-bracket").length).toBeGreaterThan(0);

    // Move cursor back to bottom line, then simulate creating Missing Note.md and Planned Note.md
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    vaultFiles = [...vaultFiles, makeFile("Missing Note.md"), makeFile("Planned Note.md")];
    view.dispatch({ effects: refreshLinksEffect.of(undefined) });

    const refreshedBodyLinks = Array.from(host.querySelectorAll<HTMLElement>(".cm-lp-link"));
    expect(refreshedBodyLinks.every((el) => !el.classList.contains("is-unresolved"))).toBe(true);
    const refreshedNext = host.querySelector<HTMLButtonElement>(
      '.cm-lp-fm-row[data-fm-key="next"] .cm-lp-fm-link',
    )!;
    expect(refreshedNext.classList.contains("is-unresolved")).toBe(false);

    view.destroy();
  });

  it("highlights resolved vs unresolved wikilinks in Source Mode while skipping code blocks and inline code", () => {
    let vaultFiles: FileEntry[] = [makeFile("Known.md")];
    const doc = [
      "See [[Known]] and [[Unknown|Draft]] and `[[Inline Code]]`",
      "```md",
      "[[Fenced Code]]",
      "```",
    ].join("\n");

    const host = document.createElement("div");
    document.body.appendChild(host);
    const view = new EditorView({
      state: EditorState.create({
        doc,
        extensions: [
          createSourceWikilinkExtension({
            getFiles: () => vaultFiles,
          }),
        ],
      }),
      parent: host,
    });

    const marks = Array.from(host.querySelectorAll<HTMLElement>(".cm-wikilink"));
    expect(marks.map((m) => [m.textContent, m.classList.contains("is-unresolved")])).toEqual([
      ["Known", false],
      ["Unknown", true],
      ["Draft", true],
    ]);

    // Creating Unknown.md updates Source Mode decorations on refreshLinksEffect
    vaultFiles = [...vaultFiles, makeFile("Unknown.md")];
    view.dispatch({ effects: refreshLinksEffect.of(undefined) });
    const updatedMarks = Array.from(host.querySelectorAll<HTMLElement>(".cm-wikilink"));
    expect(updatedMarks.every((m) => !m.classList.contains("is-unresolved"))).toBe(true);

    view.destroy();
  });
});
