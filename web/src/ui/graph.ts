import { icons } from "../icons";
import type { GraphEdge, GraphNode, GraphResponse } from "../types";

export interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

export interface GraphFilterOptions {
  query?: string;
  vaultPrefix?: string;
  showOrphans?: boolean;
}

export function filterGraph(data: GraphResponse, opts: GraphFilterOptions = {}): GraphResponse {
  const prefix = (opts.vaultPrefix || "").replace(/^\/+|\/+$/g, "");
  const rawQuery = (opts.query || "").trim().toLowerCase();
  const terms = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
  const showOrphans = opts.showOrphans !== false;

  // Step 1: Scope to active sub-vault + query match
  const matched = data.nodes.filter((n) => {
    if (prefix && n.path !== prefix && !n.path.startsWith(`${prefix}/`)) {
      return false;
    }
    if (terms.length === 0) return true;
    const hayName = n.name.toLowerCase();
    const hayPath = n.path.toLowerCase();
    const hayFolder = n.folder.toLowerCase();
    const hayTags = n.tags.map((t) => `#${t.toLowerCase()}`);
    return terms.every((term) => {
      if (term.startsWith("#")) {
        return hayTags.some((t) => t === term || t.startsWith(`${term}/`) || t.includes(term));
      }
      return (
        hayName.includes(term) ||
        hayPath.includes(term) ||
        hayFolder.includes(term) ||
        hayTags.some((t) => t.includes(term))
      );
    });
  });

  const allowedIds = new Set(matched.map((n) => n.id));
  const filteredEdges = data.edges.filter(
    (e) => allowedIds.has(e.source) && allowedIds.has(e.target),
  );

  // Recompute degree within the visible subgraph
  const degree = new Map<string, number>();
  for (const e of filteredEdges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  let nodes = matched.map((n) => ({
    ...n,
    linkCount: degree.get(n.id) ?? 0,
  }));

  if (!showOrphans) {
    nodes = nodes.filter((n) => n.linkCount > 0);
  }

  const finalIds = new Set(nodes.map((n) => n.id));
  const edges = filteredEdges.filter((e) => finalIds.has(e.source) && finalIds.has(e.target));

  return { nodes, edges };
}

export function buildAdjacency(edges: GraphEdge[]): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  const add = (a: string, b: string) => {
    let set = adj.get(a);
    if (!set) {
      set = new Set<string>();
      adj.set(a, set);
    }
    set.add(b);
  };
  for (const e of edges) {
    add(e.source, e.target);
    add(e.target, e.source);
  }
  return adj;
}

export function nodeRadius(linkCount: number): number {
  return Math.min(13, 4.5 + Math.sqrt(Math.max(0, linkCount)) * 2.1);
}

/**
 * Deterministic golden-angle spiral initialization clustered gently by top-level folder
 * so the force simulation settles quickly without tangling.
 */
export function initSimNodes(nodes: GraphNode[]): SimNode[] {
  const sorted = [...nodes].sort((a, b) => {
    if (a.folder !== b.folder) return a.folder.localeCompare(b.folder);
    return a.name.localeCompare(b.name);
  });
  const golden = Math.PI * (3 - Math.sqrt(5));
  const spread = Math.max(18, Math.min(36, 280 / Math.sqrt(Math.max(1, sorted.length))));
  return sorted.map((n, i) => {
    const r = spread * Math.sqrt(i + 0.5);
    const theta = i * golden;
    return {
      ...n,
      x: Math.cos(theta) * r,
      y: Math.sin(theta) * r,
      vx: 0,
      vy: 0,
      radius: nodeRadius(n.linkCount),
    };
  });
}

export function stepForceSimulation(
  nodes: SimNode[],
  edges: GraphEdge[],
  alpha: number,
  pinnedId: string | null = null,
): void {
  const n = nodes.length;
  if (n === 0 || alpha <= 0.001) return;

  const nodeById = new Map<string, SimNode>();
  for (const node of nodes) {
    nodeById.set(node.id, node);
  }

  // Repulsion (spatial grid acceleration for large vaults so 500+ notes stay 60fps)
  const repulsion = 2600;
  const maxDist = 260;
  const maxDistSq = maxDist * maxDist;

  if (n <= 180) {
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let distSq = dx * dx + dy * dy;
        if (distSq < 1) {
          dx = (i % 2 === 0 ? 1 : -1) * 0.5;
          dy = (j % 2 === 0 ? 1 : -1) * 0.5;
          distSq = dx * dx + dy * dy;
        }
        const force = (repulsion * alpha) / (distSq + 64);
        const dist = Math.sqrt(distSq);
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }
  } else {
    const cellSize = maxDist;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const cx = Math.floor(nodes[i].x / cellSize);
      const cy = Math.floor(nodes[i].y / cellSize);
      const key = `${cx},${cy}`;
      let bucket = grid.get(key);
      if (!bucket) {
        bucket = [];
        grid.set(key, bucket);
      }
      bucket.push(i);
    }
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      const cx = Math.floor(a.x / cellSize);
      const cy = Math.floor(a.y / cellSize);
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const bucket = grid.get(`${gx},${gy}`);
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            const b = nodes[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let distSq = dx * dx + dy * dy;
            if (distSq > maxDistSq) continue;
            if (distSq < 1) {
              dx = 0.5;
              dy = -0.5;
              distSq = 0.5;
            }
            const force = (repulsion * alpha) / (distSq + 64);
            const dist = Math.sqrt(distSq);
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx -= fx;
            a.vy -= fy;
            b.vx += fx;
            b.vy += fy;
          }
        }
      }
    }
  }

  // Spring attraction along edges
  const restLen = 84;
  const springK = 0.045;
  for (const e of edges) {
    const a = nodeById.get(e.source);
    const b = nodeById.get(e.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.sqrt(dx * dx + dy * dy) || 0.001;
    const stretch = dist - restLen;
    const force = stretch * springK * alpha;
    const fx = (dx / dist) * force;
    const fy = (dy / dist) * force;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }

  // Gentle center gravity + velocity damping
  const gravity = 0.018 * alpha;
  const damping = 0.82;
  const maxSpeed = 28;
  for (const node of nodes) {
    if (node.id === pinnedId) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx = (node.vx - node.x * gravity) * damping;
    node.vy = (node.vy - node.y * gravity) * damping;
    const speed = Math.hypot(node.vx, node.vy);
    if (speed > maxSpeed) {
      node.vx = (node.vx / speed) * maxSpeed;
      node.vy = (node.vy / speed) * maxSpeed;
    }
    node.x += node.vx;
    node.y += node.vy;
  }
}

export function hitTestNode(
  nodes: SimNode[],
  worldX: number,
  worldY: number,
  scale: number,
): SimNode | null {
  const pad = Math.max(4, 6 / Math.max(scale, 0.25));
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const hitR = n.radius + pad;
    const dx = worldX - n.x;
    const dy = worldY - n.y;
    if (dx * dx + dy * dy <= hitR * hitR) {
      return n;
    }
  }
  return null;
}

interface GraphPalette {
  bg: string;
  accent: string;
  textPrimary: string;
  textMuted: string;
  textFaint: string;
  border: string;
  nodeFill: string;
  fontFamily: string;
}

function readThemePalette(): GraphPalette {
  const styles = getComputedStyle(document.documentElement);
  const pick = (prop: string, fallback: string) => styles.getPropertyValue(prop).trim() || fallback;
  const bodyFont = document.body ? getComputedStyle(document.body).fontFamily.trim() : "";
  return {
    bg: pick("--bg-canvas", "#ffffff"),
    accent: pick("--accent", "#0d8a80"),
    textPrimary: pick("--text-primary", "#1a1d21"),
    textMuted: pick("--text-muted", "#6b7280"),
    textFaint: pick("--text-faint", "#9ca3af"),
    border: pick("--border", "#d1d5db"),
    nodeFill: pick("--text-muted", "#6b7280"),
    fontFamily: bodyFont || "-apple-system, BlinkMacSystemFont, Inter, sans-serif",
  };
}

export interface GraphViewOptions {
  onOpenNote: (path: string) => void;
  onRefresh?: () => Promise<GraphResponse | null>;
}

export class GraphView {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null = null;
  private filterInput: HTMLInputElement;
  private orphansBtn: HTMLButtonElement;
  private labelsBtn: HTMLButtonElement;
  private statsEl: HTMLElement;
  private tooltipEl: HTMLElement;
  private emptyEl: HTMLElement;
  private resizeObserver: ResizeObserver | null = null;

  private rawData: GraphResponse = { nodes: [], edges: [] };
  private simNodes: SimNode[] = [];
  private simEdges: GraphEdge[] = [];
  private nodeMap = new Map<string, SimNode>();
  private adjacency = new Map<string, Set<string>>();

  private vaultPrefix = "";
  private activeNotePath: string | null = null;
  private query = "";
  private showOrphans = true;
  private alwaysShowLabels = false;

  // Camera transform (world -> screen: sx = x * scale + panX)
  private panX = 0;
  private panY = 0;
  private scale = 1;
  private width = 800;
  private height = 600;
  private alpha = 0;
  private rafId: number | null = null;
  private palette: GraphPalette = readThemePalette();

  // Pointer interaction state
  private hoveredId: string | null = null;
  private draggingNodeId: string | null = null;
  private isPanning = false;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private movedBeyondClick = false;
  private active = false;

  constructor(
    private root: HTMLElement,
    private opts: GraphViewOptions,
  ) {
    this.root.innerHTML = "";

    const stage = document.createElement("div");
    stage.className = "graph-stage";

    this.canvas = document.createElement("canvas");
    this.canvas.className = "graph-canvas";
    this.canvas.setAttribute("aria-label", "Vault note graph");

    // Floating top-left toolbar
    const toolbar = document.createElement("div");
    toolbar.className = "graph-toolbar";

    const searchWrap = document.createElement("div");
    searchWrap.className = "graph-search-wrap";
    const searchIcon = document.createElement("span");
    searchIcon.className = "graph-search-icon";
    searchIcon.innerHTML = icons.search;
    this.filterInput = document.createElement("input");
    this.filterInput.type = "search";
    this.filterInput.className = "graph-filter-input";
    this.filterInput.placeholder = "Filter notes or #tags…";
    this.filterInput.setAttribute("aria-label", "Filter graph nodes");
    this.filterInput.addEventListener("input", () => {
      this.query = this.filterInput.value;
      this.rebuildSimulation();
    });
    searchWrap.append(searchIcon, this.filterInput);

    this.orphansBtn = document.createElement("button");
    this.orphansBtn.type = "button";
    this.orphansBtn.className = "graph-chip is-active";
    this.orphansBtn.textContent = "Orphans";
    this.orphansBtn.title = "Show or hide notes with no links";
    this.orphansBtn.addEventListener("click", () => {
      this.showOrphans = !this.showOrphans;
      this.orphansBtn.classList.toggle("is-active", this.showOrphans);
      this.rebuildSimulation();
    });

    this.labelsBtn = document.createElement("button");
    this.labelsBtn.type = "button";
    this.labelsBtn.className = "graph-chip";
    this.labelsBtn.textContent = "Labels";
    this.labelsBtn.title = "Always display note labels";
    this.labelsBtn.addEventListener("click", () => {
      this.alwaysShowLabels = !this.alwaysShowLabels;
      this.labelsBtn.classList.toggle("is-active", this.alwaysShowLabels);
      this.renderFrame();
    });

    this.statsEl = document.createElement("span");
    this.statsEl.className = "graph-stats";

    toolbar.append(searchWrap, this.orphansBtn, this.labelsBtn, this.statsEl);

    // Floating bottom-right zoom controls
    const controls = document.createElement("div");
    controls.className = "graph-controls";

    const makeCtrl = (label: string, title: string, onClick: () => void) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "graph-ctrl-btn";
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener("click", onClick);
      return btn;
    };

    controls.append(
      makeCtrl("+", "Zoom in", () => this.zoomBy(1.25)),
      makeCtrl("−", "Zoom out", () => this.zoomBy(0.8)),
      makeCtrl("Fit", "Fit graph to view", () => this.fitToView()),
      makeCtrl("Reset", "Re-run physics layout", () => this.rebuildSimulation()),
    );

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "graph-tooltip is-hidden";

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "graph-empty is-hidden";

    stage.append(this.canvas, toolbar, controls, this.tooltipEl, this.emptyEl);
    this.root.appendChild(stage);

    this.bindPointerEvents();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.resizeCanvas();
        this.renderFrame();
      });
      this.resizeObserver.observe(stage);
    }
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.palette = readThemePalette();
      this.resizeCanvas();
      this.fitToView();
      this.ensureLoop();
    } else if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  refreshTheme(): void {
    this.palette = readThemePalette();
    if (this.active) {
      this.renderFrame();
    }
  }

  setData(data: GraphResponse, opts: { vaultPrefix?: string; activeNotePath?: string | null } = {}): void {
    this.rawData = data;
    if (opts.vaultPrefix !== undefined) this.vaultPrefix = opts.vaultPrefix;
    if (opts.activeNotePath !== undefined) this.activeNotePath = opts.activeNotePath;
    this.palette = readThemePalette();
    this.rebuildSimulation();
  }

  setActiveNote(path: string | null): void {
    this.activeNotePath = path;
    if (this.active) {
      this.renderFrame();
    }
  }

  destroy(): void {
    this.active = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private rebuildSimulation(): void {
    const filtered = filterGraph(this.rawData, {
      query: this.query,
      vaultPrefix: this.vaultPrefix,
      showOrphans: this.showOrphans,
    });

    this.simNodes = initSimNodes(filtered.nodes);
    this.simEdges = filtered.edges;
    this.nodeMap = new Map(this.simNodes.map((n) => [n.id, n]));
    this.adjacency = buildAdjacency(this.simEdges);
    this.hoveredId = null;
    this.draggingNodeId = null;
    this.tooltipEl.classList.add("is-hidden");

    // Pre-settle a small batch of iterations synchronously so the graph opens looking structured
    let warmAlpha = 1;
    const warmSteps = this.simNodes.length > 250 ? 25 : 45;
    for (let i = 0; i < warmSteps; i++) {
      stepForceSimulation(this.simNodes, this.simEdges, warmAlpha);
      warmAlpha *= 0.96;
    }
    this.alpha = 0.55;

    this.statsEl.textContent = `${this.simNodes.length} notes · ${this.simEdges.length} links`;
    if (this.simNodes.length === 0) {
      this.emptyEl.textContent = this.query
        ? `No notes match "${this.query}".`
        : this.showOrphans
          ? "No notes in this vault yet."
          : "No linked notes yet. Enable Orphans to show unlinked notes.";
      this.emptyEl.classList.remove("is-hidden");
    } else {
      this.emptyEl.classList.add("is-hidden");
    }

    this.resizeCanvas();
    this.fitToView();
    if (this.active) {
      this.ensureLoop();
    }
  }

  private ensureContext(): CanvasRenderingContext2D | null {
    if (!this.ctx) {
      try {
        this.ctx = this.canvas.getContext("2d");
      } catch {
        this.ctx = null;
      }
    }
    return this.ctx;
  }

  private resizeCanvas(): void {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect?.width || 800));
    const h = Math.max(1, Math.floor(rect?.height || 600));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = w;
    this.height = h;
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    const ctx = this.active ? this.ensureContext() : this.ctx;
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  private fitToView(): void {
    if (this.simNodes.length === 0) {
      this.scale = 1;
      this.panX = this.width / 2;
      this.panY = this.height / 2;
      this.renderFrame();
      return;
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of this.simNodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    const spanX = Math.max(80, maxX - minX + 120);
    const spanY = Math.max(80, maxY - minY + 140);
    const padX = Math.max(120, this.width - 80);
    const padY = Math.max(120, this.height - 120);
    this.scale = Math.max(0.2, Math.min(1.65, Math.min(padX / spanX, padY / spanY)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    this.panX = this.width / 2 - cx * this.scale;
    this.panY = this.height / 2 - cy * this.scale;
    this.renderFrame();
  }

  private zoomBy(factor: number, screenX = this.width / 2, screenY = this.height / 2): void {
    const nextScale = Math.max(0.15, Math.min(4, this.scale * factor));
    const worldX = (screenX - this.panX) / this.scale;
    const worldY = (screenY - this.panY) / this.scale;
    this.scale = nextScale;
    this.panX = screenX - worldX * this.scale;
    this.panY = screenY - worldY * this.scale;
    this.renderFrame();
  }

  private screenToWorld(clientX: number, clientY: number): { x: number; y: number; sx: number; sy: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.panX) / this.scale,
      y: (sy - this.panY) / this.scale,
      sx,
      sy,
    };
  }

  private bindPointerEvents(): void {
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.canvas.setPointerCapture?.(e.pointerId);
      const pt = this.screenToWorld(e.clientX, e.clientY);
      this.pointerDownX = pt.sx;
      this.pointerDownY = pt.sy;
      this.lastPointerX = pt.sx;
      this.lastPointerY = pt.sy;
      this.movedBeyondClick = false;

      const hit = hitTestNode(this.simNodes, pt.x, pt.y, this.scale);
      if (hit) {
        this.draggingNodeId = hit.id;
        this.hoveredId = hit.id;
        this.alpha = Math.max(this.alpha, 0.25);
        this.ensureLoop();
      } else {
        this.isPanning = true;
      }
      this.canvas.classList.add("is-grabbing");
    });

    this.canvas.addEventListener("pointermove", (e) => {
      const pt = this.screenToWorld(e.clientX, e.clientY);
      if (this.draggingNodeId) {
        if (Math.hypot(pt.sx - this.pointerDownX, pt.sy - this.pointerDownY) > 5) {
          this.movedBeyondClick = true;
        }
        const node = this.nodeMap.get(this.draggingNodeId);
        if (node) {
          node.x = pt.x;
          node.y = pt.y;
          node.vx = 0;
          node.vy = 0;
          this.alpha = Math.max(this.alpha, 0.18);
          this.ensureLoop();
          this.renderFrame();
        }
        this.updateTooltip(node ?? null, pt.sx, pt.sy);
        return;
      }

      if (this.isPanning) {
        const dx = pt.sx - this.lastPointerX;
        const dy = pt.sy - this.lastPointerY;
        if (Math.hypot(pt.sx - this.pointerDownX, pt.sy - this.pointerDownY) > 5) {
          this.movedBeyondClick = true;
        }
        this.panX += dx;
        this.panY += dy;
        this.lastPointerX = pt.sx;
        this.lastPointerY = pt.sy;
        this.renderFrame();
        return;
      }

      const hit = hitTestNode(this.simNodes, pt.x, pt.y, this.scale);
      const nextHover = hit ? hit.id : null;
      this.canvas.style.cursor = hit ? "pointer" : "grab";
      if (nextHover !== this.hoveredId) {
        this.hoveredId = nextHover;
        this.renderFrame();
      }
      this.updateTooltip(hit, pt.sx, pt.sy);
    });

    const endDrag = (e: PointerEvent) => {
      if (this.draggingNodeId && !this.movedBeyondClick) {
        const node = this.nodeMap.get(this.draggingNodeId);
        if (node) {
          this.opts.onOpenNote(node.path);
        }
      }
      this.draggingNodeId = null;
      this.isPanning = false;
      this.canvas.classList.remove("is-grabbing");
      try {
        this.canvas.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore if not captured
      }
    };

    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
    this.canvas.addEventListener("pointerleave", () => {
      if (!this.draggingNodeId) {
        this.hoveredId = null;
        this.tooltipEl.classList.add("is-hidden");
        this.renderFrame();
      }
    });

    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const pt = this.screenToWorld(e.clientX, e.clientY);
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.zoomBy(factor, pt.sx, pt.sy);
      },
      { passive: false },
    );
  }

  private updateTooltip(node: SimNode | null, sx: number, sy: number): void {
    if (!node) {
      this.tooltipEl.classList.add("is-hidden");
      return;
    }
    const metaParts: string[] = [];
    if (node.folder) metaParts.push(node.folder);
    metaParts.push(`${node.linkCount} ${node.linkCount === 1 ? "link" : "links"}`);
    if (node.tags.length > 0) {
      metaParts.push(node.tags.slice(0, 3).map((t) => `#${t}`).join(" "));
    }

    this.tooltipEl.innerHTML = "";
    const title = document.createElement("div");
    title.className = "graph-tooltip-title";
    title.textContent = node.name;
    const sub = document.createElement("div");
    sub.className = "graph-tooltip-sub";
    sub.textContent = metaParts.join(" · ");
    this.tooltipEl.append(title, sub);

    const left = Math.min(this.width - 230, Math.max(12, sx + 14));
    const top = Math.min(this.height - 64, Math.max(54, sy + 14));
    this.tooltipEl.style.left = `${left}px`;
    this.tooltipEl.style.top = `${top}px`;
    this.tooltipEl.classList.remove("is-hidden");
  }

  private ensureLoop(): void {
    if (this.rafId !== null || !this.active) return;
    const tick = () => {
      this.rafId = null;
      if (!this.active) return;
      if (this.alpha > 0.008) {
        stepForceSimulation(this.simNodes, this.simEdges, this.alpha, this.draggingNodeId);
        this.alpha *= 0.965;
        this.renderFrame();
        this.rafId = requestAnimationFrame(tick);
      } else {
        this.alpha = 0;
        this.renderFrame();
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private renderFrame(): void {
    if (!this.active) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const { width, height, palette } = this;

    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(this.panX, this.panY);
    ctx.scale(this.scale, this.scale);

    const focusId = this.hoveredId;
    const focusNeighbors = focusId ? this.adjacency.get(focusId) : null;

    // 1. Edges
    for (const e of this.simEdges) {
      const a = this.nodeMap.get(e.source);
      const b = this.nodeMap.get(e.target);
      if (!a || !b) continue;
      const isHighlighted = focusId !== null && (e.source === focusId || e.target === focusId);

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      if (isHighlighted) {
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = Math.max(1.2, 1.8 / Math.sqrt(this.scale));
        ctx.globalAlpha = 0.85;
      } else {
        ctx.strokeStyle = palette.border;
        ctx.lineWidth = Math.max(0.7, 1 / Math.sqrt(this.scale));
        ctx.globalAlpha = focusId ? 0.18 : 0.65;
      }
      ctx.stroke();
    }

    // 2. Nodes
    for (const node of this.simNodes) {
      const isHovered = node.id === focusId;
      const isNeighbor = Boolean(focusNeighbors?.has(node.id));
      const isActiveNote = node.path === this.activeNotePath;
      const dimmed = focusId !== null && !isHovered && !isNeighbor;

      ctx.globalAlpha = dimmed ? 0.22 : 1;

      if (isHovered || isActiveNote) {
        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius + 4, 0, Math.PI * 2);
        ctx.fillStyle = palette.accent;
        ctx.globalAlpha = dimmed ? 0.1 : 0.2;
        ctx.fill();
        ctx.globalAlpha = dimmed ? 0.22 : 1;
      }

      ctx.beginPath();
      ctx.arc(node.x, node.y, isHovered ? node.radius + 1.5 : node.radius, 0, Math.PI * 2);
      ctx.fillStyle =
        isHovered || isNeighbor || isActiveNote
          ? palette.accent
          : node.linkCount > 0
            ? palette.textMuted
            : palette.textFaint;
      ctx.fill();

      ctx.lineWidth = 1.2 / Math.max(0.6, Math.sqrt(this.scale));
      ctx.strokeStyle = palette.bg;
      ctx.stroke();
    }

    // 3. Labels
    const fontSize = Math.max(10, Math.min(13, 11.5 / Math.pow(this.scale, 0.35)));
    ctx.font = `500 ${fontSize}px ${palette.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    const showDensityLabels = this.alwaysShowLabels || this.scale >= 0.85;
    for (const node of this.simNodes) {
      const isHovered = node.id === focusId;
      const isNeighbor = Boolean(focusNeighbors?.has(node.id));
      const isActiveNote = node.path === this.activeNotePath;
      const showLabel =
        isHovered ||
        isNeighbor ||
        isActiveNote ||
        (showDensityLabels && (this.alwaysShowLabels || this.scale >= 1.15 || node.linkCount >= 2));

      if (!showLabel) continue;
      if (focusId && !isHovered && !isNeighbor) continue;

      const label = node.name.length > 26 ? `${node.name.slice(0, 25)}…` : node.name;
      ctx.globalAlpha = isHovered || isActiveNote ? 1 : isNeighbor ? 0.92 : 0.78;
      ctx.fillStyle = isHovered || isActiveNote ? palette.textPrimary : palette.textMuted;
      ctx.fillText(label, node.x, node.y + node.radius + 4);
    }

    ctx.restore();
  }
}
