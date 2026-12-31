import {
  type Extension,
  type EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { assetUrl } from "./api";
import { icons } from "./icons";
import {
  createWikilinkResolver,
  isImagePath,
  parseWikilinkInner,
  resolveParsedWikilink,
  type ParsedWikilink,
  type WikilinkResolver,
} from "./markdown";
import {
  editRawTableEffect,
  findMarkdownTables,
  TableWidget,
} from "./tableWidget";
import type { FileEntry, NoteLink } from "./types";

export interface LivePreviewOptions {
  getFiles: () => FileEntry[];
  getCurrentLinks?: () => NoteLink[];
  getCurrentNotePath?: () => string;
  getAssetPaths?: () => string[];
  onWikilinkClick: (link: ParsedWikilink) => void;
  onExternalUrlClick: (url: string) => void;
  onTagClick?: (tag: string) => void;
  onSaveShortcut?: () => void;
}

function getActiveLines(state: EditorState): Set<number> {
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from).number;
    const endLine = state.doc.lineAt(range.to).number;
    for (let ln = startLine; ln <= endLine; ln++) {
      active.add(ln);
    }
  }
  return active;
}

export type FrontmatterValue =
  | { kind: "empty" }
  | { kind: "boolean"; value: boolean }
  | { kind: "scalar"; value: string }
  | { kind: "list"; items: string[] };

export interface FrontmatterField {
  key: string;
  value: FrontmatterValue;
  lineFrom: number;
  lineTo: number;
}

export interface FrontmatterRange {
  from: number;
  to: number;
  endLine: number;
  raw: string;
  fields: FrontmatterField[];
}

export const setFrontmatterCollapsedEffect = StateEffect.define<boolean>();
/** Dispatched when the vault file index or current note links change so resolved/unresolved link decorations refresh live. */
export const refreshLinksEffect = StateEffect.define<void>();

function tryUnquoteYamlScalar(raw: string): { quoted: boolean; value: string } {
  const s = raw.trim();
  if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
    try {
      return { quoted: true, value: String(JSON.parse(s)) };
    } catch {
      return { quoted: false, value: s };
    }
  }
  if (s.length >= 2 && s[0] === "'" && s[s.length - 1] === "'") {
    const inner = s.slice(1, -1);
    if (!inner.replace(/''/g, "").includes("'")) {
      return { quoted: true, value: inner.replace(/''/g, "'") };
    }
  }
  return { quoted: false, value: s };
}

function unquoteYamlScalar(raw: string): string {
  return tryUnquoteYamlScalar(raw).value;
}

function parseYamlScalarValue(raw: string): FrontmatterValue {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };
  const { quoted, value } = tryUnquoteYamlScalar(trimmed);
  if (quoted) {
    return value ? { kind: "scalar", value } : { kind: "empty" };
  }
  const lower = trimmed.toLowerCase();
  if (lower === "true") return { kind: "boolean", value: true };
  if (lower === "false") return { kind: "boolean", value: false };
  if (lower === "null" || lower === "~") return { kind: "empty" };
  return { kind: "scalar", value: trimmed };
}

function parseYamlFlowList(inner: string): string[] {
  const trimmed = inner.trim();
  if (!trimmed) return [];
  const items: string[] = [];
  let cur = "";
  let quote: '"' | "'" | "" = "";
  let escaped = false;

  const flush = () => {
    const piece = cur.trim();
    if (piece) {
      const val = unquoteYamlScalar(piece);
      if (val) items.push(val);
    }
    cur = "";
  };

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (quote) {
      if (ch === "\\" && quote === '"') {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return items;
}

/**
 * Returns the CodeMirror document offset of the first line after YAML frontmatter,
 * or 0 if the document has no closed frontmatter or no body line following it.
 */
export function initialCursorAfterFrontmatter(content: string): number {
  const lines = content.split(/\r\n?|\n/);
  if (lines.length < 3 || !/^\uFEFF?---[ \t]*$/.test(lines[0])) return 0;
  let offset = lines[0].length + 1;
  for (let i = 1; i < lines.length; i++) {
    offset += lines[i].length + 1;
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
      return i + 1 < lines.length ? offset : 0;
    }
  }
  return 0;
}

export function findFrontmatterRange(state: EditorState): FrontmatterRange | null {
  if (state.doc.lines < 2) return null;
  const first = state.doc.line(1);
  if (!/^\uFEFF?---[ \t]*$/.test(first.text)) return null;

  let endLine = -1;
  for (let ln = 2; ln <= state.doc.lines; ln++) {
    if (/^(?:---|\.\.\.)[ \t]*$/.test(state.doc.line(ln).text)) {
      endLine = ln;
      break;
    }
  }
  if (endLine === -1) return null;

  const fields: FrontmatterField[] = [];
  let pending: {
    key: string;
    lineFrom: number;
    lineTo: number;
    mode: "unknown" | "list" | "block-scalar" | "nested";
    items: string[];
  } | null = null;

  const flushPending = () => {
    if (!pending) return;
    let value: FrontmatterValue;
    if (pending.mode === "list") {
      value =
        pending.items.length > 0
          ? { kind: "list", items: pending.items }
          : { kind: "empty" };
    } else if (pending.mode === "block-scalar") {
      const text = pending.items.join(" ").trim();
      value = text ? { kind: "scalar", value: text } : { kind: "empty" };
    } else if (pending.mode === "nested") {
      const text = pending.items.join(", ").trim();
      value = text ? { kind: "scalar", value: text } : { kind: "empty" };
    } else {
      value = { kind: "empty" };
    }
    fields.push({
      key: pending.key,
      value,
      lineFrom: pending.lineFrom,
      lineTo: pending.lineTo,
    });
    pending = null;
  };

  for (let ln = 2; ln < endLine; ln++) {
    const line = state.doc.line(ln);
    const rawLine = line.text;
    const trimmed = rawLine.trim();
    const isIndented = rawLine.startsWith(" ") || rawLine.startsWith("\t");

    if (!trimmed || (!isIndented && trimmed.startsWith("#"))) continue;

    if (pending) {
      if (pending.mode === "block-scalar" && isIndented) {
        pending.items.push(trimmed);
        continue;
      }
      if (
        (pending.mode === "unknown" || pending.mode === "list") &&
        (trimmed.startsWith("- ") || trimmed === "-")
      ) {
        pending.mode = "list";
        const itemRaw = trimmed.length > 2 ? trimmed.slice(2).trim() : "";
        const item = unquoteYamlScalar(itemRaw);
        if (item) pending.items.push(item);
        continue;
      }
      if (isIndented) {
        if (trimmed.startsWith("#")) continue;
        if (pending.mode === "unknown" || pending.mode === "nested") {
          pending.mode = "nested";
          pending.items.push(trimmed);
        }
        continue;
      }
    }

    if (isIndented) continue;
    flushPending();

    if (rawLine.startsWith("-")) continue;
    const colon = rawLine.indexOf(":");
    if (colon <= 0) continue;
    const key = unquoteYamlScalar(rawLine.slice(0, colon));
    if (!key) continue;

    const valStr = rawLine.slice(colon + 1).trim();
    if (!valStr) {
      pending = { key, lineFrom: line.from, lineTo: line.to, mode: "unknown", items: [] };
      continue;
    }
    if (/^[|>][+-]?\d*$/.test(valStr)) {
      pending = { key, lineFrom: line.from, lineTo: line.to, mode: "block-scalar", items: [] };
      continue;
    }
    if (valStr.startsWith("[") && valStr.endsWith("]")) {
      const items = parseYamlFlowList(valStr.slice(1, -1));
      fields.push({
        key,
        value: items.length > 0 ? { kind: "list", items } : { kind: "empty" },
        lineFrom: line.from,
        lineTo: line.to,
      });
      continue;
    }

    fields.push({
      key,
      value: parseYamlScalarValue(valStr),
      lineFrom: line.from,
      lineTo: line.to,
    });
  }

  flushPending();

  const closeLine = state.doc.line(endLine);
  return {
    from: 0,
    to: closeLine.to,
    endLine,
    raw: state.doc.sliceString(0, closeLine.to),
    fields,
  };
}

function computeFenceLines(state: EditorState, upToLine: number): Set<number> {
  const fenced = new Set<number>();
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  const max = Math.min(upToLine, state.doc.lines);
  for (let ln = 1; ln <= max; ln++) {
    const text = state.doc.line(ln).text;
    const m = text.match(/^[ \t]*(`{3,}|~{3,})/);
    if (m) {
      const marker = m[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        fenced.add(ln);
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        fenced.add(ln);
        inFence = false;
      } else {
        fenced.add(ln);
      }
      continue;
    }
    if (inFence) {
      fenced.add(ln);
    }
  }
  return fenced;
}

function resolveEmbedImagePath(
  target: string,
  links: NoteLink[],
  files: FileEntry[],
): string | null {
  const clean = target.trim();
  if (!clean) return null;
  const norm = clean.toLowerCase();

  for (const l of links) {
    if (l.resolvedPath && l.target.trim().toLowerCase() === norm) {
      return l.resolvedPath;
    }
  }
  for (const f of files) {
    if (f.path.toLowerCase() === norm || f.name.toLowerCase() === norm) {
      return f.path;
    }
  }
  return clean;
}

function parseEmbedWidth(alias: string): number | null {
  const m = alias.match(/^(\d{2,4})(?:x\d+)?$/);
  if (!m) return null;
  const w = Number.parseInt(m[1], 10);
  return w >= 40 && w <= 1600 ? w : null;
}

function extractTagItems(value: FrontmatterValue): string[] {
  const rawItems =
    value.kind === "list"
      ? value.items
      : value.kind === "scalar"
        ? [value.value]
        : [];
  const tags: string[] = [];
  for (const item of rawItems) {
    for (const piece of item.split(/[,\s]+/)) {
      const clean = piece.trim().replace(/^#/, "");
      if (clean) tags.push(clean);
    }
  }
  return tags;
}

function buildOptsResolver(
  opts: Pick<LivePreviewOptions, "getFiles" | "getCurrentLinks" | "getCurrentNotePath" | "getAssetPaths">,
): { currentPath: string; resolve: WikilinkResolver } {
  const currentPath = opts.getCurrentNotePath?.() ?? "";
  const resolve = createWikilinkResolver(
    currentPath,
    opts.getFiles(),
    opts.getCurrentLinks?.() ?? [],
    opts.getAssetPaths?.() ?? [],
  );
  return { currentPath, resolve };
}

function computeFrontmatterLinksSignature(
  fields: FrontmatterField[],
  resolve: WikilinkResolver,
  currentPath: string,
): string {
  const parts: string[] = [];
  const check = (raw: string) => {
    const trimmed = raw.trim();
    const m = trimmed.match(/^\[\[([^\r\n\]]+?)\]\]$/);
    if (!m) return;
    const parsed = parseWikilinkInner(m[1], false, trimmed);
    const res = resolveParsedWikilink(parsed, resolve, currentPath);
    parts.push(`${res.resolved ? "1" : "0"}:${res.path ?? ""}`);
  };
  for (const field of fields) {
    if (field.value.kind === "scalar") {
      check(field.value.value);
    } else if (field.value.kind === "list") {
      for (const item of field.value.items) check(item);
    }
  }
  return parts.join("|");
}

class FrontmatterPropertiesWidget extends WidgetType {
  constructor(
    readonly fields: FrontmatterField[],
    readonly raw: string,
    readonly editPos: number,
    readonly collapsed: boolean,
    readonly linksSignature: string,
    readonly resolve: WikilinkResolver,
    readonly currentPath: string,
    readonly opts: LivePreviewOptions,
  ) {
    super();
  }

  eq(other: FrontmatterPropertiesWidget): boolean {
    return (
      other.raw === this.raw &&
      other.editPos === this.editPos &&
      other.collapsed === this.collapsed &&
      other.linksSignature === this.linksSignature
    );
  }

  ignoreEvent(): boolean {
    return true;
  }

  private jumpToEdit(view: EditorView, pos: number): void {
    const clamped = Math.min(pos, view.state.doc.length);
    view.dispatch({ selection: { anchor: clamped } });
    view.focus();
  }

  private createTextOrLinkNode(raw: string): Node {
    const trimmed = raw.trim();
    const wikiMatch = trimmed.match(/^\[\[([^\r\n\]]+?)\]\]$/);
    if (wikiMatch) {
      const parsed = parseWikilinkInner(wikiMatch[1], false, trimmed);
      const resolution = resolveParsedWikilink(parsed, this.resolve, this.currentPath);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = resolution.resolved ? "cm-lp-fm-link" : "cm-lp-fm-link is-unresolved";
      if (!resolution.resolved) {
        btn.dataset.unresolved = "true";
      }
      const label =
        parsed.alias ||
        (parsed.heading
          ? parsed.target
            ? `${parsed.target} > ${parsed.heading}`
            : `#${parsed.heading}`
          : parsed.target);
      btn.textContent = label;
      btn.title = resolution.resolved
        ? resolution.path || `Open ${parsed.target || parsed.heading}`
        : `${parsed.target || label} — not created yet (click to create)`;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.opts.onWikilinkClick(parsed);
      });
      return btn;
    }

    if (SAFE_URL_RE.test(trimmed) && !/\s/.test(trimmed)) {
      const a = document.createElement("a");
      a.className = "cm-lp-fm-link";
      a.href = trimmed;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = trimmed;
      a.title = trimmed;
      a.addEventListener("mousedown", (e) => e.stopPropagation());
      a.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.opts.onExternalUrlClick(trimmed);
      });
      return a;
    }

    return document.createTextNode(raw);
  }

  private renderFieldValue(container: HTMLElement, field: FrontmatterField): void {
    const keyLower = field.key.toLowerCase();
    if (keyLower === "tags" || keyLower === "tag") {
      const tags = extractTagItems(field.value);
      if (tags.length === 0) {
        const empty = document.createElement("span");
        empty.className = "cm-lp-fm-empty";
        empty.textContent = "—";
        container.appendChild(empty);
        return;
      }
      const wrap = document.createElement("div");
      wrap.className = "cm-lp-fm-chips";
      for (const tag of tags) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "cm-lp-fm-chip is-tag";
        chip.textContent = `#${tag}`;
        chip.title = `Filter by #${tag}`;
        chip.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        chip.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.opts.onTagClick?.(tag);
        });
        wrap.appendChild(chip);
      }
      container.appendChild(wrap);
      return;
    }

    const val = field.value;
    if (val.kind === "empty") {
      const empty = document.createElement("span");
      empty.className = "cm-lp-fm-empty";
      empty.textContent = "—";
      container.appendChild(empty);
      return;
    }

    if (val.kind === "boolean") {
      const badge = document.createElement("span");
      badge.className = `cm-lp-fm-bool${val.value ? " is-true" : " is-false"}`;
      badge.textContent = val.value ? "true" : "false";
      container.appendChild(badge);
      return;
    }

    if (val.kind === "list") {
      const wrap = document.createElement("div");
      wrap.className = "cm-lp-fm-chips";
      for (const item of val.items) {
        const chip = document.createElement("span");
        chip.className = "cm-lp-fm-chip";
        chip.appendChild(this.createTextOrLinkNode(item));
        wrap.appendChild(chip);
      }
      container.appendChild(wrap);
      return;
    }

    container.appendChild(this.createTextOrLinkNode(val.value));
  }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement("div");
    card.className = `cm-lp-frontmatter${this.collapsed ? " is-collapsed" : ""}`;

    const header = document.createElement("div");
    header.className = "cm-lp-fm-header";

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "cm-lp-fm-toggle";
    toggleBtn.setAttribute("aria-expanded", String(!this.collapsed));
    toggleBtn.title = this.collapsed ? "Expand properties" : "Collapse properties";

    const chevron = document.createElement("span");
    chevron.className = "cm-lp-fm-chevron";
    chevron.innerHTML = this.collapsed ? icons.chevronRight : icons.chevronDown;

    const title = document.createElement("span");
    title.className = "cm-lp-fm-title";
    title.textContent = "Properties";

    const count = document.createElement("span");
    count.className = "cm-lp-fm-count";
    const n = this.fields.length;
    count.textContent = n === 1 ? "1 field" : `${n} fields`;

    toggleBtn.append(chevron, title, count);
    toggleBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    toggleBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      view.dispatch({ effects: setFrontmatterCollapsedEffect.of(!this.collapsed) });
    });

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "cm-lp-fm-edit-btn";
    editBtn.textContent = "</>";
    editBtn.title = "Edit raw YAML frontmatter";
    editBtn.setAttribute("aria-label", "Edit raw YAML frontmatter");
    editBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    editBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.jumpToEdit(view, this.editPos);
    });

    header.append(toggleBtn, editBtn);
    card.appendChild(header);

    if (!this.collapsed) {
      const body = document.createElement("div");
      body.className = "cm-lp-fm-body";

      if (this.fields.length === 0) {
        const emptyRow = document.createElement("div");
        emptyRow.className = "cm-lp-fm-empty-row";
        emptyRow.textContent = "No properties — click to edit YAML";
        emptyRow.addEventListener("click", (e) => {
          e.stopPropagation();
          this.jumpToEdit(view, this.editPos);
        });
        body.appendChild(emptyRow);
      } else {
        const list = document.createElement("dl");
        list.className = "cm-lp-fm-list";
        for (const field of this.fields) {
          const row = document.createElement("div");
          row.className = "cm-lp-fm-row";
          row.dataset.fmKey = field.key;
          row.title = `Click to edit "${field.key}"`;

          const dt = document.createElement("dt");
          dt.className = "cm-lp-fm-key";
          dt.textContent = field.key;

          const dd = document.createElement("dd");
          dd.className = "cm-lp-fm-val";
          this.renderFieldValue(dd, field);

          row.addEventListener("click", (e) => {
            if (window.getSelection()?.toString()) return;
            e.stopPropagation();
            this.jumpToEdit(view, field.lineTo);
          });

          row.append(dt, dd);
          list.appendChild(row);
        }
        body.appendChild(list);
      }

      card.appendChild(body);
    }

    return card;
  }
}

class ImageEmbedWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly lineFrom: number,
    readonly widthPx: number | null,
    readonly centered: boolean,
  ) {
    super();
  }

  eq(other: ImageEmbedWidget): boolean {
    return (
      other.src === this.src &&
      other.alt === this.alt &&
      other.widthPx === this.widthPx &&
      other.centered === this.centered
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = `cm-lp-image-embed${this.centered ? " is-centered" : ""}`;
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.loading = "lazy";
    if (this.widthPx) {
      img.style.width = `${this.widthPx}px`;
    }
    img.title = "Click to edit embed syntax";
    wrap.appendChild(img);
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pos = Math.min(this.lineFrom, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
    });
    return wrap;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly charPos: number,
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.charPos === this.charPos;
  }

  ignoreEvent(): boolean {
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "cm-lp-checkbox";
    input.checked = this.checked;
    input.setAttribute("aria-label", this.checked ? "Mark task incomplete" : "Mark task complete");
    input.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    input.addEventListener("click", (e) => {
      e.stopPropagation();
      const pos = this.charPos;
      if (pos < 0 || pos + 1 > view.state.doc.length) return;
      const cur = view.state.doc.sliceString(pos, pos + 1);
      const next = cur === " " ? "x" : " ";
      view.dispatch({
        changes: { from: pos, to: pos + 1, insert: next },
      });
    });
    return input;
  }
}

class BulletWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-lp-bullet";
    span.textContent = "•";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
}

class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement("span");
    hr.className = "cm-lp-hr";
    hr.setAttribute("aria-hidden", "true");
    return hr;
  }
}

interface PendingDeco {
  from: number;
  to: number;
  deco: Decoration;
  isReplace: boolean;
}

const SAFE_URL_RE = /^(?:https?:\/\/|mailto:)/i;

function collectRawWikilinkDecorations(
  lineText: string,
  lineFrom: number,
  resolve: WikilinkResolver,
  currentPath: string,
  out: PendingDeco[],
): void {
  const len = lineText.length;
  let i = 0;

  const pushMark = (from: number, to: number, className: string, attrs?: Record<string, string>) => {
    if (to > from) {
      out.push({
        from,
        to,
        deco: Decoration.mark({ class: className, attributes: attrs }),
        isReplace: false,
      });
    }
  };

  while (i < len) {
    // Skip inline code spans (`...`)
    if (lineText[i] === "`") {
      let ticks = 0;
      while (i + ticks < len && lineText[i + ticks] === "`") ticks++;
      const closeStart = lineText.indexOf("`".repeat(ticks), i + ticks);
      if (closeStart > i + ticks) {
        i = closeStart + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // Wikilink [[...]] (skip ![[embeds]])
    if (
      lineText[i] === "[" &&
      lineText[i + 1] === "[" &&
      (i === 0 || lineText[i - 1] !== "!")
    ) {
      const closeIdx = lineText.indexOf("]]", i + 2);
      if (closeIdx > i + 2) {
        const inner = lineText.slice(i + 2, closeIdx);
        if (!inner.includes("]")) {
          const parsed = parseWikilinkInner(inner, false, lineText.slice(i, closeIdx + 2));
          const resolution = resolveParsedWikilink(parsed, resolve, currentPath);
          const suffix = resolution.resolved ? "" : " is-unresolved";
          const bracketClass = `cm-wikilink-bracket${suffix}`;
          const linkClass = `cm-wikilink${suffix}`;
          const attrs: Record<string, string> | undefined = resolution.resolved
            ? undefined
            : { "data-unresolved": "true" };

          pushMark(lineFrom + i, lineFrom + i + 2, bracketClass);
          const pipeMatch = inner.match(/\\?\|/);
          if (pipeMatch && pipeMatch.index !== undefined) {
            const pipeStart = lineFrom + i + 2 + pipeMatch.index;
            const pipeEnd = pipeStart + pipeMatch[0].length;
            pushMark(lineFrom + i + 2, pipeStart, linkClass, attrs);
            pushMark(pipeStart, pipeEnd, bracketClass);
            pushMark(pipeEnd, lineFrom + closeIdx, linkClass, attrs);
          } else {
            pushMark(lineFrom + i + 2, lineFrom + closeIdx, linkClass, attrs);
          }
          pushMark(lineFrom + closeIdx, lineFrom + closeIdx + 2, bracketClass);
          i = closeIdx + 2;
          continue;
        }
      }
    }

    i++;
  }
}

function collectInlineDecorations(
  lineText: string,
  lineFrom: number,
  resolve: WikilinkResolver,
  currentPath: string,
  out: PendingDeco[],
): void {
  const len = lineText.length;
  let i = 0;

  const pushHide = (from: number, to: number) => {
    if (to > from) {
      out.push({ from, to, deco: Decoration.replace({}), isReplace: true });
    }
  };
  const pushMark = (from: number, to: number, className: string, attrs?: Record<string, string>) => {
    if (to > from) {
      out.push({
        from,
        to,
        deco: Decoration.mark({ class: className, attributes: attrs }),
        isReplace: false,
      });
    }
  };

  while (i < len) {
    // 1. Inline code (`...`)
    if (lineText[i] === "`") {
      let ticks = 0;
      while (i + ticks < len && lineText[i + ticks] === "`") ticks++;
      const closeStart = lineText.indexOf("`".repeat(ticks), i + ticks);
      if (closeStart > i + ticks) {
        pushHide(lineFrom + i, lineFrom + i + ticks);
        pushMark(lineFrom + i + ticks, lineFrom + closeStart, "cm-lp-code");
        pushHide(lineFrom + closeStart, lineFrom + closeStart + ticks);
        i = closeStart + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    // 2. Wikilink [[target]] or [[target|alias]] (skip ![[embeds]])
    if (
      lineText[i] === "[" &&
      lineText[i + 1] === "[" &&
      (i === 0 || lineText[i - 1] !== "!")
    ) {
      const closeIdx = lineText.indexOf("]]", i + 2);
      if (closeIdx > i + 2) {
        const inner = lineText.slice(i + 2, closeIdx);
        if (!inner.includes("]")) {
          const parsed = parseWikilinkInner(inner, false, lineText.slice(i, closeIdx + 2));
          const resolution = resolveParsedWikilink(parsed, resolve, currentPath);
          const linkClass = resolution.resolved ? "cm-lp-link" : "cm-lp-link is-unresolved";
          const label =
            parsed.alias || parsed.target || (parsed.heading ? `#${parsed.heading}` : inner);
          const attrs: Record<string, string> = {
            "data-lp-wikilink": inner,
            title: resolution.resolved
              ? resolution.path || `Open ${label}`
              : `${parsed.target || label} — not created yet (click to create)`,
          };
          if (!resolution.resolved) {
            attrs["data-lp-unresolved"] = "true";
          }

          const pipeMatch = inner.match(/\\?\|/);
          if (pipeMatch && pipeMatch.index !== undefined) {
            let aliasStart = pipeMatch.index + pipeMatch[0].length;
            while (
              aliasStart < inner.length &&
              (inner[aliasStart] === " " || inner[aliasStart] === "\t")
            ) {
              aliasStart++;
            }
            if (aliasStart < inner.length) {
              // Hide `[[target|` (and optional spaces after `|`) and `]]`, show alias
              pushHide(lineFrom + i, lineFrom + i + 2 + aliasStart);
              pushMark(lineFrom + i + 2 + aliasStart, lineFrom + closeIdx, linkClass, attrs);
              pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
            } else {
              pushHide(lineFrom + i, lineFrom + i + 2);
              pushMark(lineFrom + i + 2, lineFrom + closeIdx, linkClass, attrs);
              pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
            }
          } else {
            pushHide(lineFrom + i, lineFrom + i + 2);
            pushMark(lineFrom + i + 2, lineFrom + closeIdx, linkClass, attrs);
            pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
          }
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3. Markdown link [label](url) (skip ![alt](img))
    if (lineText[i] === "[" && (i === 0 || lineText[i - 1] !== "!")) {
      const closeBracket = lineText.indexOf("]", i + 1);
      if (closeBracket > i + 1 && lineText[closeBracket + 1] === "(") {
        const closeParen = lineText.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const url = lineText.slice(closeBracket + 2, closeParen).trim().replace(/^<|>$/g, "");
          if (SAFE_URL_RE.test(url)) {
            pushHide(lineFrom + i, lineFrom + i + 1);
            pushMark(lineFrom + i + 1, lineFrom + closeBracket, "cm-lp-link", {
              "data-lp-url": url,
            });
            pushHide(lineFrom + closeBracket, lineFrom + closeParen + 1);
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // 4. Bold (**...** or __...__)
    if (
      (lineText[i] === "*" && lineText[i + 1] === "*") ||
      (lineText[i] === "_" && lineText[i + 1] === "_")
    ) {
      const marker = lineText.slice(i, i + 2);
      const closeIdx = lineText.indexOf(marker, i + 2);
      if (closeIdx > i + 2 && lineText[i + 2] !== " " && lineText[closeIdx - 1] !== " ") {
        pushHide(lineFrom + i, lineFrom + i + 2);
        pushMark(lineFrom + i + 2, lineFrom + closeIdx, "cm-lp-strong");
        pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
        i = closeIdx + 2;
        continue;
      }
    }

    // 5. Strikethrough (~~...~~)
    if (lineText[i] === "~" && lineText[i + 1] === "~") {
      const closeIdx = lineText.indexOf("~~", i + 2);
      if (closeIdx > i + 2) {
        pushHide(lineFrom + i, lineFrom + i + 2);
        pushMark(lineFrom + i + 2, lineFrom + closeIdx, "cm-lp-strike");
        pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
        i = closeIdx + 2;
        continue;
      }
    }

    // 6. Highlight (==...==)
    if (lineText[i] === "=" && lineText[i + 1] === "=") {
      const closeIdx = lineText.indexOf("==", i + 2);
      if (closeIdx > i + 2) {
        pushHide(lineFrom + i, lineFrom + i + 2);
        pushMark(lineFrom + i + 2, lineFrom + closeIdx, "cm-lp-mark");
        pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 2);
        i = closeIdx + 2;
        continue;
      }
    }

    // 7. Italic (*...* or _..._)
    if (
      (lineText[i] === "*" && lineText[i + 1] !== "*" && lineText[i + 1] !== " ") ||
      (lineText[i] === "_" &&
        lineText[i + 1] !== "_" &&
        lineText[i + 1] !== " " &&
        (i === 0 || !/[A-Za-z0-9]/.test(lineText[i - 1])))
    ) {
      const ch = lineText[i];
      const closeIdx = lineText.indexOf(ch, i + 1);
      if (
        closeIdx > i + 1 &&
        lineText[closeIdx - 1] !== " " &&
        lineText[closeIdx + 1] !== ch &&
        (ch === "*" || closeIdx + 1 >= len || !/[A-Za-z0-9]/.test(lineText[closeIdx + 1]))
      ) {
        pushHide(lineFrom + i, lineFrom + i + 1);
        pushMark(lineFrom + i + 1, lineFrom + closeIdx, "cm-lp-em");
        pushHide(lineFrom + closeIdx, lineFrom + closeIdx + 1);
        i = closeIdx + 1;
        continue;
      }
    }

    // 8. Inline #tag
    if (lineText[i] === "#" && (i === 0 || /[\s([{,;:]/.test(lineText[i - 1]))) {
      const m = lineText.slice(i).match(/^#([A-Za-z_][A-Za-z0-9_/-]*)/);
      if (m) {
        const end = i + m[0].length;
        pushMark(lineFrom + i, lineFrom + end, "cm-lp-tag", {
          "data-lp-tag": m[1],
        });
        i = end;
        continue;
      }
    }

    i++;
  }
}

/**
 * Creates the CodeMirror 6 Obsidian-style Live Preview extension bundle:
 * - Block StateField: interactive editable GFM TableWidgets, collapsible YAML frontmatter properties card,
 *   and standalone image embed previews.
 * - Inline ViewPlugin: cursor-aware syntax hiding for headings, bold/italic/strike/highlight/code,
 *   wikilinks, markdown links, clickable checkboxes, clean bullets, blockquotes, HRs, and #tags.
 */
export function createLivePreviewExtensions(opts: LivePreviewOptions): Extension[] {
  const frontmatterCollapsedField = StateField.define<boolean>({
    create: () => false,
    update(value, tr) {
      let next = value;
      for (const eff of tr.effects) {
        if (eff.is(setFrontmatterCollapsedEffect)) {
          next = eff.value;
        }
      }
      if (next && tr.docChanged && !findFrontmatterRange(tr.state)) {
        next = false;
      }
      return next;
    },
  });

  const rawTableField = StateField.define<{ from: number; to: number } | null>({
    create: () => null,
    update(value, tr) {
      let next = value;
      if (next && tr.docChanged) {
        next = {
          from: tr.changes.mapPos(next.from, 1),
          to: tr.changes.mapPos(next.to, -1),
        };
      }
      for (const eff of tr.effects) {
        if (eff.is(editRawTableEffect)) {
          next = eff.value;
        }
      }
      // Return to rendered TableWidget once the user moves the cursor outside the raw table lines
      if (next && tr.selection) {
        const sel = tr.state.selection.main;
        const startLine = tr.state.doc.lineAt(Math.min(next.from, tr.state.doc.length)).number;
        const endLine = tr.state.doc.lineAt(Math.min(next.to, tr.state.doc.length)).number;
        const curLine = tr.state.doc.lineAt(sel.head).number;
        if (curLine < startLine || curLine > endLine) {
          next = null;
        }
      }
      return next;
    },
  });

  const buildBlockDecorations = (state: EditorState): DecorationSet => {
    const activeLines = getActiveLines(state);
    const rawRange = state.field(rawTableField, false);
    const docText = state.doc.toString();

    const blocks: Array<{ from: number; to: number; deco: Decoration }> = [];
    const occupiedLines = new Set<number>();

    // 1. Collapsible Frontmatter Properties Card
    const fm = findFrontmatterRange(state);
    if (fm) {
      let cursorInFm = false;
      for (let ln = 1; ln <= fm.endLine; ln++) {
        occupiedLines.add(ln);
        if (activeLines.has(ln)) cursorInFm = true;
      }
      if (!cursorInFm) {
        const { currentPath, resolve } = buildOptsResolver(opts);
        const collapsed = state.field(frontmatterCollapsedField, false) ?? false;
        const editPos =
          fm.fields.length > 0
            ? fm.fields[0].lineTo
            : state.doc.lines >= 2
              ? state.doc.line(2).from
              : 0;
        const linksSignature = computeFrontmatterLinksSignature(fm.fields, resolve, currentPath);
        blocks.push({
          from: fm.from,
          to: fm.to,
          deco: Decoration.replace({
            widget: new FrontmatterPropertiesWidget(
              fm.fields,
              fm.raw,
              editPos,
              collapsed,
              linksSignature,
              resolve,
              currentPath,
              opts,
            ),
            block: true,
          }),
        });
      }
    }

    // 2. Interactive Editable GFM Tables
    const tables = findMarkdownTables(docText);
    for (const tr of tables) {
      for (let ln = tr.startLine; ln <= tr.endLine; ln++) {
        occupiedLines.add(ln);
      }
      const isEditingRaw =
        rawRange != null && rawRange.from <= tr.to && rawRange.to >= tr.from;
      if (isEditingRaw) continue;

      blocks.push({
        from: tr.from,
        to: tr.to,
        deco: Decoration.replace({
          widget: new TableWidget(tr.table, tr.from, tr.to, tr.raw, opts.onSaveShortcut),
          block: true,
        }),
      });
    }

    // 3. Standalone Image Embeds (![[photo.png]] or ![[photo.png|400]])
    const fencedLines = computeFenceLines(state, state.doc.lines);
    const files = opts.getFiles();
    const links = opts.getCurrentLinks?.() ?? [];
    for (let ln = 1; ln <= state.doc.lines; ln++) {
      if (occupiedLines.has(ln) || fencedLines.has(ln) || activeLines.has(ln)) continue;
      const line = state.doc.line(ln);
      const trimmed = line.text.trim();
      const embedMatch = trimmed.match(/^!\[\[([^\r\n\]]+?)\]\]$/);
      if (!embedMatch) continue;
      const parsed = parseWikilinkInner(embedMatch[1], true, trimmed);
      if (!parsed.target || !isImagePath(parsed.target)) continue;
      const resolved = resolveEmbedImagePath(parsed.target, links, files);
      if (!resolved) continue;
      const alias = parsed.alias.trim();
      const widthPx = parseEmbedWidth(alias);
      const centered = alias.toLowerCase() === "center";
      blocks.push({
        from: line.from,
        to: line.to,
        deco: Decoration.replace({
          widget: new ImageEmbedWidget(
            assetUrl(resolved),
            parsed.target,
            line.from,
            widthPx,
            centered,
          ),
          block: true,
        }),
      });
    }

    blocks.sort((a, b) => a.from - b.from || a.to - b.to);
    const builder = new RangeSetBuilder<Decoration>();
    let lastTo = -1;
    for (const b of blocks) {
      if (b.from < lastTo) continue;
      builder.add(b.from, b.to, b.deco);
      lastTo = b.to;
    }
    return builder.finish();
  };

  const livePreviewBlockField = StateField.define<DecorationSet>({
    create(state) {
      return buildBlockDecorations(state);
    },
    update(prev, tr) {
      if (
        tr.docChanged ||
        tr.selection ||
        tr.effects.some(
          (e) =>
            e.is(editRawTableEffect) ||
            e.is(setFrontmatterCollapsedEffect) ||
            e.is(refreshLinksEffect),
        )
      ) {
        return buildBlockDecorations(tr.state);
      }
      return prev;
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  const buildInlineDecorations = (view: EditorView): DecorationSet => {
    const state = view.state;
    const activeLines = getActiveLines(state);
    const fm = findFrontmatterRange(state);
    const fmEnd = fm ? fm.endLine : 0;
    let cursorInFm = false;
    if (fm) {
      for (let ln = 1; ln <= fmEnd; ln++) {
        if (activeLines.has(ln)) {
          cursorInFm = true;
          break;
        }
      }
    }
    const { currentPath, resolve } = buildOptsResolver(opts);

    let maxVisibleLine = 1;
    for (const { to } of view.visibleRanges) {
      const ln = state.doc.lineAt(to).number;
      if (ln > maxVisibleLine) maxVisibleLine = ln;
    }
    const fencedLines = computeFenceLines(state, maxVisibleLine);
    const tables = findMarkdownTables(state.doc.toString());
    const tableLines = new Set<number>();
    for (const t of tables) {
      for (let ln = t.startLine; ln <= t.endLine; ln++) tableLines.add(ln);
    }

    const pending: PendingDeco[] = [];
    const visited = new Set<number>();

    for (const { from, to } of view.visibleRanges) {
      const startLn = state.doc.lineAt(from).number;
      const endLn = state.doc.lineAt(to).number;

      for (let ln = startLn; ln <= endLn; ln++) {
        if (visited.has(ln)) continue;
        visited.add(ln);
        if (ln <= fmEnd) {
          if (cursorInFm) {
            const fmLine = state.doc.line(ln);
            pending.push({
              from: fmLine.from,
              to: fmLine.from,
              deco: Decoration.line({ class: "cm-mono-line" }),
              isReplace: false,
            });
            if (ln > 1 && ln < fmEnd) {
              collectRawWikilinkDecorations(fmLine.text, fmLine.from, resolve, currentPath, pending);
            }
          }
          continue;
        }

        const line = state.doc.line(ln);
        if (fencedLines.has(ln)) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: "cm-lp-codeblock" }),
            isReplace: false,
          });
          continue;
        }

        if (tableLines.has(ln)) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: "cm-lp-raw-table-line" }),
            isReplace: false,
          });
          continue;
        }

        const isActive = activeLines.has(ln);
        const text = line.text;

        // Horizontal rule
        if (!isActive && /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/.test(text)) {
          pending.push({
            from: line.from,
            to: line.to,
            deco: Decoration.replace({ widget: new HrWidget() }),
            isReplace: true,
          });
          continue;
        }

        // Heading
        const headingMatch = text.match(/^(#{1,6})([ \t]+)/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: `cm-lp-h cm-lp-h${level}` }),
            isReplace: false,
          });
          if (!isActive) {
            const prefixLen = headingMatch[0].length;
            pending.push({
              from: line.from,
              to: line.from + prefixLen,
              deco: Decoration.replace({}),
              isReplace: true,
            });
            collectInlineDecorations(
              text.slice(prefixLen),
              line.from + prefixLen,
              resolve,
              currentPath,
              pending,
            );
          } else {
            collectRawWikilinkDecorations(text, line.from, resolve, currentPath, pending);
          }
          continue;
        }

        // Blockquote
        const quoteMatch = text.match(/^([ \t]*>[ \t]?)/);
        if (quoteMatch) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: "cm-lp-blockquote" }),
            isReplace: false,
          });
          if (!isActive) {
            const prefixLen = quoteMatch[0].length;
            pending.push({
              from: line.from,
              to: line.from + prefixLen,
              deco: Decoration.replace({}),
              isReplace: true,
            });
            collectInlineDecorations(
              text.slice(prefixLen),
              line.from + prefixLen,
              resolve,
              currentPath,
              pending,
            );
          } else {
            collectRawWikilinkDecorations(text, line.from, resolve, currentPath, pending);
          }
          continue;
        }

        // Task list item (- [ ] / - [x])
        const taskMatch = text.match(/^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+(\[([ xX])\])[ \t]/);
        if (taskMatch && !isActive) {
          const indentLen = taskMatch[1].length;
          const markerEnd = line.from + taskMatch[0].length - 1; // keep trailing space
          const bracketStart = line.from + text.indexOf(taskMatch[2], indentLen);
          const charPos = bracketStart + 1;
          const checked = taskMatch[3].toLowerCase() === "x";
          pending.push({
            from: line.from + indentLen,
            to: markerEnd,
            deco: Decoration.replace({ widget: new CheckboxWidget(checked, charPos) }),
            isReplace: true,
          });
          const bodyStart = taskMatch[0].length;
          collectInlineDecorations(
            text.slice(bodyStart),
            line.from + bodyStart,
            resolve,
            currentPath,
            pending,
          );
          continue;
        }

        // Unordered list bullet (- / * / +)
        const bulletMatch = text.match(/^([ \t]*)([-*+])([ \t]+)/);
        if (bulletMatch && !isActive) {
          const indentLen = bulletMatch[1].length;
          pending.push({
            from: line.from + indentLen,
            to: line.from + indentLen + 1,
            deco: Decoration.replace({ widget: new BulletWidget() }),
            isReplace: true,
          });
          const bodyStart = bulletMatch[0].length;
          collectInlineDecorations(
            text.slice(bodyStart),
            line.from + bodyStart,
            resolve,
            currentPath,
            pending,
          );
          continue;
        }

        if (!isActive) {
          collectInlineDecorations(text, line.from, resolve, currentPath, pending);
        } else {
          collectRawWikilinkDecorations(text, line.from, resolve, currentPath, pending);
        }
      }
    }

    pending.sort((a, b) => {
      if (a.from !== b.from) return a.from - b.from;
      const sideA = a.deco.startSide;
      const sideB = b.deco.startSide;
      if (sideA !== sideB) return sideA - sideB;
      return a.to - b.to;
    });

    const builder = new RangeSetBuilder<Decoration>();
    let lastReplaceTo = -1;
    for (const item of pending) {
      if (item.isReplace) {
        if (item.from < lastReplaceTo) continue;
        lastReplaceTo = item.to;
      }
      builder.add(item.from, item.to, item.deco);
    }
    return builder.finish();
  };

  const livePreviewInlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildInlineDecorations(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.selectionSet ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLinksEffect)))
        ) {
          this.decorations = buildInlineDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );

  const livePreviewDomHandlers = EditorView.domEventHandlers({
    mousedown: (event) => {
      if (event.button !== 0 || event.altKey) return false;
      const target = event.target as HTMLElement | null;
      if (!target) return false;

      const linkEl = target.closest<HTMLElement>(".cm-lp-link");
      if (linkEl) {
        const wikiInner = linkEl.dataset.lpWikilink;
        const extUrl = linkEl.dataset.lpUrl;
        if (wikiInner) {
          event.preventDefault();
          opts.onWikilinkClick(parseWikilinkInner(wikiInner, false, `[[${wikiInner}]]`));
          return true;
        }
        if (extUrl) {
          event.preventDefault();
          opts.onExternalUrlClick(extUrl);
          return true;
        }
      }

      const tagEl = target.closest<HTMLElement>(".cm-lp-tag");
      if (tagEl && tagEl.dataset.lpTag && opts.onTagClick) {
        event.preventDefault();
        opts.onTagClick(tagEl.dataset.lpTag);
        return true;
      }

      return false;
    },
  });

  return [
    EditorView.editorAttributes.of({ class: "cm-live-preview" }),
    frontmatterCollapsedField,
    rawTableField,
    livePreviewBlockField,
    livePreviewInlinePlugin,
    livePreviewDomHandlers,
  ];
}

/**
 * Highlights [[wikilinks]] in Source Mode with resolved vs unresolved Obsidian-style classes,
 * skipping fenced code blocks and inline code spans.
 */
export function createSourceWikilinkExtension(
  opts: Pick<LivePreviewOptions, "getFiles" | "getCurrentLinks" | "getCurrentNotePath" | "getAssetPaths">,
): Extension {
  const buildDecorations = (view: EditorView): DecorationSet => {
    const state = view.state;
    let maxVisibleLine = 1;
    for (const { to } of view.visibleRanges) {
      const ln = state.doc.lineAt(to).number;
      if (ln > maxVisibleLine) maxVisibleLine = ln;
    }
    const fm = findFrontmatterRange(state);
    const fmEnd = fm ? fm.endLine : 0;
    const fencedLines = computeFenceLines(state, maxVisibleLine);
    const { currentPath, resolve } = buildOptsResolver(opts);
    const pending: PendingDeco[] = [];
    const visited = new Set<number>();

    for (const { from, to } of view.visibleRanges) {
      const startLn = state.doc.lineAt(from).number;
      const endLn = state.doc.lineAt(to).number;
      for (let ln = startLn; ln <= endLn; ln++) {
        if (visited.has(ln)) continue;
        visited.add(ln);
        const line = state.doc.line(ln);
        if (fencedLines.has(ln)) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: "cm-mono-line" }),
            isReplace: false,
          });
          continue;
        }
        if (ln <= fmEnd) {
          pending.push({
            from: line.from,
            to: line.from,
            deco: Decoration.line({ class: "cm-mono-line" }),
            isReplace: false,
          });
        }
        collectRawWikilinkDecorations(line.text, line.from, resolve, currentPath, pending);
      }
    }

    pending.sort((a, b) => {
      if (a.from !== b.from) return a.from - b.from;
      const sideA = a.deco.startSide;
      const sideB = b.deco.startSide;
      if (sideA !== sideB) return sideA - sideB;
      return a.to - b.to;
    });
    const builder = new RangeSetBuilder<Decoration>();
    for (const item of pending) {
      builder.add(item.from, item.to, item.deco);
    }
    return builder.finish();
  };

  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view);
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLinksEffect)))
        ) {
          this.decorations = buildDecorations(update.view);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  );
}
