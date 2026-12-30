import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLivePreviewExtensions } from "./livePreview";

function createLiveView(doc: string, callbacks?: {
  onWikilinkClick?: ReturnType<typeof vi.fn>;
  onExternalUrlClick?: ReturnType<typeof vi.fn>;
}): { view: EditorView; host: HTMLElement } {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const state = EditorState.create({
    doc,
    selection: { anchor: doc.length }, // place cursor at very end so earlier lines are non-active
    extensions: [
      createLivePreviewExtensions({
        getFiles: () => [],
        onWikilinkClick: callbacks?.onWikilinkClick ?? vi.fn(),
        onExternalUrlClick: callbacks?.onExternalUrlClick ?? vi.fn(),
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
});
