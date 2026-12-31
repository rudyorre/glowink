import { afterEach, describe, expect, it, vi } from "vitest";
import { assetUrl, noteQueryUrl } from "./api";
import {
  buildLinkTooltip,
  findLinkAtPos,
  findWikilinkAtPos,
  isSafeExternalUrl,
  NoteEditor,
  resolveInitialVimMode,
  resolveViewMode,
} from "./editor";
import type { FileEntry } from "./types";

describe("Editor & URL helpers", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("extracts [[wikilink]] and ![[embed]] under cursor for Mod+Click", () => {
    const line = "Check [[Projects/Architecture Design#Flow|Flow]] and ![[Drawing.excalidraw | center]].";

    expect(findWikilinkAtPos(line, 2)).toBeNull();

    const first = findWikilinkAtPos(line, 12);
    expect(first).toEqual({
      embed: false,
      target: "Projects/Architecture Design",
      heading: "Flow",
      alias: "Flow",
      raw: "[[Projects/Architecture Design#Flow|Flow]]",
    });

    const second = findWikilinkAtPos(line, 60);
    expect(second).toEqual({
      embed: true,
      target: "Drawing.excalidraw",
      heading: "",
      alias: "center",
      raw: "![[Drawing.excalidraw | center]]",
    });
  });

  it("finds markdown links, bare URLs, autolinks, and wikilinks at cursor", () => {
    const line =
      "See [Operational Transformation (OT)](https://drive.googleblog.com/2010/09/post.html) and https://github.com/rudyorre/vault.";

    // Plain text before link
    expect(findLinkAtPos(line, 1)).toBeNull();

    // Clicking label or URL portion of markdown link resolves to the same URL
    const mdOnLabel = findLinkAtPos(line, 10);
    expect(mdOnLabel).toMatchObject({
      kind: "url",
      url: "https://drive.googleblog.com/2010/09/post.html",
      label: "Operational Transformation (OT)",
    });
    const mdOnUrl = findLinkAtPos(line, 55);
    expect(mdOnUrl).toEqual(mdOnLabel);

    // Bare URL trims trailing sentence period
    const bareStart = line.indexOf("https://github.com");
    const bare = findLinkAtPos(line, bareStart + 8);
    expect(bare).toMatchObject({
      kind: "url",
      url: "https://github.com/rudyorre/vault",
    });
    // Trailing period is outside the matched link
    expect(findLinkAtPos(line, line.length - 1)).toBeNull();
  });

  it("handles balanced parens in URLs, link titles, angle autolinks, and mailto", () => {
    const wiki = 'Read [OT](https://en.wikipedia.org/wiki/Foo_(bar) "Wiki") or (https://example.com/a_(b)).';
    expect(findLinkAtPos(wiki, 7)).toMatchObject({
      kind: "url",
      url: "https://en.wikipedia.org/wiki/Foo_(bar)",
    });
    const parenBare = wiki.indexOf("https://example.com");
    expect(findLinkAtPos(wiki, parenBare + 5)).toMatchObject({
      kind: "url",
      url: "https://example.com/a_(b)",
    });

    const auto = "Email <mailto:me@example.com> or <https://vault.rudbase.com/?note=2026-12-30.md>";
    expect(findLinkAtPos(auto, 10)).toMatchObject({
      kind: "url",
      url: "mailto:me@example.com",
    });
    expect(findLinkAtPos(auto, 40)).toMatchObject({
      kind: "url",
      url: "https://vault.rudbase.com/?note=2026-12-30.md",
    });
  });

  it("ignores links inside inline code and rejects unsafe URI schemes", () => {
    const coded = "Run `https://example.com` or `[a](https://example.com)` or `[[Note]]`";
    expect(findLinkAtPos(coded, 10)).toBeNull();
    expect(findLinkAtPos(coded, 35)).toBeNull();
    expect(findLinkAtPos(coded, 62)).toBeNull();

    const unsafe = "Bad [xss](javascript:alert(1)) and [local](vscode-file://foo/bar)";
    expect(findLinkAtPos(unsafe, 8)).toBeNull();
    expect(findLinkAtPos(unsafe, 40)).toBeNull();

    expect(isSafeExternalUrl("https://example.com")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:8087")).toBe(true);
    expect(isSafeExternalUrl("mailto:a@b.com")).toBe(true);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,hi")).toBe(false);
    expect(isSafeExternalUrl("vscode-file://foo")).toBe(false);
  });

  it("properly URL-encodes asset paths with spaces, quotes, and special characters", () => {
    const url = assetUrl("Projects/Alert config 'SyncHook' (1).png");
    expect(url).toBe(
      "/api/asset?path=Projects%2FAlert%20config%20'SyncHook'%20(1).png",
    );
  });

  it("keeps slashes readable in ?note= URLs while safely encoding reserved characters", () => {
    const daily = "Daily/2026/12/2026-12-30-Wednesday.md";
    expect(noteQueryUrl(daily)).toBe("?note=Daily/2026/12/2026-12-30-Wednesday.md");
    expect(new URLSearchParams(noteQueryUrl(daily)).get("note")).toBe(daily);

    const tricky = "A & B/C#1?x=1+2%3.md";
    expect(noteQueryUrl(tricky)).toBe("?note=A%20%26%20B/C%231%3Fx%3D1%2B2%253.md");
    expect(new URLSearchParams(noteQueryUrl(tricky)).get("note")).toBe(tricky);
  });

  it("disables Vim mode on mobile regardless of vault config or saved preference", () => {
    expect(resolveInitialVimMode(true, null, true)).toBe(false);
    expect(resolveInitialVimMode(true, "true", true)).toBe(false);
    expect(resolveInitialVimMode(true, null, false)).toBe(true);
    expect(resolveInitialVimMode(true, "false", false)).toBe(false);
    expect(resolveInitialVimMode(false, "true", false)).toBe(true);
  });

  it("defaults to Live Preview and migrates legacy viewMode preferences", () => {
    expect(resolveViewMode(null)).toBe("live");
    expect(resolveViewMode("live")).toBe("live");
    expect(resolveViewMode("split")).toBe("live");
    expect(resolveViewMode("source")).toBe("source");
    expect(resolveViewMode("edit")).toBe("source");
    expect(resolveViewMode("reading")).toBe("reading");
    expect(resolveViewMode("preview")).toBe("reading");
    expect(resolveViewMode("bogus")).toBe("live");
  });

  it("switches between Live Preview and Source Mode wikilink styling and refreshes on NoteEditor.refreshLinks()", () => {
    let files: FileEntry[] = [
      { path: "Alpha.md", name: "Alpha.md", basename: "Alpha", aliases: [], mtime: "" },
    ];
    const host = document.createElement("div");
    document.body.appendChild(host);

    const editor = new NoteEditor({
      parent: host,
      vimMode: false,
      showLineNumber: false,
      livePreview: false,
      getFiles: () => files,
      getCurrentNotePath: () => "Home.md",
      onChange: vi.fn(),
      onSaveShortcut: vi.fn(),
      onWikilinkClick: vi.fn(),
      onImagePaste: vi.fn(),
    });

    editor.setContent("[[Alpha]] and [[Beta]]\nBottom");

    // Source mode shows .cm-wikilink with unresolved state on Beta
    const srcMarks = Array.from(host.querySelectorAll<HTMLElement>(".cm-wikilink"));
    expect(srcMarks.map((m) => [m.textContent, m.classList.contains("is-unresolved")])).toEqual([
      ["Alpha", false],
      ["Beta", true],
    ]);

    // Switching to Live Preview renders .cm-lp-link with unresolved state on Beta
    editor.setLivePreview(true);
    editor.scrollToLine(2);
    const lpMarks = Array.from(host.querySelectorAll<HTMLElement>(".cm-lp-link"));
    expect(lpMarks.map((m) => [m.textContent, m.classList.contains("is-unresolved")])).toEqual([
      ["Alpha", false],
      ["Beta", true],
    ]);

    // Creating Beta.md and calling refreshLinks() flips Beta to resolved live
    files = [...files, { path: "Beta.md", name: "Beta.md", basename: "Beta", aliases: [], mtime: "" }];
    editor.refreshLinks();
    const updated = Array.from(host.querySelectorAll<HTMLElement>(".cm-lp-link"));
    expect(updated.map((m) => [m.textContent, m.classList.contains("is-unresolved")])).toEqual([
      ["Alpha", false],
      ["Beta", false],
    ]);

    editor.destroy();
  });

  it("renders 'Open' tooltip for existing notes and 'Create' unresolved tooltip for missing notes", () => {
    const resolvedTooltip = buildLinkTooltip(
      {
        from: 0,
        to: 9,
        link: {
          kind: "wikilink",
          from: 0,
          to: 9,
          wikilink: { embed: false, target: "Alpha", heading: "", alias: "", raw: "[[Alpha]]" },
        },
      },
      () => ({ resolved: true, path: "Docs/Alpha.md" }),
      vi.fn(),
      vi.fn(),
    );
    const resolvedView = resolvedTooltip.create({} as never);
    const resolvedBtn = resolvedView.dom.querySelector<HTMLButtonElement>(".cm-link-tooltip-action")!;
    expect(resolvedBtn.textContent).toBe("Open Alpha →");
    expect(resolvedBtn.classList.contains("is-unresolved")).toBe(false);
    expect(resolvedBtn.title).toBe("Docs/Alpha.md");

    const unresolvedTooltip = buildLinkTooltip(
      {
        from: 0,
        to: 8,
        link: {
          kind: "wikilink",
          from: 0,
          to: 8,
          wikilink: { embed: false, target: "Beta", heading: "", alias: "", raw: "[[Beta]]" },
        },
      },
      () => ({ resolved: false }),
      vi.fn(),
      vi.fn(),
    );
    const unresolvedView = unresolvedTooltip.create({} as never);
    const unresolvedBtn = unresolvedView.dom.querySelector<HTMLButtonElement>(".cm-link-tooltip-action")!;
    expect(unresolvedBtn.textContent).toBe("Create Beta →");
    expect(unresolvedBtn.classList.contains("is-unresolved")).toBe(true);
    expect(unresolvedBtn.title).toContain("not created yet");
  });
});
