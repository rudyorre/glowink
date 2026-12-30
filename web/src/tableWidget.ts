import { StateEffect } from "@codemirror/state";
import { EditorView, WidgetType } from "@codemirror/view";

export type TableAlignment = "left" | "center" | "right" | null;

export interface ParsedTable {
  headers: string[];
  alignments: TableAlignment[];
  rows: string[][];
}

export interface TableRange {
  from: number;
  to: number;
  startLine: number; // 1-indexed
  endLine: number; // 1-indexed
  raw: string;
  table: ParsedTable;
}

/** Dispatched when the user clicks "</>" on a rendered table to edit its raw Markdown pipes. */
export const editRawTableEffect = StateEffect.define<{ from: number; to: number } | null>();

/**
 * Splits a single GFM table row into trimmed cell strings while respecting
 * escaped pipes (`\|`) and inline code spans (`` `a|b` ``).
 */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  let codeTicks = 0;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    if (ch === "\\" && !inCode && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }

    if (ch === "`") {
      let run = 0;
      while (i + run < trimmed.length && trimmed[i + run] === "`") run++;
      const ticks = trimmed.slice(i, i + run);
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      current += ticks;
      i += run - 1;
      continue;
    }

    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }

    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseDelimiterCell(cell: string): TableAlignment | false {
  const s = cell.trim();
  if (!/^:?-{1,}:?$/.test(s)) return false;
  const left = s.startsWith(":");
  const right = s.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  if (left) return "left";
  return null;
}

function isDelimiterRow(line: string): TableAlignment[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlignment[] = [];
  for (const c of cells) {
    const parsed = parseDelimiterCell(c);
    if (parsed === false) return null;
    alignments.push(parsed);
  }
  return alignments;
}

function looksLikeTableRow(line: string): boolean {
  const t = line.trim();
  if (!t || !t.includes("|")) return false;
  if (/^(?:`{3,}|~{3,})/.test(t)) return false;
  return true;
}

/**
 * Parses a raw GFM Markdown table string into structured headers, alignments, and rows.
 */
export function parseMarkdownTable(raw: string): ParsedTable | null {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return null;
  if (!looksLikeTableRow(lines[0])) return null;

  const alignments = isDelimiterRow(lines[1]);
  if (!alignments) return null;

  const rawHeaders = splitTableRow(lines[0]);
  const colCount = Math.max(rawHeaders.length, alignments.length);
  if (colCount === 0) return null;

  const pad = (arr: string[], len: number): string[] => {
    const out = arr.slice(0, len);
    while (out.length < len) out.push("");
    return out;
  };

  const normAlignments: TableAlignment[] = alignments.slice(0, colCount);
  while (normAlignments.length < colCount) normAlignments.push(null);

  const headers = pad(rawHeaders, colCount);
  const rows: string[][] = [];
  for (let i = 2; i < lines.length; i++) {
    if (!looksLikeTableRow(lines[i])) return null;
    rows.push(pad(splitTableRow(lines[i]), colCount));
  }

  return { headers, alignments: normAlignments, rows };
}

function escapeCellForMarkdown(cell: string): string {
  const singleLine = cell.replace(/\r?\n/g, " ").trim();
  let out = "";
  let inCode = false;
  let codeTicks = 0;
  for (let i = 0; i < singleLine.length; i++) {
    const ch = singleLine[i];
    if (ch === "`") {
      let run = 0;
      while (i + run < singleLine.length && singleLine[i + run] === "`") run++;
      const ticks = singleLine.slice(i, i + run);
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      out += ticks;
      i += run - 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      out += "\\|";
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Serializes a ParsedTable back into neatly padded GFM Markdown pipe syntax.
 */
export function serializeMarkdownTable(table: ParsedTable): string {
  const colCount = Math.max(1, table.headers.length);
  const escHeaders = Array.from({ length: colCount }, (_, c) =>
    escapeCellForMarkdown(table.headers[c] ?? ""),
  );
  const escRows = table.rows.map((row) =>
    Array.from({ length: colCount }, (_, c) => escapeCellForMarkdown(row[c] ?? "")),
  );

  const widths = Array.from({ length: colCount }, (_, c) => {
    let w = Math.max(3, escHeaders[c].length);
    for (const row of escRows) {
      if (row[c].length > w) w = row[c].length;
    }
    return w;
  });

  const formatRow = (cells: string[]) =>
    `| ${cells.map((cell, c) => cell.padEnd(widths[c], " ")).join(" | ")} |`;

  const delimRow = `| ${widths
    .map((w, c) => {
      const align = table.alignments[c] ?? null;
      if (align === "center") return `:${"-".repeat(Math.max(1, w - 2))}:`;
      if (align === "right") return `${"-".repeat(Math.max(2, w - 1))}:`;
      if (align === "left") return `:${"-".repeat(Math.max(2, w - 1))}`;
      return "-".repeat(w);
    })
    .join(" | ")} |`;

  return [formatRow(escHeaders), delimRow, ...escRows.map(formatRow)].join("\n");
}

/**
 * Finds all valid GFM Markdown tables in `docText` (skipping frontmatter and fenced code blocks).
 */
export function findMarkdownTables(docText: string): TableRange[] {
  const lines = docText.split("\n");
  const lineStarts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineStarts.push(offset);
    offset += line.length + 1;
  }

  const results: TableRange[] = [];
  let i = 0;

  // Skip leading YAML frontmatter
  if (lines.length >= 2 && /^---[ \t]*$/.test(lines[0])) {
    for (let j = 1; j < lines.length; j++) {
      if (/^---[ \t]*$/.test(lines[j])) {
        i = j + 1;
        break;
      }
    }
  }

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      i++;
      continue;
    }
    if (inFence) {
      i++;
      continue;
    }

    if (
      i + 1 < lines.length &&
      looksLikeTableRow(lines[i]) &&
      isDelimiterRow(lines[i + 1]) !== null
    ) {
      let endIdx = i + 1;
      while (endIdx + 1 < lines.length && looksLikeTableRow(lines[endIdx + 1])) {
        endIdx++;
      }
      const from = lineStarts[i];
      const to = lineStarts[endIdx] + lines[endIdx].length;
      const raw = docText.slice(from, to);
      const parsed = parseMarkdownTable(raw);
      if (parsed) {
        results.push({
          from,
          to,
          startLine: i + 1,
          endLine: endIdx + 1,
          raw,
          table: parsed,
        });
      }
      i = endIdx + 1;
      continue;
    }

    i++;
  }

  return results;
}

function nextAlignment(cur: TableAlignment): TableAlignment {
  if (cur === null || cur === "left") return "center";
  if (cur === "center") return "right";
  return "left";
}

function alignmentLabel(align: TableAlignment): string {
  if (align === "center") return "Align center (click to cycle)";
  if (align === "right") return "Align right (click to cycle)";
  return "Align left (click to cycle)";
}

/**
 * Interactive editable HTML Table Widget rendered inside CodeMirror 6 Live Preview.
 * Commits clean GFM Markdown back into the document while preserving undo/redo and autosave.
 */
export class TableWidget extends WidgetType {
  constructor(
    readonly table: ParsedTable,
    readonly from: number,
    readonly to: number,
    readonly raw: string,
    readonly onSaveShortcut?: () => void,
  ) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.raw === this.raw && other.from === this.from && other.to === this.to;
  }

  ignoreEvent(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-table-widget";
    wrap.dataset.tableFrom = String(this.from);

    // Local mutable copy synced back to CM6 on cell commit or structural edits
    const draft: ParsedTable = {
      headers: [...this.table.headers],
      alignments: [...this.table.alignments],
      rows: this.table.rows.map((r) => [...r]),
    };

    let currentFrom = this.from;
    let currentTo = this.to;
    let lastSerialized = this.raw;

    const commit = (focusTarget?: { row: number; col: number }) => {
      const nextRaw = serializeMarkdownTable(draft);
      if (nextRaw === lastSerialized) return;
      // Guard against stale document range
      const docSlice = view.state.doc.sliceString(currentFrom, Math.min(currentTo, view.state.doc.length));
      if (docSlice !== lastSerialized) return;

      view.dispatch({
        changes: { from: currentFrom, to: currentTo, insert: nextRaw },
      });
      currentTo = currentFrom + nextRaw.length;
      lastSerialized = nextRaw;

      if (focusTarget) {
        const focusCell = () => {
          const tableEl = view.dom.querySelector<HTMLElement>(
            `.cm-table-widget[data-table-from="${currentFrom}"]`,
          );
          const cell = tableEl?.querySelector<HTMLElement>(
            `.cm-table-cell[data-row="${focusTarget.row}"][data-col="${focusTarget.col}"]`,
          );
          cell?.focus();
        };
        focusCell();
        requestAnimationFrame(focusCell);
      }
    };

    // Subtle floating toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "cm-table-toolbar";

    const addRowBtn = document.createElement("button");
    addRowBtn.type = "button";
    addRowBtn.className = "cm-table-btn";
    addRowBtn.textContent = "+ Row";
    addRowBtn.title = "Append a new row";
    addRowBtn.addEventListener("mousedown", (e) => e.preventDefault());
    addRowBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      draft.rows.push(Array.from({ length: draft.headers.length }, () => ""));
      commit({ row: draft.rows.length - 1, col: 0 });
    });

    const addColBtn = document.createElement("button");
    addColBtn.type = "button";
    addColBtn.className = "cm-table-btn";
    addColBtn.textContent = "+ Col";
    addColBtn.title = "Append a new column";
    addColBtn.addEventListener("mousedown", (e) => e.preventDefault());
    addColBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const newColIdx = draft.headers.length;
      draft.headers.push(`Column ${newColIdx + 1}`);
      draft.alignments.push(null);
      for (const row of draft.rows) row.push("");
      commit({ row: -1, col: newColIdx });
    });

    const rawBtn = document.createElement("button");
    rawBtn.type = "button";
    rawBtn.className = "cm-table-btn cm-table-btn-raw";
    rawBtn.textContent = "</>";
    rawBtn.title = "Edit raw Markdown table";
    rawBtn.addEventListener("mousedown", (e) => e.preventDefault());
    rawBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      commit();
      view.dispatch({
        effects: editRawTableEffect.of({ from: currentFrom, to: currentTo }),
        selection: { anchor: currentFrom },
      });
      view.focus();
    });

    toolbar.append(addRowBtn, addColBtn, rawBtn);

    // Table DOM
    const scroll = document.createElement("div");
    scroll.className = "cm-table-scroll";

    const tableEl = document.createElement("table");
    tableEl.className = "cm-table-grid";

    const moveFocus = (rowIdx: number, colIdx: number) => {
      const target = tableEl.querySelector<HTMLElement>(
        `.cm-table-cell[data-row="${rowIdx}"][data-col="${colIdx}"]`,
      );
      if (target) {
        target.focus();
      }
    };

    const makeCell = (
      text: string,
      rowIdx: number, // -1 for header
      colIdx: number,
    ): HTMLDivElement => {
      const cell = document.createElement("div");
      cell.className = "cm-table-cell";
      cell.contentEditable = "true";
      cell.spellcheck = true;
      cell.dataset.row = String(rowIdx);
      cell.dataset.col = String(colIdx);
      cell.textContent = text;

      const updateDraftFromCell = () => {
        const val = cell.textContent ?? "";
        if (rowIdx === -1) {
          draft.headers[colIdx] = val;
        } else if (draft.rows[rowIdx]) {
          draft.rows[rowIdx][colIdx] = val;
        }
      };

      cell.addEventListener("input", updateDraftFromCell);

      cell.addEventListener("blur", (e) => {
        updateDraftFromCell();
        const nextEl = e.relatedTarget as HTMLElement | null;
        if (nextEl && wrap.contains(nextEl) && nextEl.classList.contains("cm-table-cell")) {
          const nextRow = Number(nextEl.dataset.row);
          const nextCol = Number(nextEl.dataset.col);
          if (!Number.isNaN(nextRow) && !Number.isNaN(nextCol)) {
            commit({ row: nextRow, col: nextCol });
            return;
          }
        }
        commit();
      });

      cell.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          updateDraftFromCell();
          commit();
          this.onSaveShortcut?.();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          updateDraftFromCell();
          commit();
          cell.blur();
          view.focus();
          return;
        }
        if (e.key === "Tab") {
          e.preventDefault();
          updateDraftFromCell();
          const cols = draft.headers.length;
          const totalRows = draft.rows.length;
          if (!e.shiftKey) {
            if (colIdx + 1 < cols) {
              moveFocus(rowIdx, colIdx + 1);
            } else if (rowIdx + 1 < totalRows) {
              moveFocus(rowIdx + 1, 0);
            } else {
              // Tab past final cell appends a new row automatically
              draft.rows.push(Array.from({ length: cols }, () => ""));
              commit({ row: draft.rows.length - 1, col: 0 });
            }
          } else {
            if (colIdx > 0) {
              moveFocus(rowIdx, colIdx - 1);
            } else if (rowIdx > -1) {
              moveFocus(rowIdx - 1, cols - 1);
            }
          }
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          updateDraftFromCell();
          if (rowIdx + 1 < draft.rows.length) {
            moveFocus(rowIdx + 1, colIdx);
          } else {
            draft.rows.push(Array.from({ length: draft.headers.length }, () => ""));
            commit({ row: draft.rows.length - 1, col: colIdx });
          }
        }
      });

      return cell;
    };

    // Header row
    const thead = document.createElement("thead");
    const headTr = document.createElement("tr");
    draft.headers.forEach((h, colIdx) => {
      const th = document.createElement("th");
      const align = draft.alignments[colIdx];
      if (align) th.style.textAlign = align;

      const inner = document.createElement("div");
      inner.className = "cm-table-th-inner";

      const cell = makeCell(h, -1, colIdx);

      const colActions = document.createElement("span");
      colActions.className = "cm-table-col-actions";

      const alignBtn = document.createElement("button");
      alignBtn.type = "button";
      alignBtn.className = "cm-table-mini-btn";
      alignBtn.title = alignmentLabel(align);
      alignBtn.textContent = align === "center" ? "≡" : align === "right" ? "⇥" : "⇤";
      alignBtn.addEventListener("mousedown", (e) => e.preventDefault());
      alignBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        draft.alignments[colIdx] = nextAlignment(draft.alignments[colIdx]);
        commit();
      });
      colActions.appendChild(alignBtn);

      if (draft.headers.length > 1) {
        const delColBtn = document.createElement("button");
        delColBtn.type = "button";
        delColBtn.className = "cm-table-mini-btn is-danger";
        delColBtn.title = "Delete column";
        delColBtn.textContent = "×";
        delColBtn.addEventListener("mousedown", (e) => e.preventDefault());
        delColBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          draft.headers.splice(colIdx, 1);
          draft.alignments.splice(colIdx, 1);
          for (const row of draft.rows) row.splice(colIdx, 1);
          commit();
        });
        colActions.appendChild(delColBtn);
      }

      inner.append(cell, colActions);
      th.appendChild(inner);
      headTr.appendChild(th);
    });

    // Empty action column header for row delete buttons
    const rowActionTh = document.createElement("th");
    rowActionTh.className = "cm-table-row-action-col";
    headTr.appendChild(rowActionTh);
    thead.appendChild(headTr);

    // Body rows
    const tbody = document.createElement("tbody");
    draft.rows.forEach((row, rowIdx) => {
      const tr = document.createElement("tr");
      row.forEach((val, colIdx) => {
        const td = document.createElement("td");
        const align = draft.alignments[colIdx];
        if (align) td.style.textAlign = align;
        td.appendChild(makeCell(val, rowIdx, colIdx));
        tr.appendChild(td);
      });

      const actionTd = document.createElement("td");
      actionTd.className = "cm-table-row-action-col";
      const delRowBtn = document.createElement("button");
      delRowBtn.type = "button";
      delRowBtn.className = "cm-table-mini-btn is-danger";
      delRowBtn.title = "Delete row";
      delRowBtn.textContent = "×";
      delRowBtn.addEventListener("mousedown", (e) => e.preventDefault());
      delRowBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        draft.rows.splice(rowIdx, 1);
        commit();
      });
      actionTd.appendChild(delRowBtn);
      tr.appendChild(actionTd);
      tbody.appendChild(tr);
    });

    tableEl.append(thead, tbody);
    scroll.appendChild(tableEl);
    wrap.append(toolbar, scroll);
    return wrap;
  }
}
