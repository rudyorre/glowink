import { icons } from "../icons";
import type { NoteResponse, UnlinkedMention } from "../types";

export interface InfoDrawerCallbacks {
  onJumpToHeading: (line: number, headingText: string) => void;
  onOpenNote: (path: string, line?: number) => void;
  onNavigateWikilink: (target: string, heading: string, resolvedPath: string) => void;
  onLinkMention?: (mention: UnlinkedMention) => Promise<void> | void;
  onSelectTag: (tag: string) => void;
  onOpenGraph?: () => void;
  onClose: () => void;
}

export class InfoDrawer {
  private bodyEl: HTMLElement;

  constructor(
    private root: HTMLElement,
    private cb: InfoDrawerCallbacks,
  ) {
    this.root.innerHTML = "";

    const header = document.createElement("div");
    header.className = "info-header";

    const title = document.createElement("span");
    title.className = "info-header-title";
    title.textContent = "Note Info";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn";
    closeBtn.title = "Close info drawer";
    closeBtn.setAttribute("aria-label", "Close info drawer");
    closeBtn.innerHTML = icons.close;
    closeBtn.addEventListener("click", () => this.cb.onClose());

    header.append(title, closeBtn);

    this.bodyEl = document.createElement("div");
    this.bodyEl.className = "info-body";

    this.root.append(header, this.bodyEl);
    this.render(null);
  }

  render(note: NoteResponse | null): void {
    this.bodyEl.innerHTML = "";
    if (!note) {
      this.bodyEl.innerHTML = '<div class="sidebar-empty">Open a note to view properties, outline, and links.</div>';
      return;
    }

    const frontmatterEntries = Object.entries(note.frontmatter ?? {});
    const headings = note.headings ?? [];
    const backlinks = note.backlinks ?? [];
    const unlinkedMentions = note.unlinkedMentions ?? [];
    const links = note.links ?? [];
    const tags = note.tags ?? [];

    // 0. Local Graph (compact radial SVG of 1-hop neighbors)
    this.bodyEl.appendChild(this.renderLocalGraphSection(note));

    // 1. Frontmatter Properties
    const propsSection = this.makeSection("Properties", frontmatterEntries.length);
    if (frontmatterEntries.length === 0) {
      propsSection.body.innerHTML = '<div class="info-empty">No frontmatter properties</div>';
    } else {
      const table = document.createElement("dl");
      table.className = "props-table";
      for (const [key, val] of frontmatterEntries) {
        const dt = document.createElement("dt");
        dt.textContent = key;
        const dd = document.createElement("dd");
        this.renderPropValue(dd, key, val);
        table.append(dt, dd);
      }
      propsSection.body.appendChild(table);
    }
    this.bodyEl.appendChild(propsSection.el);

    // Optional inline/note tags summary if tags exist
    if (tags.length > 0) {
      const tagsSection = this.makeSection("Tags", tags.length);
      const wrap = document.createElement("div");
      wrap.className = "info-tag-chips";
      for (const tag of tags) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "tag-chip";
        btn.textContent = `#${tag}`;
        btn.addEventListener("click", () => this.cb.onSelectTag(tag));
        wrap.appendChild(btn);
      }
      tagsSection.body.appendChild(wrap);
      this.bodyEl.appendChild(tagsSection.el);
    }

    // 2. Outline
    const outlineSection = this.makeSection("Outline", headings.length);
    if (headings.length === 0) {
      outlineSection.body.innerHTML = '<div class="info-empty">No headings</div>';
    } else {
      const list = document.createElement("div");
      list.className = "outline-list";
      for (const h of headings) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "outline-item";
        btn.style.paddingLeft = `${8 + Math.max(0, h.level - 1) * 12}px`;
        btn.textContent = h.text;
        btn.title = `Line ${h.line}`;
        btn.addEventListener("click", () => this.cb.onJumpToHeading(h.line, h.text));
        list.appendChild(btn);
      }
      outlineSection.body.appendChild(list);
    }
    this.bodyEl.appendChild(outlineSection.el);

    // 3. Backlinks
    const backlinksSection = this.makeSection("Backlinks", backlinks.length);
    if (backlinks.length === 0) {
      backlinksSection.body.innerHTML = '<div class="info-empty">No linked mentions</div>';
    } else {
      const list = document.createElement("div");
      list.className = "link-list";
      for (const bl of backlinks) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "backlink-item";
        card.addEventListener("click", () => this.cb.onOpenNote(bl.path, bl.line));

        const top = document.createElement("div");
        top.className = "backlink-head";

        const nameEl = document.createElement("span");
        nameEl.className = "backlink-name";
        nameEl.textContent = bl.name.replace(/\.md$/i, "");

        const lineEl = document.createElement("span");
        lineEl.className = "backlink-line";
        lineEl.textContent = `L${bl.line}`;

        top.append(nameEl, lineEl);

        const ctx = document.createElement("div");
        ctx.className = "backlink-context";
        ctx.textContent = bl.context;

        card.append(top, ctx);
        list.appendChild(card);
      }
      backlinksSection.body.appendChild(list);
    }
    this.bodyEl.appendChild(backlinksSection.el);

    // 3b. Unlinked Mentions
    const mentionsSection = this.makeSection("Unlinked Mentions", unlinkedMentions.length);
    if (unlinkedMentions.length === 0) {
      mentionsSection.body.innerHTML = '<div class="info-empty">No unlinked mentions</div>';
    } else {
      const list = document.createElement("div");
      list.className = "link-list";
      for (const m of unlinkedMentions) {
        const card = document.createElement("div");
        card.className = "mention-card";

        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "mention-main";
        mainBtn.addEventListener("click", () => this.cb.onOpenNote(m.path, m.line));

        const top = document.createElement("div");
        top.className = "backlink-head";

        const nameEl = document.createElement("span");
        nameEl.className = "backlink-name";
        nameEl.textContent = m.name.replace(/\.md$/i, "");

        const lineEl = document.createElement("span");
        lineEl.className = "backlink-line";
        lineEl.textContent = `L${m.line}`;

        top.append(nameEl, lineEl);

        const ctx = document.createElement("div");
        ctx.className = "backlink-context mention-context";
        this.renderHighlightedContext(ctx, m.context, m.matched);

        mainBtn.append(top, ctx);
        card.appendChild(mainBtn);

        if (this.cb.onLinkMention) {
          const linkBtn = document.createElement("button");
          linkBtn.type = "button";
          linkBtn.className = "mention-link-btn";
          linkBtn.textContent = "Link";
          linkBtn.title = `Convert "${m.matched}" in ${m.name} into a wikilink`;
          linkBtn.setAttribute("aria-label", `Link mention of ${m.matched} in ${m.name}`);
          linkBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            linkBtn.disabled = true;
            try {
              await this.cb.onLinkMention?.(m);
            } finally {
              linkBtn.disabled = false;
            }
          });
          card.appendChild(linkBtn);
        }

        list.appendChild(card);
      }
      mentionsSection.body.appendChild(list);
    }
    this.bodyEl.appendChild(mentionsSection.el);

    // 4. Outgoing links
    const outgoingSection = this.makeSection("Outgoing Links", links.length);
    if (links.length === 0) {
      outgoingSection.body.innerHTML = '<div class="info-empty">No outgoing links</div>';
    } else {
      const list = document.createElement("div");
      list.className = "link-list";
      for (const l of links) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `outgoing-item${l.resolvedPath ? "" : " is-unresolved"}`;
        btn.title = l.resolvedPath || `${l.target} — not created yet (click to create)`;
        btn.addEventListener("click", () =>
          this.cb.onNavigateWikilink(l.target, l.heading, l.resolvedPath),
        );

        const dot = document.createElement("span");
        dot.className = "outgoing-dot";

        const label = document.createElement("span");
        label.className = "outgoing-label";
        const display = l.alias || l.target || l.heading;
        label.textContent = l.embed ? `! ${display}` : display;

        btn.append(dot, label);
        list.appendChild(btn);
      }
      outgoingSection.body.appendChild(list);
    }
    this.bodyEl.appendChild(outgoingSection.el);
  }

  private renderHighlightedContext(container: HTMLElement, context: string, matched: string): void {
    const idx = matched ? context.toLowerCase().indexOf(matched.toLowerCase()) : -1;
    if (idx < 0) {
      container.textContent = context;
      return;
    }
    const end = idx + matched.length;
    container.append(
      document.createTextNode(context.slice(0, idx)),
      (() => {
        const mark = document.createElement("mark");
        mark.textContent = context.slice(idx, end);
        return mark;
      })(),
      document.createTextNode(context.slice(end)),
    );
  }

  private renderLocalGraphSection(note: NoteResponse): HTMLElement {
    const neighborMap = new Map<
      string,
      { path: string; name: string; isOutgoing: boolean; isBacklink: boolean }
    >();
    for (const l of note.links ?? []) {
      if (
        !l.resolvedPath ||
        l.resolvedPath === note.path ||
        !l.resolvedPath.toLowerCase().endsWith(".md")
      ) {
        continue;
      }
      const existing = neighborMap.get(l.resolvedPath);
      if (existing) {
        existing.isOutgoing = true;
      } else {
        const base = l.resolvedPath.split("/").pop()?.replace(/\.md$/i, "") || l.resolvedPath;
        neighborMap.set(l.resolvedPath, {
          path: l.resolvedPath,
          name: base,
          isOutgoing: true,
          isBacklink: false,
        });
      }
    }
    for (const bl of note.backlinks ?? []) {
      if (!bl.path || bl.path === note.path) continue;
      const existing = neighborMap.get(bl.path);
      if (existing) {
        existing.isBacklink = true;
      } else {
        neighborMap.set(bl.path, {
          path: bl.path,
          name: bl.name.replace(/\.md$/i, ""),
          isOutgoing: false,
          isBacklink: true,
        });
      }
    }

    const neighbors = Array.from(neighborMap.values()).slice(0, 14);
    const section = this.makeSection("Local Graph", neighbors.length);

    if (this.cb.onOpenGraph) {
      const head = section.el.querySelector(".info-section-head");
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "local-graph-open-btn";
      openBtn.textContent = "Global ↗";
      openBtn.title = "Open full vault graph view";
      openBtn.addEventListener("click", () => this.cb.onOpenGraph?.());
      head?.appendChild(openBtn);
    }

    if (neighbors.length === 0) {
      section.body.innerHTML = '<div class="info-empty">No connected notes yet</div>';
      return section.el;
    }

    const card = document.createElement("div");
    card.className = "local-graph-card";

    const ns = "http://www.w3.org/2000/svg";
    const svgEl = document.createElementNS(ns, "svg");
    svgEl.setAttribute("class", "local-graph-svg");
    svgEl.setAttribute("viewBox", "0 0 240 160");

    const cx = 120;
    const cy = 80;
    const rx = 82;
    const ry = 54;

    const coords = neighbors.map((_, i) => {
      const angle = (i / neighbors.length) * Math.PI * 2 - Math.PI / 2;
      return {
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      };
    });

    // Edges first
    neighbors.forEach((nb, i) => {
      const line = document.createElementNS(ns, "line");
      line.setAttribute("x1", String(cx));
      line.setAttribute("y1", String(cy));
      line.setAttribute("x2", coords[i].x.toFixed(1));
      line.setAttribute("y2", coords[i].y.toFixed(1));
      line.setAttribute(
        "class",
        `local-graph-edge${nb.isBacklink && !nb.isOutgoing ? " is-backlink" : ""}`,
      );
      svgEl.appendChild(line);
    });

    // Neighbor nodes
    neighbors.forEach((nb, i) => {
      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "local-graph-node");
      g.addEventListener("click", () => this.cb.onOpenNote(nb.path));

      const title = document.createElementNS(ns, "title");
      title.textContent = nb.path;
      g.appendChild(title);

      const circle = document.createElementNS(ns, "circle");
      circle.setAttribute("cx", coords[i].x.toFixed(1));
      circle.setAttribute("cy", coords[i].y.toFixed(1));
      circle.setAttribute("r", "5");

      const text = document.createElementNS(ns, "text");
      text.setAttribute("x", coords[i].x.toFixed(1));
      text.setAttribute("y", (coords[i].y + (coords[i].y < cy ? -9 : 14)).toFixed(1));
      text.setAttribute("text-anchor", "middle");
      text.textContent = nb.name.length > 14 ? `${nb.name.slice(0, 13)}…` : nb.name;

      g.append(circle, text);
      svgEl.appendChild(g);
    });

    // Center active note node
    const centerG = document.createElementNS(ns, "g");
    centerG.setAttribute("class", "local-graph-node is-center");
    const centerCircle = document.createElementNS(ns, "circle");
    centerCircle.setAttribute("cx", String(cx));
    centerCircle.setAttribute("cy", String(cy));
    centerCircle.setAttribute("r", "7");
    const centerLabel = document.createElementNS(ns, "text");
    centerLabel.setAttribute("x", String(cx));
    centerLabel.setAttribute("y", String(cy + 18));
    centerLabel.setAttribute("text-anchor", "middle");
    const baseName = note.name.replace(/\.md$/i, "");
    centerLabel.textContent = baseName.length > 18 ? `${baseName.slice(0, 17)}…` : baseName;
    centerG.append(centerCircle, centerLabel);
    svgEl.appendChild(centerG);

    card.appendChild(svgEl);
    section.body.appendChild(card);
    return section.el;
  }

  private makeSection(title: string, count: number): { el: HTMLElement; body: HTMLElement } {
    const el = document.createElement("section");
    el.className = "info-section";

    const head = document.createElement("div");
    head.className = "info-section-head";

    const titleEl = document.createElement("h3");
    titleEl.textContent = title;

    const badge = document.createElement("span");
    badge.className = "info-count";
    badge.textContent = String(count);

    head.append(titleEl, badge);

    const body = document.createElement("div");
    body.className = "info-section-body";

    el.append(head, body);
    return { el, body };
  }

  private renderPropValue(container: HTMLElement, key: string, value: unknown): void {
    if (Array.isArray(value)) {
      const wrap = document.createElement("div");
      wrap.className = "prop-chips";
      for (const item of value) {
        const chip = document.createElement("span");
        chip.className = "prop-chip";
        const text = String(item);
        if (key.toLowerCase() === "tags") {
          chip.classList.add("is-clickable");
          chip.textContent = `#${text.replace(/^#/, "")}`;
          chip.addEventListener("click", () => this.cb.onSelectTag(text.replace(/^#/, "")));
        } else {
          chip.textContent = text;
        }
        wrap.appendChild(chip);
      }
      container.appendChild(wrap);
      return;
    }

    if (value === null || value === undefined) {
      container.textContent = "—";
      return;
    }

    if (typeof value === "object") {
      container.textContent = JSON.stringify(value);
      return;
    }

    container.textContent = String(value);
  }
}
