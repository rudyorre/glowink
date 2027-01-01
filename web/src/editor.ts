import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import {
  bracketMatching,
  defaultHighlightStyle,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  hoverTooltip,
  keymap,
  lineNumbers,
  placeholder,
  showTooltip,
  type Tooltip,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { vim } from "@replit/codemirror-vim";
import {
  createLivePreviewExtensions,
  createSourceWikilinkExtension,
  initialCursorAfterFrontmatter,
  refreshLinksEffect,
  setFrontmatterCollapsedEffect,
} from "./livePreview";
import {
  createWikilinkResolver,
  parseWikilinkInner,
  resolveParsedWikilink,
  type LinkResolution,
  type ParsedWikilink,
} from "./markdown";
import type { FileEntry, NoteLink, ViewMode } from "./types";

export interface NoteEditorOptions {
  parent: HTMLElement;
  vimMode: boolean;
  showLineNumber: boolean;
  livePreview?: boolean;
  getFiles: () => FileEntry[];
  getCurrentLinks?: () => NoteLink[];
  getCurrentNotePath?: () => string;
  getAssetPaths?: () => string[];
  onChange: (content: string) => void;
  onSaveShortcut: () => void;
  onWikilinkClick: (link: ParsedWikilink) => void;
  onTagClick?: (tag: string) => void;
  onImagePaste: (file: File, insertAtCursor: (snippet: string) => void) => void;
}

/**
 * Resolves a stored view mode string into the consolidated ViewMode union,
 * migrating legacy "split" -> "live", "edit" -> "source", and "preview" -> "reading".
 */
export function resolveViewMode(stored: string | null | undefined): ViewMode {
  switch (stored) {
    case "live":
    case "split":
      return "live";
    case "source":
    case "edit":
      return "source";
    case "reading":
    case "preview":
      return "reading";
    default:
      return "live";
  }
}

export type EditorLink =
  | {
      kind: "wikilink";
      from: number;
      to: number;
      wikilink: ParsedWikilink;
    }
  | {
      kind: "url";
      from: number;
      to: number;
      url: string;
      label: string;
    };

interface DocEditorLink {
  from: number;
  to: number;
  link: EditorLink;
}

/**
 * Vim mode is disabled on mobile/touch devices regardless of vault defaults or saved preference.
 */
export function resolveInitialVimMode(
  configVim: boolean,
  storedVim: string | null,
  isMobile: boolean,
): boolean {
  if (isMobile) return false;
  return storedVim !== null ? storedVim === "true" : configVim;
}

/**
 * Only allow safe external protocols when opening links from the editor.
 */
export function isSafeExternalUrl(raw: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(raw.trim());
}

/**
 * Finds a [[wikilink]] or ![[embed]] enclosing `col` (0-indexed) within `lineText`.
 */
export function findWikilinkAtPos(lineText: string, col: number): ParsedWikilink | null {
  const re = /(!)?\[\[([^\r\n\]]+?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(lineText)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (col >= start && col <= end) {
      return parseWikilinkInner(m[2], Boolean(m[1]), m[0]);
    }
  }
  return null;
}

function findClosingBackticks(text: string, from: number, ticks: number): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === "`") {
      let run = 0;
      while (i + run < text.length && text[i + run] === "`") run++;
      if (run === ticks) return i + run;
      i += run;
    } else {
      i++;
    }
  }
  return -1;
}

function countChar(str: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) n++;
  }
  return n;
}

function trimBareUrl(raw: string): string {
  let url = raw;
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (/[.,;:!?'"]/.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === ")" && countChar(url, ")") > countChar(url, "(")) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === "]" && countChar(url, "]") > countChar(url, "[")) {
      url = url.slice(0, -1);
      continue;
    }
    if (last === "}" && countChar(url, "}") > countChar(url, "{")) {
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  return url;
}

function parseMarkdownLinkAt(line: string, start: number): EditorLink | null {
  if (line[start] !== "[") return null;

  // Scan [label] allowing escaped chars and nested brackets
  let i = start + 1;
  let bracketDepth = 0;
  let closeBracket = -1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
    } else if (ch === "]") {
      if (bracketDepth === 0) {
        closeBracket = i;
        break;
      }
      bracketDepth--;
    }
    i++;
  }

  if (closeBracket === -1 || line[closeBracket + 1] !== "(") return null;

  const label = line.slice(start + 1, closeBracket).trim();
  let p = closeBracket + 2;
  while (p < line.length && (line[p] === " " || line[p] === "\t")) p++;
  if (p >= line.length) return null;

  let url = "";
  if (line[p] === "<") {
    const closeAngle = line.indexOf(">", p + 1);
    if (closeAngle === -1) return null;
    url = line.slice(p + 1, closeAngle).trim();
    p = closeAngle + 1;
  } else {
    const urlStart = p;
    let parenDepth = 0;
    while (p < line.length) {
      const ch = line[p];
      if (ch === "\\" && p + 1 < line.length) {
        p += 2;
        continue;
      }
      if (ch === "(") {
        parenDepth++;
      } else if (ch === ")") {
        if (parenDepth === 0) break;
        parenDepth--;
      } else if (ch === " " || ch === "\t") {
        break;
      }
      p++;
    }
    url = line.slice(urlStart, p).trim();
  }

  // Skip optional link title ("...", '...', (...)) up to closing ')'
  while (p < line.length && (line[p] === " " || line[p] === "\t")) p++;
  if (p < line.length && (line[p] === '"' || line[p] === "'")) {
    const quote = line[p++];
    while (p < line.length && line[p] !== quote) {
      if (line[p] === "\\" && p + 1 < line.length) p += 2;
      else p++;
    }
    if (p < line.length) p++;
    while (p < line.length && (line[p] === " " || line[p] === "\t")) p++;
  }

  if (p >= line.length || line[p] !== ")") return null;
  if (!isSafeExternalUrl(url)) return null;

  return {
    kind: "url",
    from: start,
    to: p + 1,
    url,
    label: label || url,
  };
}

/**
 * Finds any clickable link ([[wikilink]], [label](url), <url>, or bare http(s) URL)
 * at 0-indexed `col` within `lineText`, ignoring inline code spans and unsafe URI schemes.
 */
export function findLinkAtPos(lineText: string, col: number): EditorLink | null {
  if (col < 0 || col >= lineText.length) return null;

  let i = 0;
  const len = lineText.length;

  while (i < len) {
    // Skip inline code spans
    if (lineText[i] === "`") {
      let ticks = 0;
      while (i + ticks < len && lineText[i + ticks] === "`") ticks++;
      const closeEnd = findClosingBackticks(lineText, i + ticks, ticks);
      if (closeEnd !== -1) {
        if (col >= i && col < closeEnd) return null;
        i = closeEnd;
        continue;
      }
      i += ticks;
      continue;
    }

    // [[wikilink]] or ![[embed]]
    const isEmbedWiki =
      lineText[i] === "!" && lineText[i + 1] === "[" && lineText[i + 2] === "[";
    const isPlainWiki = lineText[i] === "[" && lineText[i + 1] === "[";
    if (isEmbedWiki || isPlainWiki) {
      const innerStart = i + (isEmbedWiki ? 3 : 2);
      const closeIdx = lineText.indexOf("]]", innerStart);
      if (closeIdx > innerStart) {
        const inner = lineText.slice(innerStart, closeIdx);
        if (!inner.includes("]")) {
          const end = closeIdx + 2;
          if (col >= i && col < end) {
            return {
              kind: "wikilink",
              from: i,
              to: end,
              wikilink: parseWikilinkInner(inner, isEmbedWiki, lineText.slice(i, end)),
            };
          }
          i = end;
          continue;
        }
      }
    }

    // Markdown link [label](url)
    if (lineText[i] === "[") {
      const mdLink = parseMarkdownLinkAt(lineText, i);
      if (mdLink) {
        if (col >= mdLink.from && col < mdLink.to) return mdLink;
        i = mdLink.to;
        continue;
      }
    }

    // Angle-bracket autolink <https://...> or <mailto:...>
    if (lineText[i] === "<") {
      const m = lineText.slice(i).match(/^<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+)>/i);
      if (m) {
        const end = i + m[0].length;
        if (col >= i && col < end) {
          return {
            kind: "url",
            from: i,
            to: end,
            url: m[1],
            label: m[1],
          };
        }
        i = end;
        continue;
      }
    }

    // Bare http(s):// URL
    if (
      (lineText[i] === "h" || lineText[i] === "H") &&
      (i === 0 || !/[A-Za-z0-9_]/.test(lineText[i - 1]))
    ) {
      const m = lineText.slice(i).match(/^https?:\/\/[^\s<>[\]"'`]+/i);
      if (m) {
        const cleaned = trimBareUrl(m[0]);
        if (/^https?:\/\/[^\s/]+/i.test(cleaned)) {
          const end = i + cleaned.length;
          if (col >= i && col < end) {
            return {
              kind: "url",
              from: i,
              to: end,
              url: cleaned,
              label: cleaned,
            };
          }
          i = end;
          continue;
        }
      }
    }

    i++;
  }

  return null;
}

function isPosInCode(state: EditorState, pos: number): boolean {
  let node: { name: string; parent: { name: string; parent: unknown } | null } | null =
    syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (
      node.name === "FencedCode" ||
      node.name === "CodeBlock" ||
      node.name === "InlineCode" ||
      node.name === "CodeText"
    ) {
      return true;
    }
    node = node.parent as typeof node;
  }
  return false;
}

function findLinkAtDocPos(state: EditorState, pos: number): DocEditorLink | null {
  if (pos < 0 || pos > state.doc.length) return null;
  if (isPosInCode(state, pos)) return null;
  const line = state.doc.lineAt(pos);
  const col = pos - line.from;
  const found = findLinkAtPos(line.text, col);
  if (!found) return null;
  return {
    from: line.from + found.from,
    to: line.from + found.to,
    link: found,
  };
}

function formatUrlDisplay(url: string): string {
  const compact = url.replace(/^https?:\/\//i, "").replace(/^mailto:/i, "").replace(/\/$/, "");
  return compact.length > 48 ? `${compact.slice(0, 45)}…` : compact;
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || "");
}

function openExternalUrl(url: string): void {
  if (!isSafeExternalUrl(url)) return;
  window.open(url, "_blank", "noopener,noreferrer");
}

const setActiveLinkEffect = StateEffect.define<DocEditorLink | null>();
const setAnchorHighlightEffect = StateEffect.define<number | null>();

const anchorHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setAnchorHighlightEffect)) {
        if (e.value === null || e.value < 1 || e.value > tr.state.doc.lines) {
          return Decoration.none;
        }
        const line = tr.state.doc.line(e.value);
        return Decoration.set([Decoration.line({ class: "cm-anchor-highlight" }).range(line.from)]);
      }
    }
    return tr.docChanged ? value.map(tr.changes) : value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function buildLinkTooltip(
  docLink: DocEditorLink,
  resolveWikilink: (link: ParsedWikilink) => LinkResolution,
  onWikilinkClick: (link: ParsedWikilink) => void,
  onDismiss: () => void,
): Tooltip {
  return {
    pos: docLink.from,
    end: docLink.to,
    above: true,
    create() {
      const dom = document.createElement("div");
      dom.className = "cm-link-tooltip";
      dom.addEventListener("mousedown", (e) => {
        e.stopPropagation();
      });

      if (docLink.link.kind === "url") {
        const a = document.createElement("a");
        a.className = "cm-link-tooltip-action";
        a.href = docLink.link.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.title = docLink.link.url;
        a.textContent = `${formatUrlDisplay(docLink.link.url)} ↗`;
        a.addEventListener("click", () => onDismiss());
        dom.appendChild(a);
      } else {
        const wiki = docLink.link.wikilink;
        const resolution = resolveWikilink(wiki);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `cm-link-tooltip-action${resolution.resolved ? "" : " is-unresolved"}`;
        const label = wiki.target || (wiki.heading ? `#${wiki.heading}` : wiki.raw);
        if (resolution.resolved) {
          btn.textContent = `Open ${label} →`;
          if (resolution.path) btn.title = resolution.path;
        } else {
          btn.textContent = `Create ${label} →`;
          btn.title = `${label} — not created yet`;
        }
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          onDismiss();
          onWikilinkClick(wiki);
        });
        dom.appendChild(btn);
      }

      const hint = document.createElement("span");
      hint.className = "cm-link-tooltip-hint";
      hint.textContent = isMacPlatform() ? "⌘+click" : "Ctrl+click";
      dom.appendChild(hint);

      return { dom };
    },
  };
}

const vaultHighlightStyle = HighlightStyle.define([
  { tag: t.heading1, fontSize: "1.45em", fontWeight: "700", color: "var(--text-primary)" },
  { tag: t.heading2, fontSize: "1.28em", fontWeight: "700", color: "var(--text-primary)" },
  { tag: t.heading3, fontSize: "1.14em", fontWeight: "600", color: "var(--text-primary)" },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: "600", color: "var(--text-primary)" },
  { tag: t.strong, fontWeight: "700", color: "var(--text-primary)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through", color: "var(--text-muted)" },
  { tag: t.link, color: "var(--accent)", textDecoration: "underline", textUnderlineOffset: "2px" },
  { tag: t.url, color: "var(--accent)", textDecoration: "underline", textUnderlineOffset: "2px" },
  { tag: t.monospace, color: "var(--code-text)", fontFamily: "var(--font-monospace)" },
  { tag: t.atom, color: "var(--code-text)" },
  { tag: t.quote, color: "var(--text-secondary)", fontStyle: "italic" },
  { tag: [t.keyword, t.operatorKeyword], color: "var(--syn-keyword)" },
  { tag: [t.string, t.special(t.string)], color: "var(--syn-string)" },
  { tag: [t.number, t.bool], color: "var(--syn-number)" },
  { tag: t.comment, color: "var(--text-muted)", fontStyle: "italic" },
  { tag: [t.variableName, t.propertyName], color: "var(--syn-var)" },
  { tag: [t.function(t.variableName), t.typeName, t.className], color: "var(--syn-fn)" },
  { tag: [t.processingInstruction, t.meta], color: "var(--text-muted)" },
]);

const editorBaseTheme = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--font-text-size)",
    backgroundColor: "transparent",
    color: "var(--text-primary)",
    fontFamily: "var(--font-text)",
  },
  ".cm-scroller": {
    overflow: "auto",
    lineHeight: "1.68",
    padding: "20px 0 48px",
    fontFamily: "var(--font-text)",
  },
  ".cm-content": {
    maxWidth: "820px",
    margin: "0 auto",
    padding: "0 28px",
    caretColor: "var(--accent)",
  },
  "&.cm-link-pointer .cm-content": {
    cursor: "pointer",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--text-faint)",
    border: "none",
    paddingLeft: "8px",
    fontFamily: "var(--font-monospace)",
    fontSize: "12px",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "var(--text-secondary)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--editor-active-line)",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--accent-soft)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--accent)",
    borderLeftWidth: "2px",
  },
  "&.cm-focused": {
    outline: "none",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-elevated)",
    border: "1px solid var(--border)",
    borderRadius: "8px",
    boxShadow: "var(--shadow-md)",
    color: "var(--text-primary)",
  },
  ".cm-tooltip-autocomplete > ul": {
    fontFamily: "var(--font-sans)",
    fontSize: "13px",
    padding: "4px",
  },
  ".cm-tooltip-autocomplete > ul > li": {
    padding: "5px 8px",
    borderRadius: "5px",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "var(--accent-soft)",
    color: "var(--text-primary)",
  },
  ".cm-completionDetail": {
    color: "var(--text-muted)",
    marginLeft: "8px",
    fontSize: "11.5px",
  },
  ".cm-panels": {
    backgroundColor: "var(--bg-sidebar)",
    color: "var(--text-primary)",
    borderColor: "var(--border)",
  },
  ".cm-vim-panel": {
    padding: "4px 12px",
    fontFamily: "var(--font-mono)",
    fontSize: "12.5px",
    borderTop: "1px solid var(--border)",
  },
});

export class NoteEditor {
  private view: EditorView;
  private vimCompartment = new Compartment();
  private lineNumCompartment = new Compartment();
  private livePreviewCompartment = new Compartment();
  private livePreviewExtensions: ReturnType<typeof createLivePreviewExtensions>;
  private sourceWikilinkExtension: Extension;
  private livePreviewEnabled: boolean;
  private anchorHighlightTimer: number | null = null;
  private suppressChange = false;

  constructor(private opts: NoteEditorOptions) {
    this.livePreviewEnabled = Boolean(opts.livePreview);
    const resolveEditorWikilink = (wiki: ParsedWikilink): LinkResolution => {
      const currentPath = this.opts.getCurrentNotePath?.() ?? "";
      const resolve = createWikilinkResolver(
        currentPath,
        this.opts.getFiles(),
        this.opts.getCurrentLinks?.() ?? [],
        this.opts.getAssetPaths?.() ?? [],
      );
      return resolveParsedWikilink(wiki, resolve, currentPath);
    };

    const activateLink = (docLink: DocEditorLink): void => {
      if (docLink.link.kind === "url") {
        openExternalUrl(docLink.link.url);
      } else {
        this.opts.onWikilinkClick(docLink.link.wikilink);
      }
    };

    const dismissClickTooltip = (): void => {
      this.view.dispatch({ effects: setActiveLinkEffect.of(null) });
    };

    const clickLinkField = StateField.define<DocEditorLink | null>({
      create: () => null,
      update(value, tr) {
        if (tr.docChanged) return null;
        for (const e of tr.effects) {
          if (e.is(setActiveLinkEffect)) return e.value;
        }
        if (value && tr.selection) {
          const sel = tr.state.selection.main;
          if (!sel.empty || sel.head < value.from || sel.head > value.to) {
            return null;
          }
        }
        return value;
      },
      provide: (field) =>
        showTooltip.compute([field], (state) => {
          const active = state.field(field);
          if (!active) return null;
          return buildLinkTooltip(
            active,
            resolveEditorWikilink,
            this.opts.onWikilinkClick,
            dismissClickTooltip,
          );
        }),
    });

    const linkHoverTooltip = hoverTooltip(
      (view, pos) => {
        const found = findLinkAtDocPos(view.state, pos);
        if (!found) return null;
        const clicked = view.state.field(clickLinkField);
        if (clicked && clicked.from === found.from && clicked.to === found.to) {
          return null;
        }
        return buildLinkTooltip(
          found,
          resolveEditorWikilink,
          this.opts.onWikilinkClick,
          dismissClickTooltip,
        );
      },
      { hoverTime: 160, hideOnChange: true },
    );

    const modPointerPlugin = ViewPlugin.fromClass(
      class {
        private lastCoords: { x: number; y: number } | null = null;
        private modHeld = false;
        private readonly onKeyDown: (e: KeyboardEvent) => void;
        private readonly onKeyUp: (e: KeyboardEvent) => void;
        private readonly onBlur: () => void;
        private readonly onMouseMove: (e: MouseEvent) => void;
        private readonly onMouseLeave: () => void;

        constructor(private view: EditorView) {
          this.onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Meta" || e.key === "Control") {
              this.modHeld = true;
              this.refreshCursor();
            }
          };
          this.onKeyUp = (e: KeyboardEvent) => {
            if (e.key === "Meta" || e.key === "Control") {
              this.modHeld = e.metaKey || e.ctrlKey;
              this.refreshCursor();
            }
          };
          this.onBlur = () => {
            this.modHeld = false;
            this.view.dom.classList.remove("cm-link-pointer");
          };
          this.onMouseMove = (e: MouseEvent) => {
            this.lastCoords = { x: e.clientX, y: e.clientY };
            this.modHeld = e.metaKey || e.ctrlKey;
            this.refreshCursor();
          };
          this.onMouseLeave = () => {
            this.lastCoords = null;
            this.view.dom.classList.remove("cm-link-pointer");
          };

          window.addEventListener("keydown", this.onKeyDown);
          window.addEventListener("keyup", this.onKeyUp);
          window.addEventListener("blur", this.onBlur);
          view.dom.addEventListener("mousemove", this.onMouseMove);
          view.dom.addEventListener("mouseleave", this.onMouseLeave);
        }

        update(_update: ViewUpdate): void {
          if (this.modHeld) this.refreshCursor();
        }

        private refreshCursor(): void {
          if (!this.modHeld || !this.lastCoords) {
            this.view.dom.classList.remove("cm-link-pointer");
            return;
          }
          const pos = this.view.posAtCoords(this.lastCoords);
          const onLink = pos !== null && findLinkAtDocPos(this.view.state, pos) !== null;
          this.view.dom.classList.toggle("cm-link-pointer", onLink);
        }

        destroy(): void {
          window.removeEventListener("keydown", this.onKeyDown);
          window.removeEventListener("keyup", this.onKeyUp);
          window.removeEventListener("blur", this.onBlur);
          this.view.dom.removeEventListener("mousemove", this.onMouseMove);
          this.view.dom.removeEventListener("mouseleave", this.onMouseLeave);
        }
      },
    );

    const wikilinkSource = (context: CompletionContext): CompletionResult | null => {
      const match = context.matchBefore(/\[\[[^\]\n]*$/);
      if (!match) return null;

      const query = match.text.slice(2).toLowerCase();
      const files = this.opts.getFiles();
      const basenameCounts = new Map<string, number>();
      for (const f of files) {
        const key = f.basename.toLowerCase();
        basenameCounts.set(key, (basenameCounts.get(key) ?? 0) + 1);
      }

      const afterCursor = context.state.sliceDoc(context.pos, context.pos + 2);
      const hasClosing = afterCursor === "]]";

      const options: Completion[] = [];
      for (const f of files) {
        const haystack = [f.basename, f.path, ...(f.aliases ?? [])].join(" ").toLowerCase();
        if (query && !haystack.includes(query)) continue;

        const isAmbiguous = (basenameCounts.get(f.basename.toLowerCase()) ?? 0) > 1;
        const targetText = isAmbiguous ? f.path.replace(/\.md$/i, "") : f.basename;
        const folder = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";

        options.push({
          label: f.basename,
          detail: folder || undefined,
          type: "text",
          apply(view, _completion, from, to) {
            const insert = hasClosing ? targetText : `${targetText}]]`;
            const cursorPos = hasClosing ? from + targetText.length + 2 : from + insert.length;
            view.dispatch({
              changes: { from, to, insert },
              selection: { anchor: cursorPos },
            });
          },
        });
      }

      return {
        from: match.from + 2,
        options: options.slice(0, 60),
        filter: false,
      };
    };

    this.livePreviewExtensions = createLivePreviewExtensions({
      getFiles: opts.getFiles,
      getCurrentLinks: opts.getCurrentLinks,
      getCurrentNotePath: opts.getCurrentNotePath,
      getAssetPaths: opts.getAssetPaths,
      onWikilinkClick: opts.onWikilinkClick,
      onExternalUrlClick: (url) => openExternalUrl(url),
      onTagClick: opts.onTagClick,
      onSaveShortcut: opts.onSaveShortcut,
    });

    this.sourceWikilinkExtension = createSourceWikilinkExtension({
      getFiles: opts.getFiles,
      getCurrentLinks: opts.getCurrentLinks,
      getCurrentNotePath: opts.getCurrentNotePath,
      getAssetPaths: opts.getAssetPaths,
    });

    const state = EditorState.create({
      doc: "",
      extensions: [
        this.vimCompartment.of(opts.vimMode ? vim() : []),
        this.lineNumCompartment.of(opts.showLineNumber ? [lineNumbers(), highlightActiveLineGutter()] : []),
        this.livePreviewCompartment.of(
          opts.livePreview ? this.livePreviewExtensions : this.sourceWikilinkExtension,
        ),
        history(),
        drawSelection(),
        dropCursor(),
        indentOnInput(),
        bracketMatching(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        EditorView.lineWrapping,
        anchorHighlightField,
        placeholder("Start writing…"),
        markdown({ base: markdownLanguage, codeLanguages: languages }),
        syntaxHighlighting(vaultHighlightStyle),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        clickLinkField,
        linkHoverTooltip,
        modPointerPlugin,
        autocompletion({
          override: [wikilinkSource],
          icons: false,
          activateOnTyping: true,
        }),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              this.opts.onSaveShortcut();
              return true;
            },
          },
          {
            key: "Escape",
            run: (view) => {
              if (view.state.field(clickLinkField)) {
                view.dispatch({ effects: setActiveLinkEffect.of(null) });
                return false;
              }
              return false;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
          ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !this.suppressChange) {
            this.opts.onChange(update.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
          mousedown: (event, view) => {
            const isDirectOpen =
              ((event.metaKey || event.ctrlKey) && event.button === 0) || event.button === 1;
            if (!isDirectOpen) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos === null) return false;
            const found = findLinkAtDocPos(view.state, pos);
            if (!found) return false;
            event.preventDefault();
            view.dispatch({ effects: setActiveLinkEffect.of(null) });
            activateLink(found);
            return true;
          },
          click: (event, view) => {
            if (event.metaKey || event.ctrlKey || event.button !== 0) return false;
            if (!view.state.selection.main.empty) return false;
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
            const found = pos !== null ? findLinkAtDocPos(view.state, pos) : null;
            view.dispatch({ effects: setActiveLinkEffect.of(found) });
            return false;
          },
          paste: (event, view) => {
            const items = event.clipboardData?.items;
            if (!items) return false;
            for (const item of Array.from(items)) {
              if (item.kind === "file" && item.type.startsWith("image/")) {
                const file = item.getAsFile();
                if (!file) continue;
                event.preventDefault();
                this.opts.onImagePaste(file, (snippet: string) => {
                  const sel = view.state.selection.main;
                  view.dispatch({
                    changes: { from: sel.from, to: sel.to, insert: snippet },
                    selection: { anchor: sel.from + snippet.length },
                  });
                  view.focus();
                });
                return true;
              }
            }
            return false;
          },
        }),
        editorBaseTheme,
      ],
    });

    this.view = new EditorView({ state, parent: opts.parent });
  }

  getContent(): string {
    return this.view.state.doc.toString();
  }

  setContent(content: string): void {
    this.suppressChange = true;
    try {
      const anchor = this.livePreviewEnabled ? initialCursorAfterFrontmatter(content) : 0;
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: content },
        selection: { anchor },
        effects: [
          setActiveLinkEffect.of(null),
          setFrontmatterCollapsedEffect.of(false),
          refreshLinksEffect.of(undefined),
        ],
        scrollIntoView: true,
      });
    } finally {
      this.suppressChange = false;
    }
  }

  /** Replaces document content while preserving cursor position as closely as possible. */
  replaceContentPreservingCursor(content: string): void {
    const prevAnchor = this.view.state.selection.main.anchor;
    const nextAnchor = Math.min(prevAnchor, content.length);
    this.suppressChange = true;
    try {
      this.view.dispatch({
        changes: { from: 0, to: this.view.state.doc.length, insert: content },
        selection: { anchor: nextAnchor },
      });
    } finally {
      this.suppressChange = false;
    }
  }

  setVimMode(enabled: boolean): void {
    this.view.dispatch({
      effects: this.vimCompartment.reconfigure(enabled ? vim() : []),
    });
  }

  setLineNumbers(enabled: boolean): void {
    this.view.dispatch({
      effects: this.lineNumCompartment.reconfigure(
        enabled ? [lineNumbers(), highlightActiveLineGutter()] : [],
      ),
    });
  }

  setLivePreview(enabled: boolean): void {
    this.livePreviewEnabled = enabled;
    this.flushTableEdits();
    const sel = this.view.state.selection.main;
    const anchor =
      enabled && sel.empty && sel.anchor === 0
        ? initialCursorAfterFrontmatter(this.view.state.doc.toString())
        : 0;
    this.view.dispatch({
      effects: this.livePreviewCompartment.reconfigure(
        enabled ? this.livePreviewExtensions : this.sourceWikilinkExtension,
      ),
      ...(anchor > 0 ? { selection: { anchor } } : {}),
    });
  }

  /** Re-evaluates resolved vs unresolved wikilink decorations against the latest vault file list. */
  refreshLinks(): void {
    this.view.dispatch({
      effects: [refreshLinksEffect.of(undefined), setActiveLinkEffect.of(null)],
    });
  }

  flushTableEdits(): void {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      (active.classList.contains("cm-table-cell") || active.classList.contains("cm-lp-fm-input")) &&
      this.view.dom.contains(active)
    ) {
      active.blur();
    }
  }

  scrollToLine(lineNumber: number, opts: { highlight?: boolean } = {}): void {
    const total = this.view.state.doc.lines;
    const clamped = Math.max(1, Math.min(lineNumber, total));
    const line = this.view.state.doc.line(clamped);
    const effects: StateEffect<unknown>[] = [EditorView.scrollIntoView(line.from, { y: "center" })];
    if (opts.highlight !== false) {
      effects.push(setAnchorHighlightEffect.of(clamped));
      if (this.anchorHighlightTimer !== null) window.clearTimeout(this.anchorHighlightTimer);
      this.anchorHighlightTimer = window.setTimeout(() => {
        this.anchorHighlightTimer = null;
        this.view.dispatch({ effects: setAnchorHighlightEffect.of(null) });
      }, 1600);
    }
    this.view.dispatch({
      selection: { anchor: line.from },
      effects,
    });
    this.view.focus();
  }

  hasFocus(): boolean {
    return (
      this.view.hasFocus ||
      (document.activeElement !== null && this.view.dom.contains(document.activeElement))
    );
  }

  focus(): void {
    this.view.focus();
  }

  destroy(): void {
    if (this.anchorHighlightTimer !== null) {
      window.clearTimeout(this.anchorHighlightTimer);
      this.anchorHighlightTimer = null;
    }
    this.view.destroy();
  }
}
