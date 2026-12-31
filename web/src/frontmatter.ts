import type { EditorState } from "@codemirror/state";

export type FrontmatterValue =
  | { kind: "empty" }
  | { kind: "boolean"; value: boolean }
  | { kind: "scalar"; value: string }
  | { kind: "list"; items: string[] };

export type FrontmatterFieldStyle =
  | "empty"
  | "inline-scalar"
  | "flow-list"
  | "block-list"
  | "block-scalar"
  | "nested";

export type NewPropertyType = "text" | "list" | "boolean" | "number" | "date";

export interface FrontmatterField {
  key: string;
  rawKey: string;
  value: FrontmatterValue;
  style: FrontmatterFieldStyle;
  lineFrom: number;
  lineTo: number;
  blockFrom: number;
  blockTo: number;
}

export interface FrontmatterRange {
  from: number;
  to: number;
  endLine: number;
  closeLineFrom: number;
  raw: string;
  fields: FrontmatterField[];
}

export interface DocChangeSpec {
  from: number;
  to: number;
  insert: string;
}

const LIST_PROPERTY_KEYS = new Set([
  "tags",
  "tag",
  "aliases",
  "alias",
  "cssclasses",
  "cssclass",
]);

const BOOLEAN_PROPERTY_KEYS = new Set([
  "private",
  "agent",
  "draft",
  "published",
  "publish",
]);

const DATE_PROPERTY_KEYS = new Set(["date", "created", "updated", "due"]);

export function isTagPropertyKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  return lower === "tags" || lower === "tag";
}

export function isListPropertyKey(key: string): boolean {
  return LIST_PROPERTY_KEYS.has(key.trim().toLowerCase());
}

export function isIsoDateScalar(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

export function inferNewPropertyType(key: string): NewPropertyType {
  const lower = key.trim().toLowerCase();
  if (LIST_PROPERTY_KEYS.has(lower)) return "list";
  if (BOOLEAN_PROPERTY_KEYS.has(lower)) return "boolean";
  if (DATE_PROPERTY_KEYS.has(lower)) return "date";
  return "text";
}

export function defaultBooleanForKey(key: string): boolean {
  return key.trim().toLowerCase() !== "agent";
}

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
    rawKey: string;
    lineFrom: number;
    lineTo: number;
    blockTo: number;
    mode: "unknown" | "list" | "block-scalar" | "nested";
    items: string[];
  } | null = null;

  const flushPending = () => {
    if (!pending) return;
    let value: FrontmatterValue;
    let style: FrontmatterFieldStyle;
    if (pending.mode === "list") {
      value =
        pending.items.length > 0
          ? { kind: "list", items: pending.items }
          : { kind: "empty" };
      style = "block-list";
    } else if (pending.mode === "block-scalar") {
      const text = pending.items.join(" ").trim();
      value = text ? { kind: "scalar", value: text } : { kind: "empty" };
      style = "block-scalar";
    } else if (pending.mode === "nested") {
      const text = pending.items.join(", ").trim();
      value = text ? { kind: "scalar", value: text } : { kind: "empty" };
      style = "nested";
    } else {
      value = { kind: "empty" };
      style = "empty";
    }
    fields.push({
      key: pending.key,
      rawKey: pending.rawKey,
      value,
      style,
      lineFrom: pending.lineFrom,
      lineTo: pending.lineTo,
      blockFrom: pending.lineFrom,
      blockTo: pending.blockTo,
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
        pending.blockTo = line.to;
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
        pending.blockTo = line.to;
        continue;
      }
      if (isIndented) {
        if (trimmed.startsWith("#")) {
          pending.blockTo = line.to;
          continue;
        }
        if (pending.mode === "unknown" || pending.mode === "nested") {
          pending.mode = "nested";
          pending.items.push(trimmed);
          pending.blockTo = line.to;
        }
        continue;
      }
    }

    if (isIndented) continue;
    flushPending();

    if (rawLine.startsWith("-")) continue;
    const colon = rawLine.indexOf(":");
    if (colon <= 0) continue;
    const rawKey = rawLine.slice(0, colon).trimEnd();
    const key = unquoteYamlScalar(rawKey);
    if (!key) continue;

    const valStr = rawLine.slice(colon + 1).trim();
    if (!valStr) {
      pending = {
        key,
        rawKey,
        lineFrom: line.from,
        lineTo: line.to,
        blockTo: line.to,
        mode: "unknown",
        items: [],
      };
      continue;
    }
    if (/^[|>][+-]?\d*$/.test(valStr)) {
      pending = {
        key,
        rawKey,
        lineFrom: line.from,
        lineTo: line.to,
        blockTo: line.to,
        mode: "block-scalar",
        items: [],
      };
      continue;
    }
    if (valStr.startsWith("[") && valStr.endsWith("]")) {
      const items = parseYamlFlowList(valStr.slice(1, -1));
      fields.push({
        key,
        rawKey,
        value: items.length > 0 ? { kind: "list", items } : { kind: "empty" },
        style: "flow-list",
        lineFrom: line.from,
        lineTo: line.to,
        blockFrom: line.from,
        blockTo: line.to,
      });
      continue;
    }

    fields.push({
      key,
      rawKey,
      value: parseYamlScalarValue(valStr),
      style: "inline-scalar",
      lineFrom: line.from,
      lineTo: line.to,
      blockFrom: line.from,
      blockTo: line.to,
    });
  }

  flushPending();

  const closeLine = state.doc.line(endLine);
  return {
    from: 0,
    to: closeLine.to,
    endLine,
    closeLineFrom: closeLine.from,
    raw: state.doc.sliceString(0, closeLine.to),
    fields,
  };
}

export function extractTagItems(value: FrontmatterValue): string[] {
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

export function extractListItems(field: FrontmatterField): string[] {
  if (isTagPropertyKey(field.key)) {
    return extractTagItems(field.value);
  }
  if (field.value.kind === "list") return [...field.value.items];
  if (field.value.kind === "scalar" && field.value.value.trim()) {
    return [field.value.value.trim()];
  }
  return [];
}

export function formatYamlKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (
    /^[A-Za-z0-9_.-]+$/.test(trimmed) &&
    !/^(?:true|false|yes|no|on|off|null|~)$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return JSON.stringify(trimmed);
}

export function formatYamlScalar(value: string, opts?: { flow?: boolean }): string {
  if (value === "") return '""';
  const needsQuote =
    /^\s|\s$/.test(value) ||
    /[\r\n]/.test(value) ||
    value.includes(": ") ||
    value.endsWith(":") ||
    value.includes(" #") ||
    /^[\[\]{},&*!|>'"%@`?#]/.test(value) ||
    /^[-?:](?:\s|$)/.test(value) ||
    /^(?:true|false|yes|no|on|off|null|~)$/i.test(value) ||
    (opts?.flow === true && /[,\[\]{}]/.test(value));
  return needsQuote ? JSON.stringify(value) : value;
}

export function serializeFrontmatterField(
  rawKey: string,
  value: FrontmatterValue,
  style: FrontmatterFieldStyle = "inline-scalar",
): string {
  if (value.kind === "empty") {
    return style === "flow-list" ? `${rawKey}: []` : `${rawKey}:`;
  }
  if (value.kind === "boolean") {
    return `${rawKey}: ${value.value ? "true" : "false"}`;
  }
  if (value.kind === "scalar") {
    if (!value.value) return `${rawKey}:`;
    return `${rawKey}: ${formatYamlScalar(value.value)}`;
  }
  if (value.items.length === 0) {
    return style === "flow-list" ? `${rawKey}: []` : `${rawKey}:`;
  }
  if (style === "flow-list") {
    return `${rawKey}: [${value.items.map((it) => formatYamlScalar(it, { flow: true })).join(", ")}]`;
  }
  return `${rawKey}:\n${value.items.map((it) => `  - ${formatYamlScalar(it)}`).join("\n")}`;
}

export function buildUpdateFieldChange(
  field: FrontmatterField,
  nextValue: FrontmatterValue,
  preferredStyle?: FrontmatterFieldStyle,
): DocChangeSpec {
  const style =
    preferredStyle ??
    (nextValue.kind === "list"
      ? field.style === "flow-list"
        ? "flow-list"
        : "block-list"
      : field.style === "flow-list" && nextValue.kind === "empty"
        ? "flow-list"
        : "inline-scalar");
  return {
    from: field.blockFrom,
    to: field.blockTo,
    insert: serializeFrontmatterField(field.rawKey, nextValue, style),
  };
}

export function buildRenameKeyChange(
  field: FrontmatterField,
  nextKey: string,
  existingFields: FrontmatterField[],
): DocChangeSpec | null {
  const trimmed = nextKey.trim();
  if (!trimmed || trimmed === field.key) return null;
  const lower = trimmed.toLowerCase();
  for (const other of existingFields) {
    if (other !== field && other.key.toLowerCase() === lower) {
      return null;
    }
  }
  const formatted = formatYamlKey(trimmed);
  if (!formatted) return null;
  return {
    from: field.lineFrom,
    to: field.lineFrom + field.rawKey.length,
    insert: formatted,
  };
}

export function buildRemoveFieldChange(
  fm: FrontmatterRange,
  field: FrontmatterField,
): DocChangeSpec {
  const to = Math.min(field.blockTo + 1, fm.closeLineFrom);
  return { from: field.blockFrom, to, insert: "" };
}

export function buildAddPropertyChange(
  fm: FrontmatterRange,
  key: string,
  type: NewPropertyType,
  rawValue: string,
  boolValue = true,
): DocChangeSpec | null {
  const trimmedKey = key.trim();
  if (!trimmedKey) return null;
  const lower = trimmedKey.toLowerCase();
  if (fm.fields.some((f) => f.key.toLowerCase() === lower)) {
    return null;
  }
  const rawKey = formatYamlKey(trimmedKey);
  if (!rawKey) return null;

  let value: FrontmatterValue;
  let style: FrontmatterFieldStyle = "inline-scalar";

  if (type === "boolean") {
    value = { kind: "boolean", value: boolValue };
  } else if (type === "list") {
    const isTag = isTagPropertyKey(trimmedKey);
    const pieces = rawValue
      .split(",")
      .map((s) => (isTag ? s.trim().replace(/^#/, "") : s.trim()))
      .filter(Boolean);
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const p of pieces) {
      const k = isTag ? p.toLowerCase() : p;
      if (!seen.has(k)) {
        seen.add(k);
        deduped.push(p);
      }
    }
    value = deduped.length > 0 ? { kind: "list", items: deduped } : { kind: "empty" };
    style = "block-list";
  } else if (type === "number") {
    const trimmedVal = rawValue.trim();
    value = trimmedVal ? { kind: "scalar", value: trimmedVal } : { kind: "empty" };
  } else if (type === "date") {
    const trimmedVal = rawValue.trim();
    value = trimmedVal ? { kind: "scalar", value: trimmedVal } : { kind: "empty" };
  } else {
    const trimmedVal = rawValue.trim();
    value = trimmedVal ? { kind: "scalar", value: trimmedVal } : { kind: "empty" };
  }

  const line = serializeFrontmatterField(rawKey, value, style);
  return {
    from: fm.closeLineFrom,
    to: fm.closeLineFrom,
    insert: `${line}\n`,
  };
}
