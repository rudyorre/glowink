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
import {
  buildAddPropertyChange,
  buildRemoveFieldChange,
  buildRenameKeyChange,
  buildUpdateFieldChange,
  defaultBooleanForKey,
  extractListItems,
  extractTagItems,
  findFrontmatterRange,
  inferNewPropertyType,
  initialCursorAfterFrontmatter,
  isIsoDateScalar,
  isListPropertyKey,
  isTagPropertyKey,
  type DocChangeSpec,
  type FrontmatterField,
  type FrontmatterRange,
  type FrontmatterValue,
  type NewPropertyType,
} from "./frontmatter";
import { icons } from "./icons";

export {
  findFrontmatterRange,
  initialCursorAfterFrontmatter,
  type FrontmatterField,
  type FrontmatterRange,
  type FrontmatterValue,
};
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

export const setFrontmatterCollapsedEffect = StateEffect.define<boolean>();
/** Dispatched when the vault file index or current note links change so resolved/unresolved link decorations refresh live. */
export const refreshLinksEffect = StateEffect.define<void>();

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

function findFrontmatterRow(root: ParentNode, key: string): HTMLElement | null {
  const rows = root.querySelectorAll<HTMLElement>(".cm-lp-fm-row");
  for (const row of rows) {
    if (row.dataset.fmKey === key) return row;
  }
  return null;
}

function todayLocalIsoDate(): string {
  const d = new Date();
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

class FrontmatterPropertiesWidget extends WidgetType {
  constructor(
    readonly fm: FrontmatterRange,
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
      other.fm.raw === this.fm.raw &&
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

  private applyChange(
    view: EditorView,
    change: DocChangeSpec | null,
    restoreFocus?: () => HTMLElement | null,
  ): void {
    if (!change) return;
    const currentRaw = view.state.doc.sliceString(
      this.fm.from,
      Math.min(this.fm.to, view.state.doc.length),
    );
    if (currentRaw !== this.fm.raw) return;
    view.dispatch({ changes: change });
    if (restoreFocus) {
      const focus = () => {
        restoreFocus()?.focus();
      };
      focus();
      requestAnimationFrame(focus);
    }
  }

  private isLinkLikeScalar(raw: string): boolean {
    const trimmed = raw.trim();
    return /^\[\[([^\r\n\]]+?)\]\]$/.test(trimmed) || (SAFE_URL_RE.test(trimmed) && !/\s/.test(trimmed));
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

  private renderKeyCell(view: EditorView, dt: HTMLElement, field: FrontmatterField): void {
    const showDisplay = () => {
      dt.innerHTML = "";
      const keyBtn = document.createElement("button");
      keyBtn.type = "button";
      keyBtn.className = "cm-lp-fm-key-btn";
      keyBtn.textContent = field.key;
      keyBtn.title = `Rename "${field.key}"`;
      keyBtn.addEventListener("mousedown", (e) => e.stopPropagation());
      keyBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showEditor();
      });
      dt.appendChild(keyBtn);
    };

    const showEditor = () => {
      dt.innerHTML = "";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "cm-lp-fm-input cm-lp-fm-key-input";
      input.value = field.key;
      input.setAttribute("aria-label", `Rename property ${field.key}`);

      let finished = false;
      const commit = () => {
        if (finished) return;
        finished = true;
        const change = buildRenameKeyChange(field, input.value, this.fm.fields);
        if (change) {
          this.applyChange(view, change);
        } else {
          showDisplay();
        }
      };
      const cancel = () => {
        if (finished) return;
        finished = true;
        showDisplay();
        view.focus();
      };

      input.addEventListener("mousedown", (e) => e.stopPropagation());
      input.addEventListener("click", (e) => e.stopPropagation());
      input.addEventListener("blur", commit);
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          commit();
          this.opts.onSaveShortcut?.();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });

      dt.appendChild(input);
      input.focus();
      input.select();
    };

    showDisplay();
  }

  private renderListFieldValue(
    view: EditorView,
    container: HTMLElement,
    field: FrontmatterField,
  ): void {
    const isTag = isTagPropertyKey(field.key);
    const items = isTag ? extractTagItems(field.value) : extractListItems(field);

    const wrap = document.createElement("div");
    wrap.className = "cm-lp-fm-chips";

    const commitItems = (nextItems: string[], refocusInput: boolean) => {
      const nextVal: FrontmatterValue =
        nextItems.length > 0 ? { kind: "list", items: nextItems } : { kind: "empty" };
      const style = field.style === "flow-list" ? "flow-list" : "block-list";
      this.applyChange(
        view,
        buildUpdateFieldChange(field, nextVal, style),
        refocusInput
          ? () =>
              findFrontmatterRow(view.dom, field.key)?.querySelector<HTMLElement>(
                ".cm-lp-fm-chip-input",
              ) ?? null
          : undefined,
      );
    };

    items.forEach((item, idx) => {
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "cm-lp-fm-chip-remove";
      removeBtn.title = isTag ? `Remove #${item}` : `Remove ${item}`;
      removeBtn.setAttribute("aria-label", isTag ? `Remove #${item}` : `Remove ${item}`);
      removeBtn.innerHTML = icons.close;
      removeBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      removeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = items.filter((_, i) => i !== idx);
        commitItems(next, true);
      });

      if (isTag) {
        const pill = document.createElement("span");
        pill.className = "cm-lp-fm-chip-group";

        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "cm-lp-fm-chip is-tag";
        chip.textContent = `#${item}`;
        chip.title = `Filter by #${item}`;
        chip.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        chip.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.opts.onTagClick?.(item);
        });

        pill.append(chip, removeBtn);
        wrap.appendChild(pill);
      } else {
        const chip = document.createElement("span");
        chip.className = "cm-lp-fm-chip";
        chip.append(this.createTextOrLinkNode(item), removeBtn);
        wrap.appendChild(chip);
      }
    });

    const addInput = document.createElement("input");
    addInput.type = "text";
    addInput.className = "cm-lp-fm-input cm-lp-fm-chip-input";
    addInput.placeholder = items.length === 0 ? (isTag ? "Add tag…" : "Add item…") : "+";
    addInput.setAttribute(
      "aria-label",
      isTag ? `Add tag to ${field.key}` : `Add item to ${field.key}`,
    );

    const commitNewItem = (refocus: boolean) => {
      const raw = addInput.value;
      const pieces = (isTag ? raw.split(/[,\s]+/) : [raw])
        .map((s) => (isTag ? s.trim().replace(/^#/, "") : s.trim()))
        .filter(Boolean);
      if (pieces.length === 0) {
        addInput.value = "";
        return;
      }
      const next = [...items];
      const existing = new Set(items.map((x) => (isTag ? x.toLowerCase() : x)));
      let added = false;
      for (const piece of pieces) {
        const key = isTag ? piece.toLowerCase() : piece;
        if (!existing.has(key)) {
          existing.add(key);
          next.push(piece);
          added = true;
        }
      }
      addInput.value = "";
      if (added) {
        commitItems(next, refocus);
      }
    };

    addInput.addEventListener("mousedown", (e) => e.stopPropagation());
    addInput.addEventListener("click", (e) => e.stopPropagation());
    addInput.addEventListener("blur", () => commitNewItem(false));
    addInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        commitNewItem(false);
        this.opts.onSaveShortcut?.();
        return;
      }
      if (e.key === "Enter" || (isTag && e.key === ",")) {
        e.preventDefault();
        commitNewItem(true);
        return;
      }
      if (e.key === "Backspace" && addInput.value === "" && items.length > 0) {
        e.preventDefault();
        commitItems(items.slice(0, -1), true);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        addInput.value = "";
        addInput.blur();
        view.focus();
      }
    });

    wrap.appendChild(addInput);
    container.appendChild(wrap);
  }

  private renderFieldValue(
    view: EditorView,
    container: HTMLElement,
    field: FrontmatterField,
  ): void {
    // Complex multi-line / nested YAML stays read-only inline and opens raw YAML on click.
    if (field.style === "block-scalar" || field.style === "nested") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cm-lp-fm-val-btn cm-lp-fm-complex";
      btn.textContent = field.value.kind === "scalar" ? field.value.value : "—";
      btn.title = `Multi-line YAML — click to edit "${field.key}" in raw YAML`;
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.jumpToEdit(view, field.lineTo);
      });
      container.appendChild(btn);
      return;
    }

    if (
      isTagPropertyKey(field.key) ||
      field.value.kind === "list" ||
      (field.value.kind === "empty" && isListPropertyKey(field.key))
    ) {
      this.renderListFieldValue(view, container, field);
      return;
    }

    const val = field.value;

    if (val.kind === "boolean") {
      const label = document.createElement("label");
      label.className = "cm-lp-fm-bool-wrap";
      label.title = `Toggle "${field.key}"`;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "cm-lp-fm-checkbox";
      checkbox.checked = val.value;
      checkbox.setAttribute("aria-label", field.key);

      const badge = document.createElement("span");
      badge.className = `cm-lp-fm-bool${val.value ? " is-true" : " is-false"}`;
      badge.textContent = val.value ? "true" : "false";

      label.addEventListener("mousedown", (e) => e.stopPropagation());
      label.addEventListener("click", (e) => e.stopPropagation());
      checkbox.addEventListener("change", () => {
        this.applyChange(
          view,
          buildUpdateFieldChange(field, { kind: "boolean", value: checkbox.checked }),
          () =>
            findFrontmatterRow(view.dom, field.key)?.querySelector<HTMLElement>(
              ".cm-lp-fm-checkbox",
            ) ?? null,
        );
      });

      label.append(checkbox, badge);
      container.appendChild(label);
      return;
    }

    if (val.kind === "scalar" && isIsoDateScalar(val.value)) {
      const dateInput = document.createElement("input");
      dateInput.type = "date";
      dateInput.className = "cm-lp-fm-input cm-lp-fm-date-input";
      dateInput.value = val.value;
      dateInput.setAttribute("aria-label", field.key);
      dateInput.addEventListener("mousedown", (e) => e.stopPropagation());
      dateInput.addEventListener("click", (e) => e.stopPropagation());
      dateInput.addEventListener("change", () => {
        const nextVal: FrontmatterValue = dateInput.value
          ? { kind: "scalar", value: dateInput.value }
          : { kind: "empty" };
        this.applyChange(view, buildUpdateFieldChange(field, nextVal));
      });
      dateInput.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          this.opts.onSaveShortcut?.();
        } else if (e.key === "Escape") {
          e.preventDefault();
          dateInput.blur();
          view.focus();
        }
      });
      container.appendChild(dateInput);
      return;
    }

    const currentText = val.kind === "scalar" ? val.value : "";
    const showDisplay = () => {
      container.innerHTML = "";
      if (val.kind === "empty") {
        const emptyBtn = document.createElement("button");
        emptyBtn.type = "button";
        emptyBtn.className = "cm-lp-fm-val-btn cm-lp-fm-empty";
        emptyBtn.textContent = "—";
        emptyBtn.title = `Edit "${field.key}"`;
        emptyBtn.setAttribute("aria-label", `Edit ${field.key}`);
        emptyBtn.addEventListener("mousedown", (e) => e.stopPropagation());
        emptyBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          showEditor();
        });
        container.appendChild(emptyBtn);
        return;
      }

      if (this.isLinkLikeScalar(currentText)) {
        const linkWrap = document.createElement("div");
        linkWrap.className = "cm-lp-fm-link-wrap";
        linkWrap.appendChild(this.createTextOrLinkNode(currentText));

        const editInlineBtn = document.createElement("button");
        editInlineBtn.type = "button";
        editInlineBtn.className = "cm-lp-fm-val-edit-btn";
        editInlineBtn.title = `Edit "${field.key}"`;
        editInlineBtn.setAttribute("aria-label", `Edit ${field.key}`);
        editInlineBtn.innerHTML = icons.edit;
        editInlineBtn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        editInlineBtn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          showEditor();
        });

        linkWrap.appendChild(editInlineBtn);
        container.appendChild(linkWrap);
        return;
      }

      const valBtn = document.createElement("button");
      valBtn.type = "button";
      valBtn.className = "cm-lp-fm-val-btn cm-lp-fm-text";
      valBtn.textContent = currentText;
      valBtn.title = `Edit "${field.key}"`;
      valBtn.setAttribute("aria-label", `Edit ${field.key}`);
      valBtn.addEventListener("mousedown", (e) => e.stopPropagation());
      valBtn.addEventListener("click", (e) => {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        e.stopPropagation();
        showEditor();
      });
      container.appendChild(valBtn);
    };

    const showEditor = () => {
      container.innerHTML = "";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "cm-lp-fm-input cm-lp-fm-text-input";
      input.value = currentText;
      input.placeholder = "Empty";
      input.setAttribute("aria-label", field.key);

      let finished = false;
      const commit = () => {
        if (finished) return;
        finished = true;
        const trimmed = input.value.trim();
        if (trimmed === currentText) {
          showDisplay();
          return;
        }
        const nextVal: FrontmatterValue = trimmed
          ? { kind: "scalar", value: trimmed }
          : { kind: "empty" };
        this.applyChange(view, buildUpdateFieldChange(field, nextVal));
      };
      const cancel = () => {
        if (finished) return;
        finished = true;
        showDisplay();
        view.focus();
      };

      input.addEventListener("mousedown", (e) => e.stopPropagation());
      input.addEventListener("click", (e) => e.stopPropagation());
      input.addEventListener("blur", commit);
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          commit();
          this.opts.onSaveShortcut?.();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });

      container.appendChild(input);
      input.focus();
      input.select();
    };

    showDisplay();
  }

  private renderAddPropertyFooter(view: EditorView, body: HTMLElement): void {
    const footer = document.createElement("div");
    footer.className = "cm-lp-fm-footer";

    const showTrigger = () => {
      footer.innerHTML = "";
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "cm-lp-fm-add-btn";
      addBtn.innerHTML = `${icons.plus}<span>Add property</span>`;
      addBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      addBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showForm();
      });
      footer.appendChild(addBtn);
    };

    const showForm = () => {
      footer.innerHTML = "";
      const form = document.createElement("div");
      form.className = "cm-lp-fm-add-form";

      const keyInput = document.createElement("input");
      keyInput.type = "text";
      keyInput.className = "cm-lp-fm-input cm-lp-fm-add-key";
      keyInput.placeholder = "Property name";
      keyInput.setAttribute("aria-label", "New property name");

      const typeSelect = document.createElement("select");
      typeSelect.className = "cm-lp-fm-input cm-lp-fm-type-select";
      typeSelect.setAttribute("aria-label", "New property type");
      const typeOptions: Array<{ value: NewPropertyType; label: string }> = [
        { value: "text", label: "Text" },
        { value: "list", label: "List" },
        { value: "boolean", label: "Checkbox" },
        { value: "number", label: "Number" },
        { value: "date", label: "Date" },
      ];
      for (const opt of typeOptions) {
        const el = document.createElement("option");
        el.value = opt.value;
        el.textContent = opt.label;
        typeSelect.appendChild(el);
      }

      const valHost = document.createElement("div");
      valHost.className = "cm-lp-fm-add-val-host";

      let userPickedType = false;
      let valInput: HTMLInputElement | null = null;
      let boolInput: HTMLInputElement | null = null;

      const renderValueControl = () => {
        valHost.innerHTML = "";
        valInput = null;
        boolInput = null;
        const t = typeSelect.value as NewPropertyType;
        if (t === "boolean") {
          const wrap = document.createElement("label");
          wrap.className = "cm-lp-fm-bool-wrap";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.className = "cm-lp-fm-checkbox";
          cb.checked = defaultBooleanForKey(keyInput.value);
          cb.setAttribute("aria-label", "New property boolean value");
          const label = document.createElement("span");
          label.className = `cm-lp-fm-bool${cb.checked ? " is-true" : " is-false"}`;
          label.textContent = cb.checked ? "true" : "false";
          cb.addEventListener("change", () => {
            label.className = `cm-lp-fm-bool${cb.checked ? " is-true" : " is-false"}`;
            label.textContent = cb.checked ? "true" : "false";
          });
          wrap.addEventListener("mousedown", (e) => e.stopPropagation());
          wrap.addEventListener("click", (e) => e.stopPropagation());
          wrap.append(cb, label);
          valHost.appendChild(wrap);
          boolInput = cb;
          return;
        }

        const inp = document.createElement("input");
        inp.className = "cm-lp-fm-input cm-lp-fm-add-val";
        inp.setAttribute("aria-label", "New property value");
        if (t === "date") {
          inp.type = "date";
          inp.value = todayLocalIsoDate();
        } else {
          inp.type = "text";
          if (t === "number") {
            inp.inputMode = "decimal";
            inp.placeholder = "0";
          } else if (t === "list") {
            inp.placeholder = "item1, item2";
          } else {
            inp.placeholder = "Value (optional)";
          }
        }
        inp.addEventListener("mousedown", (e) => e.stopPropagation());
        inp.addEventListener("click", (e) => e.stopPropagation());
        inp.addEventListener("keydown", handleFormKeydown);
        valHost.appendChild(inp);
        valInput = inp;
      };

      const submit = () => {
        const key = keyInput.value.trim();
        if (!key) {
          keyInput.focus();
          return;
        }
        const change = buildAddPropertyChange(
          this.fm,
          key,
          typeSelect.value as NewPropertyType,
          valInput?.value ?? "",
          boolInput?.checked ?? true,
        );
        if (!change) {
          keyInput.classList.add("is-invalid");
          keyInput.title = `Property "${key}" already exists`;
          keyInput.focus();
          return;
        }
        this.applyChange(view, change);
      };

      const handleFormKeydown = (e: KeyboardEvent) => {
        e.stopPropagation();
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          submit();
          this.opts.onSaveShortcut?.();
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          showTrigger();
          view.focus();
        }
      };

      keyInput.addEventListener("mousedown", (e) => e.stopPropagation());
      keyInput.addEventListener("click", (e) => e.stopPropagation());
      keyInput.addEventListener("input", () => {
        keyInput.classList.remove("is-invalid");
        keyInput.title = "";
        if (!userPickedType) {
          const inferred = inferNewPropertyType(keyInput.value);
          if (typeSelect.value !== inferred) {
            typeSelect.value = inferred;
            renderValueControl();
          } else if (inferred === "boolean" && boolInput) {
            const def = defaultBooleanForKey(keyInput.value);
            if (boolInput.checked !== def) {
              boolInput.checked = def;
              boolInput.dispatchEvent(new Event("change"));
            }
          }
        }
      });
      keyInput.addEventListener("keydown", handleFormKeydown);

      typeSelect.addEventListener("mousedown", (e) => e.stopPropagation());
      typeSelect.addEventListener("click", (e) => e.stopPropagation());
      typeSelect.addEventListener("change", () => {
        userPickedType = true;
        renderValueControl();
      });
      typeSelect.addEventListener("keydown", handleFormKeydown);

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "cm-lp-fm-add-confirm";
      confirmBtn.textContent = "Add";
      confirmBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      confirmBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        submit();
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "cm-lp-fm-add-cancel";
      cancelBtn.title = "Cancel";
      cancelBtn.setAttribute("aria-label", "Cancel adding property");
      cancelBtn.innerHTML = icons.close;
      cancelBtn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
      });
      cancelBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showTrigger();
        view.focus();
      });

      renderValueControl();
      form.append(keyInput, typeSelect, valHost, confirmBtn, cancelBtn);
      footer.appendChild(form);
      keyInput.focus();
    };

    showTrigger();
    body.appendChild(footer);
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
    const n = this.fm.fields.length;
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

      if (this.fm.fields.length === 0) {
        const emptyRow = document.createElement("div");
        emptyRow.className = "cm-lp-fm-empty-row";
        emptyRow.textContent = "No properties yet";
        body.appendChild(emptyRow);
      } else {
        const list = document.createElement("dl");
        list.className = "cm-lp-fm-list";
        for (const field of this.fm.fields) {
          const row = document.createElement("div");
          row.className = "cm-lp-fm-row";
          row.dataset.fmKey = field.key;

          const dt = document.createElement("dt");
          dt.className = "cm-lp-fm-key";
          this.renderKeyCell(view, dt, field);

          const dd = document.createElement("dd");
          dd.className = "cm-lp-fm-val";
          this.renderFieldValue(view, dd, field);

          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "cm-lp-fm-remove-btn";
          removeBtn.title = `Remove property "${field.key}"`;
          removeBtn.setAttribute("aria-label", `Remove property ${field.key}`);
          removeBtn.innerHTML = icons.close;
          removeBtn.addEventListener("mousedown", (e) => {
            e.preventDefault();
            e.stopPropagation();
          });
          removeBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.applyChange(view, buildRemoveFieldChange(this.fm, field));
          });

          row.append(dt, dd, removeBtn);
          list.appendChild(row);
        }
        body.appendChild(list);
      }

      this.renderAddPropertyFooter(view, body);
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
              fm,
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
