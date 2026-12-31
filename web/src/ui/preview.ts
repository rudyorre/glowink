import { api, assetUrl } from "../api";
import {
  createWikilinkResolver,
  isImagePath,
  isPdfPath,
  renderMarkdown,
} from "../markdown";
import type { FileEntry, NoteLink } from "../types";

export interface PreviewPaneOptions {
  container: HTMLElement;
  onToggleTask: (taskIndex: number) => void;
  onNavigateWikilink: (target: string, heading: string, resolvedPath: string) => void;
  onSelectTag: (tag: string) => void;
}

export class PreviewPane {
  private contentEl: HTMLElement;
  private renderEpoch = 0;
  private currentNotePath = "";
  private embedCache = new Map<string, { title: string; html: string; isExcalidraw: boolean }>();

  constructor(private opts: PreviewPaneOptions) {
    this.contentEl = document.createElement("article");
    this.contentEl.className = "markdown-preview";
    opts.container.innerHTML = "";
    opts.container.appendChild(this.contentEl);

    this.contentEl.addEventListener("change", (e) => {
      const target = e.target as HTMLElement | null;
      if (target instanceof HTMLInputElement && target.matches("input.task-list-item-checkbox")) {
        const idx = Number(target.dataset.taskIndex);
        if (!Number.isNaN(idx)) {
          this.opts.onToggleTask(idx);
        }
      }
    });

    this.contentEl.addEventListener("click", (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const link = target.closest<HTMLAnchorElement>("a.internal-link");
      if (link) {
        e.preventDefault();
        this.opts.onNavigateWikilink(
          link.dataset.wikilinkTarget ?? "",
          link.dataset.wikilinkHeading ?? "",
          link.dataset.resolvedPath ?? "",
        );
        return;
      }

      const tagEl = target.closest<HTMLAnchorElement>("a.tag");
      if (tagEl) {
        e.preventDefault();
        const tag = tagEl.dataset.tag;
        if (tag) this.opts.onSelectTag(tag);
        return;
      }

      const embedHeader = target.closest<HTMLElement>(".note-embed-title");
      if (embedHeader) {
        const card = embedHeader.closest<HTMLElement>(".note-embed");
        if (card) {
          this.opts.onNavigateWikilink(
            card.dataset.embedTarget ?? "",
            card.dataset.embedHeading ?? "",
            card.dataset.resolvedPath ?? "",
          );
        }
      }
    });
  }

  invalidateEmbedCache(): void {
    this.embedCache.clear();
  }

  render(
    markdown: string,
    notePath: string,
    knownFiles: FileEntry[],
    noteLinks: NoteLink[],
    assetPaths: string[] = [],
  ): void {
    this.currentNotePath = notePath;
    const epoch = ++this.renderEpoch;

    if (!markdown.trim()) {
      this.contentEl.innerHTML = '<p class="preview-empty">This note is empty.</p>';
      return;
    }

    const resolveLink = createWikilinkResolver(notePath, knownFiles, noteLinks, assetPaths);
    this.contentEl.innerHTML = renderMarkdown(markdown, { resolveLink });
    void this.hydrateEmbeds(epoch, notePath, knownFiles, assetPaths);
  }

  scrollToHeading(headingText: string): void {
    const wanted = headingText.trim().toLowerCase();
    if (!wanted) return;
    const headings = this.contentEl.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6");
    for (const h of Array.from(headings)) {
      const attr = (h.dataset.heading ?? h.textContent ?? "").trim().toLowerCase();
      if (attr === wanted || attr.includes(wanted)) {
        h.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
    }
  }

  private async hydrateEmbeds(
    epoch: number,
    notePath: string,
    knownFiles: FileEntry[],
    assetPaths: string[] = [],
  ): Promise<void> {
    // 1. Resolve unresolved media embeds (images / PDFs)
    const pendingMedia = Array.from(
      this.contentEl.querySelectorAll<HTMLElement>('[data-needs-resolve="1"]'),
    );
    await Promise.all(
      pendingMedia.map(async (el) => {
        const target = el.dataset.embedTarget;
        if (!target) return;
        try {
          const res = await api.resolve(target, notePath);
          if (epoch !== this.renderEpoch) return;
          if (!res.found || !res.path) {
            el.classList.add("is-unresolved");
            return;
          }
          el.dataset.embedPath = res.path;
          el.removeAttribute("data-needs-resolve");
          const url = assetUrl(res.path);
          if (el.tagName === "A") {
            (el as HTMLAnchorElement).href = url;
          } else {
            const img = el.querySelector("img");
            if (img) img.src = url;
          }
        } catch {
          if (epoch === this.renderEpoch) el.classList.add("is-unresolved");
        }
      }),
    );

    // 2. Hydrate inline note embeds (![[other-note]] or ![[Drawing.excalidraw]])
    const noteEmbeds = Array.from(this.contentEl.querySelectorAll<HTMLElement>(".note-embed"));
    await Promise.all(
      noteEmbeds.map(async (card) => {
        const target = card.dataset.embedTarget ?? "";
        let resolvedPath = card.dataset.resolvedPath ?? "";
        const body = card.querySelector<HTMLElement>(".note-embed-body");
        if (!body) return;

        try {
          if (!resolvedPath && target) {
            const res = await api.resolve(target, notePath);
            if (epoch !== this.renderEpoch) return;
            if (res.found && res.path) {
              resolvedPath = res.path;
              card.dataset.resolvedPath = resolvedPath;
              card.classList.remove("is-unresolved");
            }
          }

          if (!resolvedPath) {
            body.textContent = "Embedded note not found.";
            return;
          }

          // If target resolved to an exported image (e.g. .excalidraw.png), display it cleanly
          if (isImagePath(resolvedPath)) {
            const img = document.createElement("img");
            img.src = assetUrl(resolvedPath);
            img.alt = target;
            img.loading = "lazy";
            body.innerHTML = "";
            body.appendChild(img);
            return;
          }

          if (isPdfPath(resolvedPath)) {
            const a = document.createElement("a");
            a.href = assetUrl(resolvedPath);
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.textContent = `Open PDF: ${resolvedPath}`;
            body.innerHTML = "";
            body.appendChild(a);
            return;
          }

          // Prevent self-embed loops
          if (resolvedPath === this.currentNotePath) {
            body.textContent = "Cannot embed the current note inside itself.";
            return;
          }

          const cached = this.embedCache.get(resolvedPath);
          if (cached) {
            if (epoch !== this.renderEpoch) return;
            if (cached.isExcalidraw) {
              body.innerHTML =
                '<p class="embed-muted">Excalidraw drawing — click title to open.</p>';
            } else {
              body.innerHTML = cached.html;
            }
            return;
          }

          body.textContent = "Loading…";
          const embeddedNote = await api.getNote(resolvedPath);
          if (epoch !== this.renderEpoch) return;

          const isDrawing =
            embeddedNote.isExcalidraw ||
            resolvedPath.endsWith(".excalidraw.md") ||
            Boolean(embeddedNote.frontmatter?.["excalidraw-plugin"]);

          if (isDrawing) {
            this.embedCache.set(resolvedPath, {
              title: embeddedNote.name,
              html: "",
              isExcalidraw: true,
            });
            body.innerHTML = '<p class="embed-muted">Excalidraw drawing — click title to open.</p>';
            return;
          }

          const resolveNested = createWikilinkResolver(
            resolvedPath,
            knownFiles,
            embeddedNote.links ?? [],
            assetPaths,
          );
          const html = renderMarkdown(embeddedNote.content, { resolveLink: resolveNested });
          this.embedCache.set(resolvedPath, {
            title: embeddedNote.name,
            html,
            isExcalidraw: false,
          });
          body.innerHTML = html || '<p class="embed-muted">Empty note.</p>';
        } catch {
          if (epoch === this.renderEpoch) {
            body.textContent = "Could not load embedded note.";
          }
        }
      }),
    );
  }
}
