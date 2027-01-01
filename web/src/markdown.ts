import DOMPurify from "dompurify";
import { Marked, type RendererObject, type TokenizerAndRendererExtension, type Tokens } from "marked";
import { assetUrl } from "./api";
import type { FileEntry, NoteLink } from "./types";

export interface LinkResolution {
  resolved: boolean;
  path?: string;
}

export type WikilinkResolver = (target: string, isEmbed?: boolean) => LinkResolution;

export interface RenderOptions {
  /** Resolves a wikilink or embed target synchronously using known vault files / note links. */
  resolveLink?: WikilinkResolver;
}

const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".avif",
]);

const CALLOUT_KIND_MAP: Record<string, string> = {
  note: "note",
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  info: "info",
  todo: "info",
  tip: "tip",
  hint: "tip",
  important: "tip",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  caution: "warning",
  attention: "warning",
  failure: "danger",
  fail: "danger",
  missing: "danger",
  danger: "danger",
  error: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  cite: "quote",
};

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function getExtension(path: string): string {
  const clean = path.split("?")[0].split("#")[0];
  const dot = clean.lastIndexOf(".");
  if (dot <= clean.lastIndexOf("/")) return "";
  return clean.slice(dot).toLowerCase();
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXTS.has(getExtension(path));
}

export function isPdfPath(path: string): boolean {
  return getExtension(path) === ".pdf";
}

export interface ParsedWikilink {
  embed: boolean;
  target: string;
  heading: string;
  alias: string;
  raw: string;
}

export function parseWikilinkInner(inner: string, embed: boolean, raw: string): ParsedWikilink {
  // Support escaped pipe \| used inside GFM tables as well as plain | (with optional spaces around |)
  let targetAndHeading = inner;
  let alias = "";
  const pipeMatch = inner.match(/\\?\|/);
  if (pipeMatch && pipeMatch.index !== undefined) {
    targetAndHeading = inner.slice(0, pipeMatch.index);
    alias = inner.slice(pipeMatch.index + pipeMatch[0].length).trim();
  }

  let target = targetAndHeading;
  let heading = "";
  const hashIdx = targetAndHeading.indexOf("#");
  if (hashIdx !== -1) {
    target = targetAndHeading.slice(0, hashIdx);
    heading = targetAndHeading.slice(hashIdx + 1).trim();
  }

  return {
    embed,
    target: target.trim(),
    heading,
    alias,
    raw,
  };
}

function dirOfPath(p: string): string {
  const idx = p.lastIndexOf("/");
  return idx === -1 ? "" : p.slice(0, idx);
}

function resolveRelativeTarget(fromDir: string, target: string): string | null {
  const parts = fromDir ? fromDir.split("/") : [];
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length > 0 ? parts.join("/") : null;
}

/**
 * Creates a synchronous wikilink/embed resolver mirroring Obsidian & the Go backend's
 * shortest-path + relative + ancestor sub-vault resolution rules.
 */
export function createWikilinkResolver(
  currentPath: string,
  files: FileEntry[],
  links: NoteLink[] = [],
  assetPaths: string[] = [],
): WikilinkResolver {
  const mdPathSet = new Set<string>();
  const assetPathSet = new Set<string>();
  const allPaths: string[] = [];
  const seenPaths = new Set<string>();

  for (const f of files) {
    const lower = f.path.toLowerCase();
    mdPathSet.add(lower);
    if (!seenPaths.has(lower)) {
      seenPaths.add(lower);
      allPaths.push(f.path);
    }
  }
  for (const p of assetPaths) {
    const lower = p.toLowerCase();
    assetPathSet.add(lower);
    if (!seenPaths.has(lower)) {
      seenPaths.add(lower);
      allPaths.push(p);
    }
  }

  const linkMap = new Map<string, string>();
  for (const l of links) {
    if (!l.target || !l.resolvedPath) continue;
    const rpLower = l.resolvedPath.toLowerCase();
    const isMd = rpLower.endsWith(".md");
    // Drop stale resolvedPath entries if the live vault list no longer contains that file.
    if (isMd && files.length > 0 && !mdPathSet.has(rpLower)) continue;
    if (!isMd && assetPaths.length > 0 && !assetPathSet.has(rpLower)) continue;
    linkMap.set(l.target.trim().toLowerCase(), l.resolvedPath);
  }

  const byPath = new Map<string, string>();
  const byBasename = new Map<string, { path: string; depth: number }>();
  const lowerEntries: Array<{ lower: string; lowerNoMd: string; path: string }> = [];

  for (const p of allPaths) {
    const lower = p.toLowerCase();
    const isMd = lower.endsWith(".md");
    const lowerNoMd = isMd ? lower.slice(0, -3) : lower;

    if (!byPath.has(lower)) byPath.set(lower, p);
    if (isMd && !byPath.has(lowerNoMd)) byPath.set(lowerNoMd, p);

    const depth = (p.match(/\//g) ?? []).length;
    const slashIdx = lower.lastIndexOf("/");
    const baseLower = slashIdx === -1 ? lower : lower.slice(slashIdx + 1);
    const baseNoMd = isMd ? baseLower.slice(0, -3) : baseLower;

    const recordBase = (key: string) => {
      const prev = byBasename.get(key);
      if (!prev || depth < prev.depth || (depth === prev.depth && lower < prev.path.toLowerCase())) {
        byBasename.set(key, { path: p, depth });
      }
    };
    recordBase(baseLower);
    if (isMd) recordBase(baseNoMd);

    lowerEntries.push({ lower, lowerNoMd, path: p });
  }

  const currentDir = dirOfPath(currentPath);
  const ancestorPrefixes: string[] = [];
  if (currentDir) {
    const parts = currentDir.split("/");
    for (let i = parts.length; i >= 1; i--) {
      ancestorPrefixes.push(parts.slice(0, i).join("/").toLowerCase());
    }
  }

  return (rawTarget: string): LinkResolution => {
    let target = rawTarget.trim();
    const pipeIdx = target.indexOf("|");
    if (pipeIdx !== -1) target = target.slice(0, pipeIdx).trim();
    const hashIdx = target.indexOf("#");
    if (hashIdx !== -1) target = target.slice(0, hashIdx).trim();
    target = target.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!target) return { resolved: false };

    const lower = target.toLowerCase();

    if (target.startsWith("./") || target.startsWith("../")) {
      const joined = resolveRelativeTarget(currentDir, target);
      if (!joined) return { resolved: false };
      const rel = byPath.get(joined.toLowerCase());
      return rel ? { resolved: true, path: rel } : { resolved: false };
    }

    const fromLinks = linkMap.get(lower);
    if (fromLinks) return { resolved: true, path: fromLinks };

    if (target.includes("/")) {
      const direct = byPath.get(lower);
      if (direct) return { resolved: true, path: direct };

      for (const prefix of ancestorPrefixes) {
        const rel = byPath.get(`${prefix}/${lower}`);
        if (rel) return { resolved: true, path: rel };
      }

      const suffix = `/${lower}`;
      for (const entry of lowerEntries) {
        if (entry.lower.endsWith(suffix) || entry.lowerNoMd.endsWith(suffix)) {
          return { resolved: true, path: entry.path };
        }
      }
      return { resolved: false };
    }

    // Target without '/': prefer same folder -> vault root -> ancestor folders -> global basename.
    if (ancestorPrefixes.length > 0) {
      const sameDir = byPath.get(`${ancestorPrefixes[0]}/${lower}`);
      if (sameDir) return { resolved: true, path: sameDir };
    }
    const atRoot = byPath.get(lower);
    if (atRoot) return { resolved: true, path: atRoot };

    for (let i = 1; i < ancestorPrefixes.length; i++) {
      const ancMatch = byPath.get(`${ancestorPrefixes[i]}/${lower}`);
      if (ancMatch) return { resolved: true, path: ancMatch };
    }

    const byBase = byBasename.get(lower);
    if (byBase) return { resolved: true, path: byBase.path };

    return { resolved: false };
  };
}

/**
 * Resolves a parsed wikilink, treating same-note heading links ([[#Heading]]) as resolved.
 */
export function resolveParsedWikilink(
  link: Pick<ParsedWikilink, "target" | "heading" | "embed">,
  resolve: WikilinkResolver,
  currentPath = "",
): LinkResolution {
  if (!link.target) {
    return link.heading ? { resolved: true, path: currentPath || undefined } : { resolved: false };
  }
  return resolve(link.target, link.embed);
}

export function extractExcalidrawTextPreview(content: string): string[] {
  const match = content.match(
    /(?:^|\r?\n)#{1,2}[ \t]+Text Elements[ \t]*\r?\n([\s\S]*?)(?=\r?\n#{1,2}[ \t]+|\r?\n%%|$)/,
  );
  if (!match) return [];
  return match[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/\s*\^[a-zA-Z0-9_-]+\s*$/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("%%"))
    .slice(0, 20);
}

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, "");
}

/**
 * Strips Obsidian %%...%% comments (single-line or multi-line) while leaving
 * fenced code blocks and inline code spans completely untouched.
 */
export function stripComments(markdown: string): string {
  let out = "";
  let i = 0;
  const len = markdown.length;
  let atLineStart = true;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  while (i < len) {
    if (atLineStart) {
      const rest = markdown.slice(i);
      const fenceMatch = rest.match(/^(?:[ \t]*>[ \t]*)*[ \t]*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const lineEnd = markdown.indexOf("\n", i);
        const end = lineEnd === -1 ? len : lineEnd + 1;
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
          inFence = false;
          fenceChar = "";
          fenceLen = 0;
        }
        out += markdown.slice(i, end);
        i = end;
        atLineStart = true;
        continue;
      }
    }

    if (inFence) {
      const ch = markdown[i++];
      out += ch;
      atLineStart = ch === "\n";
      continue;
    }

    // Inline code span: preserve matching backtick runs verbatim
    if (markdown[i] === "`") {
      let ticks = 0;
      while (i + ticks < len && markdown[i + ticks] === "`") ticks++;
      const delimiter = "`".repeat(ticks);
      const closeIdx = markdown.indexOf(delimiter, i + ticks);
      if (closeIdx !== -1) {
        const end = closeIdx + ticks;
        const segment = markdown.slice(i, end);
        out += segment;
        i = end;
        atLineStart = segment.endsWith("\n");
        continue;
      }
      out += delimiter;
      i += ticks;
      atLineStart = false;
      continue;
    }

    // Obsidian %%...%% comment
    if (markdown[i] === "%" && markdown[i + 1] === "%") {
      const closeIdx = markdown.indexOf("%%", i + 2);
      if (closeIdx !== -1) {
        let next = closeIdx + 2;
        // If the comment occupied whole line(s), consume trailing newline cleanly
        if (atLineStart) {
          while (next < len && (markdown[next] === " " || markdown[next] === "\t")) next++;
          if (markdown[next] === "\r" && markdown[next + 1] === "\n") next += 2;
          else if (markdown[next] === "\n") next += 1;
        }
        i = next;
        continue;
      }
    }

    const ch = markdown[i++];
    out += ch;
    atLineStart = ch === "\n";
  }

  return out;
}

function parseEmbedModifier(alias: string): { width?: string; height?: string; align?: string } {
  const trimmed = alias.trim();
  if (!trimmed) return {};
  const lower = trimmed.toLowerCase();
  if (lower === "center" || lower === "left" || lower === "right") {
    return { align: lower };
  }
  const m = trimmed.match(/^(\d+)(?:x(\d+))?$/);
  if (!m) return {};
  return { width: m[1], height: m[2] };
}

function capitalize(str: string): string {
  if (!str) return "";
  return str.charAt(0).toUpperCase() + str.slice(1);
}

let purifyHookInstalled = false;

function sanitizeHtml(dirty: string): string {
  if (!purifyHookInstalled) {
    DOMPurify.addHook("uponSanitizeElement", (node) => {
      if (node.nodeName === "INPUT") {
        const el = node as HTMLInputElement;
        if (el.getAttribute("type")?.toLowerCase() !== "checkbox") {
          el.parentNode?.removeChild(el);
        }
      }
    });
    purifyHookInstalled = true;
  }

  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { html: true },
    ADD_TAGS: ["mark", "details", "summary", "input"],
    ADD_ATTR: [
      "class",
      "type",
      "checked",
      "open",
      "loading",
      "width",
      "height",
      "target",
      "rel",
      "data-wikilink-target",
      "data-wikilink-heading",
      "data-resolved-path",
      "data-embed-target",
      "data-embed-heading",
      "data-embed-path",
      "data-needs-resolve",
      "data-tag",
      "data-task-index",
      "data-task",
      "data-callout",
      "data-heading",
      "data-block-id",
    ],
    ADD_URI_SAFE_ATTR: ["type", "checked", "open", "target", "rel", "width", "height", "loading"],
    FORBID_TAGS: [
      "script",
      "style",
      "iframe",
      "object",
      "embed",
      "form",
      "svg",
      "math",
      "textarea",
      "select",
      "button",
    ],
    FORBID_ATTR: ["style", "srcdoc", "formaction"],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/api\/asset\?|#)/i,
  });
}

function createMarkedInstance(options: RenderOptions): Marked {
  let taskIndex = 0;
  const marked = new Marked({ gfm: true, breaks: false });

  const highlight: TokenizerAndRendererExtension = {
    name: "ofmHighlight",
    level: "inline",
    start(src) {
      return src.indexOf("==");
    },
    tokenizer(src) {
      const m = src.match(/^==(?!=)((?:\\=|[^=\n]|=(?!=))+?)==/);
      if (!m) return undefined;
      return {
        type: "ofmHighlight",
        raw: m[0],
        tokens: this.lexer.inlineTokens(m[1]),
      };
    },
    renderer(token) {
      return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
    },
  };

  const wikilink: TokenizerAndRendererExtension = {
    name: "ofmWikilink",
    level: "inline",
    start(src) {
      const m = src.match(/!?\[\[/);
      return m?.index;
    },
    tokenizer(src) {
      const m = src.match(/^(!)?\[\[([^\r\n\]]+?)\]\]/);
      if (!m) return undefined;
      const parsed = parseWikilinkInner(m[2], Boolean(m[1]), m[0]);
      return {
        type: "ofmWikilink",
        ...parsed,
      };
    },
    renderer(token) {
      const parsed = token as unknown as ParsedWikilink;
      const resolution = options.resolveLink
        ? options.resolveLink(parsed.target, parsed.embed)
        : { resolved: false };
      const resolvedPath = resolution.path ?? "";

      if (parsed.embed) {
        const candidatePath = resolvedPath || parsed.target;
        if (isImagePath(candidatePath)) {
          const { width, height, align } = parseEmbedModifier(parsed.alias);
          const alt = parsed.alias && !width && !align ? parsed.alias : parsed.target;
          const srcAttr = resolvedPath ? ` src="${escapeHtml(assetUrl(resolvedPath))}"` : "";
          const needsResolve = resolvedPath ? "" : ' data-needs-resolve="1"';
          const widthAttr = width ? ` width="${escapeHtml(width)}"` : "";
          const heightAttr = height ? ` height="${escapeHtml(height)}"` : "";
          const alignClass = align ? ` align-${align}` : "";
          return `<span class="internal-embed media-embed${alignClass}" data-embed-target="${escapeHtml(parsed.target)}" data-embed-path="${escapeHtml(resolvedPath)}"${needsResolve}><img${srcAttr} alt="${escapeHtml(alt)}"${widthAttr}${heightAttr} loading="lazy" /></span>`;
        }

        if (isPdfPath(candidatePath)) {
          const href = resolvedPath ? assetUrl(resolvedPath) : "#";
          const label = parsed.alias || parsed.target;
          return `<a class="internal-embed pdf-embed" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" data-embed-target="${escapeHtml(parsed.target)}" data-embed-path="${escapeHtml(resolvedPath)}"${resolvedPath ? "" : ' data-needs-resolve="1"'}>PDF: ${escapeHtml(label)}</a>`;
        }

        const { width, align } = parseEmbedModifier(parsed.alias);
        const displayAlias = width || align ? "" : parsed.alias;
        const title = displayAlias || parsed.target || parsed.heading;
        const headingSuffix = parsed.heading && !displayAlias && parsed.target ? ` › ${parsed.heading}` : "";
        const unresolvedClass = resolution.resolved ? "" : " is-unresolved";
        const alignClass = align ? ` align-${align}` : "";
        return `<div class="internal-embed note-embed${unresolvedClass}${alignClass}" data-embed-target="${escapeHtml(parsed.target)}" data-embed-heading="${escapeHtml(parsed.heading)}" data-resolved-path="${escapeHtml(resolvedPath)}"><div class="note-embed-title">${escapeHtml(title + headingSuffix)}</div><div class="note-embed-body"></div></div>`;
      }

      const label =
        parsed.alias ||
        (parsed.heading
          ? parsed.target
            ? `${parsed.target} › ${parsed.heading}`
            : parsed.heading
          : parsed.target);
      // Same-note heading link [[#Heading]] is always resolved
      const isResolved = resolution.resolved || (!parsed.target && Boolean(parsed.heading));
      const unresolvedClass = isResolved ? "" : " is-unresolved";
      const linkTitle = isResolved
        ? resolvedPath || label
        : `${parsed.target || label} — not created yet (click to create)`;
      return `<a class="internal-link${unresolvedClass}" href="#" title="${escapeHtml(linkTitle)}" data-wikilink-target="${escapeHtml(parsed.target)}" data-wikilink-heading="${escapeHtml(parsed.heading)}" data-resolved-path="${escapeHtml(resolvedPath)}">${escapeHtml(label)}</a>`;
    },
  };

  const inlineTag: TokenizerAndRendererExtension = {
    name: "ofmTag",
    level: "inline",
    start(src) {
      const m = src.match(/(?:^|[\s(])#(?=[A-Za-z0-9_/-])/);
      if (!m || m.index === undefined) return undefined;
      return m[0].startsWith("#") ? m.index : m.index + 1;
    },
    tokenizer(src, tokens) {
      if (tokens.length > 0) {
        const prev = tokens[tokens.length - 1];
        if (prev.raw && !/[\s(]$/.test(prev.raw)) {
          return undefined;
        }
      }
      const m = src.match(/^#((?:[A-Za-z_][A-Za-z0-9_/-]*|[0-9]+[A-Za-z_-][A-Za-z0-9_/-]*))/);
      if (!m) return undefined;
      const tag = m[1].replace(/\/+$/, "");
      if (!tag) return undefined;
      return {
        type: "ofmTag",
        raw: `#${tag}`,
        tag,
      };
    },
    renderer(token) {
      const tag = (token as unknown as { tag: string }).tag;
      return `<a class="tag" href="#" data-tag="${escapeHtml(tag)}">#${escapeHtml(tag)}</a>`;
    },
  };

  const blockId: TokenizerAndRendererExtension = {
    name: "ofmBlockId",
    level: "inline",
    start(src) {
      const m = src.match(/(?:^|[ \t])\^[A-Za-z0-9-]+(?=[ \t]*(?:\r?\n|$))/);
      return m?.index;
    },
    tokenizer(src) {
      const m = src.match(/^([ \t]*)\^([A-Za-z0-9-]+)(?=[ \t]*(?:\r?\n|$))/);
      if (!m) return undefined;
      return {
        type: "ofmBlockId",
        raw: m[0],
        blockId: m[2],
      };
    },
    renderer(token) {
      const id = String(token.blockId ?? "");
      return `<span class="block-id-anchor" data-block-id="${escapeHtml(id)}"></span>`;
    },
  };

  const renderer: RendererObject = {
    heading({ tokens, depth, text }) {
      const inner = this.parser.parseInline(tokens);
      const plain = normalizeHeadingAnchor(text);
      return `<h${depth} data-heading="${escapeHtml(plain)}">${inner}</h${depth}>\n`;
    },

    listitem(item: Tokens.ListItem) {
      let body = "";
      if (item.task) {
        const idx = taskIndex++;
        const checkedAttr = item.checked ? " checked" : "";
        const checkboxHtml = `<input type="checkbox" class="task-list-item-checkbox" data-task-index="${idx}"${checkedAttr} />`;
        if (item.loose) {
          const first = item.tokens[0];
          if (first && first.type === "paragraph") {
            const paraHtml = this.parser.parseInline(first.tokens ?? []);
            const restHtml = this.parser.parse(item.tokens.slice(1));
            body = `<p>${checkboxHtml} ${paraHtml}</p>\n${restHtml}`;
          } else {
            body = `${checkboxHtml} ${this.parser.parse(item.tokens)}`;
          }
        } else {
          body = `${checkboxHtml} ${this.parser.parse(item.tokens)}`;
        }
        const taskState = item.checked ? "x" : " ";
        return `<li class="task-list-item" data-task="${taskState}">${body}</li>\n`;
      }

      body = this.parser.parse(item.tokens);
      return `<li>${body}</li>\n`;
    },

    blockquote({ tokens }) {
      const first = tokens[0];
      if (first && first.type === "paragraph") {
        const match = first.text.match(
          /^\[!([a-zA-Z0-9_-]+)\]([+-])?(?:[ \t]+([^\r\n]*))?(?:\r?\n([\s\S]*))?$/,
        );
        if (match) {
          const rawType = match[1].toLowerCase();
          const fold = match[2];
          const titleRaw = (match[3] ?? "").trim();
          const restOfFirst = match[4] ?? "";
          const kind = CALLOUT_KIND_MAP[rawType] ?? "note";

          const titleHtml = titleRaw
            ? this.parser.parseInline(marked.Lexer.lexInline(titleRaw))
            : escapeHtml(capitalize(rawType));

          let bodyHtml = "";
          if (restOfFirst.trim().length > 0) {
            bodyHtml += this.parser.parse(marked.lexer(restOfFirst));
          }
          if (tokens.length > 1) {
            bodyHtml += this.parser.parse(tokens.slice(1));
          }

          const contentBlock = bodyHtml ? `<div class="callout-content">${bodyHtml}</div>` : "";
          if (fold === "+" || fold === "-") {
            const openAttr = fold === "+" ? " open" : "";
            return `<details class="callout callout-${kind}" data-callout="${escapeHtml(rawType)}"${openAttr}><summary class="callout-title"><span class="callout-icon" aria-hidden="true"></span><span class="callout-title-inner">${titleHtml}</span></summary>${contentBlock}</details>\n`;
          }
          return `<div class="callout callout-${kind}" data-callout="${escapeHtml(rawType)}"><div class="callout-title"><span class="callout-icon" aria-hidden="true"></span><span class="callout-title-inner">${titleHtml}</span></div>${contentBlock}</div>\n`;
        }
      }
      return `<blockquote>\n${this.parser.parse(tokens)}</blockquote>\n`;
    },

    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      const isExternal = /^https?:\/\//i.test(href);
      const extAttrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<a href="${escapeHtml(href)}"${titleAttr}${extAttrs}>${inner}</a>`;
    },
  };

  marked.use({
    extensions: [highlight, wikilink, inlineTag, blockId],
    renderer,
  });

  return marked;
}

export function normalizeHeadingAnchor(raw: string): string {
  return raw
    .replace(/[ \t]+\^[A-Za-z0-9-]+[ \t]*$/, "")
    .replace(/[*_~`==]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Finds the 1-based line number in raw markdown for either an Obsidian block ID (`^block-id`)
 * or an ATX heading anchor (`Heading Text`), skipping YAML frontmatter and fenced code blocks.
 */
export function findAnchorLineInMarkdown(markdown: string, anchor: string): number | null {
  const trimmedAnchor = anchor.trim();
  if (!trimmedAnchor) return null;

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let startIdx = 0;
  if (lines.length >= 2 && /^\uFEFF?---[ \t]*$/.test(lines[0])) {
    for (let i = 1; i < lines.length; i++) {
      if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) {
        startIdx = i + 1;
        break;
      }
    }
  }

  const isBlock = trimmedAnchor.startsWith("^");
  const wantedBlock = isBlock ? trimmedAnchor.slice(1).trim().toLowerCase() : "";
  const wantedHeading = isBlock ? "" : normalizeHeadingAnchor(trimmedAnchor);
  if (isBlock && !wantedBlock) return null;
  if (!isBlock && !wantedHeading) return null;

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let partialMatch: number | null = null;

  for (let i = startIdx; i < lines.length; i++) {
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
      continue;
    }
    if (inFence) continue;

    if (isBlock) {
      const m = line.match(/(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/);
      if (m && m[1].toLowerCase() === wantedBlock) {
        return i + 1;
      }
    } else {
      const m = line.match(/^[ ]{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/);
      if (m) {
        const norm = normalizeHeadingAnchor(m[1]);
        if (norm === wantedHeading) {
          return i + 1;
        }
        if (partialMatch === null && norm.includes(wantedHeading)) {
          partialMatch = i + 1;
        }
      }
    }
  }

  return partialMatch;
}

export function renderMarkdown(markdown: string, options: RenderOptions = {}): string {
  const cleaned = stripComments(stripFrontmatter(markdown));
  const marked = createMarkedInstance(options);
  const rawHtml = marked.parse(cleaned, { async: false });
  return sanitizeHtml(rawHtml);
}

/**
 * Toggles the Nth GFM task list checkbox (0-indexed) in raw markdown,
 * skipping YAML frontmatter and fenced code blocks, and preserving CRLF/LF line endings.
 */
export function toggleTaskCheckbox(markdown: string, targetIndex: number): string {
  if (targetIndex < 0) return markdown;

  const lines = markdown.split(/(\r?\n)/);
  let i = 0;

  // Skip YAML frontmatter if present at start of document
  if (lines.length > 0 && /^---[ \t]*$/.test(lines[0])) {
    let j = 2;
    while (j < lines.length) {
      if (/^---[ \t]*$/.test(lines[j])) {
        i = j + 2;
        break;
      }
      j += 2;
    }
  }

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let seen = 0;

  for (; i < lines.length; i += 2) {
    const line = lines[i];
    const fenceMatch = line.match(/^(?:\s*>\s*)*\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        continue;
      }
    }
    if (inFence) continue;

    const taskMatch = line.match(/^((?:\s*>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$).*)/);
    if (taskMatch) {
      if (seen === targetIndex) {
        const nextCheck = taskMatch[2] === " " ? "x" : " ";
        lines[i] = `${taskMatch[1]}${nextCheck}${taskMatch[3]}`;
        return lines.join("");
      }
      seen++;
    }
  }

  return markdown;
}
