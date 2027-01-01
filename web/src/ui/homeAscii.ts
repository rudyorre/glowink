export type ActiveHomeAsciiStyleId = "drip" | "curtain" | "squids" | "pool";
export type HomeAsciiStyleId = "off" | ActiveHomeAsciiStyleId;

export interface HomeAsciiPreset {
  id: ActiveHomeAsciiStyleId;
  name: string;
  description: string;
  glyph: string;
}

export const STORAGE_HOME_ASCII = "glowink.homeAscii";
export const DEFAULT_HOME_ASCII: HomeAsciiStyleId = "drip";

export const HOME_ASCII_STYLES: readonly HomeAsciiPreset[] = [
  {
    id: "drip",
    name: "Dripping Ink Sac",
    description: "Logo-derived ASCII sac with slow viscous drips",
    glyph: ".#*=+",
  },
  {
    id: "curtain",
    name: "Ink Curtain",
    description: "Slow vertical filaments over a subtle logo lattice",
    glyph: ": | o",
  },
  {
    id: "squids",
    name: "Glow Squids",
    description: "Swimming articulated ASCII squids & ink puffs",
    glyph: "/*+*\\",
  },
  {
    id: "pool",
    name: "Ink Pool",
    description: "Concentric ASCII ripples over a submerged sac",
    glyph: "~-+-~",
  },
] as const;

const ACTIVE_STYLE_SET = new Set<string>(HOME_ASCII_STYLES.map((s) => s.id));

export function isHomeAsciiStyleId(value: string | null | undefined): value is HomeAsciiStyleId {
  return value === "off" || (typeof value === "string" && ACTIVE_STYLE_SET.has(value));
}

export function resolveHomeAsciiStyle(stored: string | null | undefined): HomeAsciiStyleId {
  return isHomeAsciiStyleId(stored) ? stored : DEFAULT_HOME_ASCII;
}

// Luminance map derived directly from web/public/favicon.svg (16x16 Minecraft Glow Ink Sac).
// 0 = empty, 1 = dark outline, 2 = deep teal, 3 = mid teal, 4 = glow cyan, 5 = bright core, 6 = sparkle.
export const LOGO_GRID: readonly string[] = [
  "................",
  "........1.......",
  ".......121......",
  ".......141...6..",
  "......12321.....",
  "..6..1254221....",
  "....125533121...",
  "....125434521...",
  "...12434554211..",
  "...12332445211..",
  "...12233122211..",
  "....124332211...",
  ".....1133111..6.",
  "......11111.....",
  "................",
  "................",
];

export const MINI_SAC: readonly string[] = [
  "....1....",
  "...141..6",
  "..15321..",
  ".6154521.",
  ".1435541.",
  ".1234321.",
  "..13321..",
  "...111.6.",
  ".........",
];

export function sampleLogoGrid(grid: readonly string[], x: number, y: number): number {
  if (y < 0 || y >= grid.length) return 0;
  const row = grid[y];
  if (x < 0 || x >= row.length) return 0;
  const ch = row.charCodeAt(x);
  return ch >= 49 && ch <= 54 ? ch - 48 : 0;
}

type Rgb = [number, number, number];

interface AsciiPalette {
  isDark: boolean;
  baseInk: Rgb;
  glowInk: Rgb;
  alphaScale: number;
  fontFamily: string;
}

interface CardBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  valid: boolean;
}

interface PointerState {
  col: number;
  row: number;
  active: boolean;
  strength: number;
  lastRippleCol: number;
  lastRippleRow: number;
}

interface FallingDrop {
  col: number;
  row: number;
  vy: number;
  vx: number;
  amp: number;
}

interface FloorSplash {
  col: number;
  row: number;
  age: number;
  amp: number;
}

interface CurtainFilament {
  col: number;
  row: number;
  speed: number;
  len: number;
  offsetX: number;
}

interface ShimmerWave {
  col: number;
  row: number;
  age: number;
}

interface SquidEntity {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: "lg" | "md" | "sm";
  phase: number;
  depthAlpha: number;
  boost: number;
}

interface InkPuff {
  x: number;
  y: number;
  age: number;
  seed: number;
}

interface Spore {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  ch: string;
}

interface PoolRipple {
  col: number;
  row: number;
  age: number;
  strength: number;
  maxAge: number;
}

interface PoolDrop {
  col: number;
  row: number;
  targetRow: number;
  vy: number;
  strength: number;
}

const FRAME_INTERVAL_MS = 33; // ~30 fps for calm ambient motion
const CELL_W = 7.6;
const CELL_H = 13.4;
const FONT_SIZE_PX = 12;

function parseCssColor(raw: string, fallback: Rgb): Rgb {
  const s = raw.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
    if (full.length >= 6) {
      const r = Number.parseInt(full.slice(0, 2), 16);
      const g = Number.parseInt(full.slice(2, 4), 16);
      const b = Number.parseInt(full.slice(4, 6), 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b];
      }
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  return fallback;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

function rgba(rgb: Rgb, a: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a.toFixed(3)})`;
}

function hash2d(c: number, r: number): number {
  const v = Math.sin(c * 12.9898 + r * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('button, a, input, select, textarea, label, [role="button"]'));
}

export class HomeAsciiBackground {
  private style: HomeAsciiStyleId;
  private active = false;
  private destroyed = false;
  private reducedMotion = false;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private motionQuery: MediaQueryList | null = null;

  private width = 0;
  private height = 0;
  private cols = 0;
  private rows = 0;
  private cardBox: CardBox = { left: 0, right: 0, top: 0, bottom: 0, valid: false };
  private palette: AsciiPalette = {
    isDark: false,
    baseInk: [80, 110, 112],
    glowInk: [13, 138, 128],
    alphaScale: 1.35,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  };

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private elapsed = 4.9;
  private pointer: PointerState = {
    col: -999,
    row: -999,
    active: false,
    strength: 0,
    lastRippleCol: -999,
    lastRippleRow: -999,
  };

  // Per-style simulation state
  private userDrops: FallingDrop[] = [];
  private splashes: FloorSplash[] = [];
  private curtainFilaments: CurtainFilament[] = [];
  private shimmerWaves: ShimmerWave[] = [];
  private squids: SquidEntity[] = [];
  private inkPuffs: InkPuff[] = [];
  private spores: Spore[] = [];
  private poolRipples: PoolRipple[] = [];
  private poolDrops: PoolDrop[] = [];
  private nextPoolDropAt = 1.4;
  private initializedStyle: ActiveHomeAsciiStyleId | null = null;
  private initializedGridKey = "";

  private onPointerMoveBound = (e: PointerEvent) => this.handlePointerMove(e);
  private onPointerDownBound = (e: PointerEvent) => this.handlePointerDown(e);
  private onPointerLeaveBound = () => this.handlePointerLeave();
  private onVisibilityChangeBound = () => this.syncLoop();
  private onMotionChangeBound = (e: MediaQueryListEvent) => {
    this.reducedMotion = e.matches;
    this.syncLoop();
    if (this.active && this.style !== "off") {
      this.renderFrame();
    }
  };

  constructor(
    private container: HTMLElement,
    initialStyle: HomeAsciiStyleId = DEFAULT_HOME_ASCII,
  ) {
    this.style = initialStyle;
    if (typeof window.matchMedia === "function") {
      this.motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotion = this.motionQuery.matches;
      this.motionQuery.addEventListener?.("change", this.onMotionChangeBound);
    }
    document.addEventListener("visibilitychange", this.onVisibilityChangeBound);
    this.applyStyleMount();
  }

  getStyle(): HomeAsciiStyleId {
    return this.style;
  }

  setStyle(style: HomeAsciiStyleId): void {
    if (this.destroyed) return;
    if (this.style === style && (style === "off" || this.canvas)) return;
    this.style = style;
    this.initializedStyle = null;
    this.applyStyleMount();
    if (this.active && this.style !== "off") {
      this.refreshLayout();
      this.renderFrame();
    }
    this.syncLoop();
  }

  setActive(active: boolean): void {
    if (this.destroyed) return;
    this.active = active;
    if (active && this.style !== "off") {
      this.refreshTheme();
      this.refreshLayout();
      this.renderFrame();
    }
    this.syncLoop();
  }

  refreshTheme(): void {
    if (this.destroyed) return;
    this.palette = this.readPalette();
    if (this.active && this.style !== "off") {
      this.renderFrame();
    }
  }

  refreshLayout(): void {
    if (this.destroyed || !this.canvas) return;
    this.measureGeometry();
    this.ensureStyleState();
    if (this.active && this.style !== "off") {
      this.renderFrame();
    }
  }

  triggerInteraction(col: number, row: number): void {
    if (this.destroyed || this.style === "off" || this.cols <= 0 || this.rows <= 0) return;
    this.ensureStyleState();
    this.spawnClickEffect(col, row);
    if (this.active) {
      this.renderFrame();
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopLoop();
    this.unmountCanvas();
    document.removeEventListener("visibilitychange", this.onVisibilityChangeBound);
    this.motionQuery?.removeEventListener?.("change", this.onMotionChangeBound);
    this.motionQuery = null;
  }

  private applyStyleMount(): void {
    if (this.style === "off") {
      this.stopLoop();
      this.unmountCanvas();
      this.container.classList.remove("has-ascii-bg");
      delete this.container.dataset.asciiStyle;
      return;
    }

    this.container.classList.add("has-ascii-bg");
    this.container.dataset.asciiStyle = this.style;

    if (!this.canvas) {
      const canvas = document.createElement("canvas");
      canvas.className = "home-ascii-canvas";
      canvas.setAttribute("aria-hidden", "true");
      this.container.prepend(canvas);
      this.canvas = canvas;
      this.ctx = null;

      this.container.addEventListener("pointermove", this.onPointerMoveBound);
      this.container.addEventListener("pointerdown", this.onPointerDownBound);
      this.container.addEventListener("pointerleave", this.onPointerLeaveBound);

      if (typeof ResizeObserver !== "undefined") {
        this.resizeObserver = new ResizeObserver(() => {
          this.measureGeometry();
          this.ensureStyleState();
          if (this.active && this.style !== "off") {
            this.renderFrame();
          }
        });
        this.resizeObserver.observe(this.container);
      }
    }

    this.palette = this.readPalette();
    this.measureGeometry();
    this.ensureStyleState();
  }

  private unmountCanvas(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.container.removeEventListener("pointermove", this.onPointerMoveBound);
    this.container.removeEventListener("pointerdown", this.onPointerDownBound);
    this.container.removeEventListener("pointerleave", this.onPointerLeaveBound);
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
  }

  private readPalette(): AsciiPalette {
    const root = document.documentElement;
    const isDark = root.dataset.theme === "dark";
    const cs = window.getComputedStyle(root);
    const accent = parseCssColor(
      cs.getPropertyValue("--accent"),
      isDark ? [45, 212, 191] : [13, 138, 128],
    );
    const muted = parseCssColor(
      cs.getPropertyValue("--text-muted"),
      isDark ? [132, 139, 156] : [107, 114, 128],
    );
    const secondary = parseCssColor(
      cs.getPropertyValue("--text-secondary"),
      isDark ? [178, 184, 198] : [75, 85, 99],
    );
    const mono =
      cs.getPropertyValue("--font-monospace").trim() ||
      "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

    return {
      isDark,
      baseInk: isDark ? mixRgb(muted, accent, 0.28) : mixRgb(secondary, accent, 0.44),
      glowInk: isDark ? mixRgb(accent, [235, 255, 251], 0.34) : mixRgb(accent, [6, 78, 72], 0.22),
      alphaScale: isDark ? 1.0 : 1.36,
      fontFamily: mono,
    };
  }

  private measureGeometry(): void {
    if (!this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(0, Math.round(rect.width));
    const h = Math.max(0, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
    }

    this.cols = Math.max(0, Math.floor(w / CELL_W));
    this.rows = Math.max(0, Math.floor(h / CELL_H));

    const card = this.container.querySelector<HTMLElement>(".welcome-box");
    if (card && w > 0 && h > 0) {
      const cr = card.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        this.cardBox = {
          left: Math.floor((cr.left - rect.left) / CELL_W),
          right: Math.ceil((cr.right - rect.left) / CELL_W),
          top: Math.floor((cr.top - rect.top) / CELL_H),
          bottom: Math.ceil((cr.bottom - rect.top) / CELL_H),
          valid: true,
        };
        return;
      }
    }
    this.cardBox = { left: 0, right: 0, top: 0, bottom: 0, valid: false };
  }

  private ensureStyleState(): void {
    if (this.style === "off" || this.cols < 8 || this.rows < 6) return;
    const gridKey = `${this.style}:${Math.round(this.cols / 8)}:${Math.round(this.rows / 6)}`;
    if (this.initializedStyle === this.style && this.initializedGridKey === gridKey) return;

    this.initializedStyle = this.style;
    this.initializedGridKey = gridKey;
    const rand = mulberry32(this.style.charCodeAt(0) * 1337 + this.cols * 17 + 77);

    if (this.style === "drip") {
      this.userDrops = [];
      this.splashes = [];
    } else if (this.style === "curtain") {
      this.curtainFilaments = [];
      this.shimmerWaves = [];
      for (let c = 2; c < this.cols - 2; c += 2) {
        if (rand() > 0.72) continue;
        this.curtainFilaments.push({
          col: c,
          row: rand() * (this.rows + 14) - 4,
          speed: 1.5 + rand() * 2.1,
          len: 6 + Math.floor(rand() * 8),
          offsetX: 0,
        });
      }
    } else if (this.style === "squids") {
      this.inkPuffs = [];
      this.spores = [];
      const rightMargin = this.cardBox.valid ? this.cols - this.cardBox.right : Math.round(this.cols * 0.25);
      const belowTop = this.cardBox.valid ? this.cardBox.bottom + 5 : Math.round(this.rows * 0.55);
      const lowerRow = Math.min(this.rows - 8, Math.max(belowTop, Math.round(this.rows * 0.72)));
      const rightAnchorX =
        this.cardBox.valid && rightMargin >= 11
          ? this.cardBox.right + rightMargin * 0.54
          : this.cols * 0.9;
      const leftAnchorX = this.cardBox.valid ? Math.max(4, this.cardBox.left * 0.48) : this.cols * 0.12;

      this.squids = [
        {
          x: this.cols * 0.78,
          y: lowerRow,
          vx: -1.1,
          vy: -0.35,
          size: "lg",
          phase: 0.4,
          depthAlpha: 1.0,
          boost: 0,
        },
        {
          x: this.cols * 0.2,
          y: Math.min(this.rows - 6, lowerRow + 1),
          vx: 1.25,
          vy: -0.25,
          size: "md",
          phase: 2.3,
          depthAlpha: 0.94,
          boost: 0,
        },
        {
          x: rightAnchorX,
          y: Math.max(5, this.rows * 0.28),
          vx: -0.75,
          vy: 0.25,
          size: "md",
          phase: 4.0,
          depthAlpha: 0.84,
          boost: 0,
        },
        {
          x: leftAnchorX,
          y: Math.max(4, this.rows * 0.3),
          vx: 0.65,
          vy: 0.2,
          size: "sm",
          phase: 1.2,
          depthAlpha: 0.8,
          boost: 0,
        },
        {
          x: this.cols * 0.48,
          y: Math.min(this.rows - 4, Math.max(belowTop + 2, this.rows * 0.84)),
          vx: 0.85,
          vy: -0.2,
          size: "sm",
          phase: 3.4,
          depthAlpha: 0.85,
          boost: 0,
        },
      ];
      // Initial subtle ink puff behind hero squid
      this.inkPuffs.push({
        x: this.cols * 0.63,
        y: Math.min(this.rows - 4, lowerRow + 2),
        age: 1.2,
        seed: 1,
      });
    } else if (this.style === "pool") {
      this.poolDrops = [];
      const emb = this.getPoolEmblemAnchor();
      const belowTop = this.cardBox.valid ? this.cardBox.bottom + 5 : Math.round(this.rows * 0.6);
      this.poolRipples = [
        {
          col: this.cols * 0.36,
          row: Math.min(this.rows - 4, Math.max(belowTop + 1, this.rows * 0.78)),
          age: 1.55,
          strength: 1.0,
          maxAge: 5.5,
        },
        {
          col: this.cols * 0.14,
          row: Math.min(this.rows - 4, Math.max(belowTop, this.rows * 0.7)),
          age: 2.4,
          strength: 0.78,
          maxAge: 5.5,
        },
        { col: emb.cx - 1, row: emb.cy + 1, age: 1.75, strength: 0.88, maxAge: 5.5 },
      ];
      this.nextPoolDropAt = this.elapsed + 1.2;
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.style === "off" || !this.active) return;
    const rect = this.container.getBoundingClientRect();
    const col = (e.clientX - rect.left) / CELL_W;
    const row = (e.clientY - rect.top) / CELL_H;
    this.pointer.col = col;
    this.pointer.row = row;
    this.pointer.active = true;
    this.pointer.strength = 1;

    if (!this.reducedMotion && this.style === "pool") {
      const dist = Math.hypot(
        (col - this.pointer.lastRippleCol) * 0.56,
        row - this.pointer.lastRippleRow,
      );
      if (dist >= 4.5 && !this.isInsideCard(col, row)) {
        this.pointer.lastRippleCol = col;
        this.pointer.lastRippleRow = row;
        this.pushPoolRipple(col, row, 0.55, 3.8);
      }
    } else if (!this.reducedMotion && this.style === "squids" && Math.random() < 0.18) {
      if (!this.isInsideCard(col, row) && this.spores.length < 36) {
        this.spores.push({
          x: col,
          y: row,
          vx: (Math.random() - 0.5) * 1.4,
          vy: -0.4 - Math.random() * 0.6,
          age: 0,
          life: 1.6 + Math.random() * 0.9,
          ch: Math.random() > 0.6 ? "+" : ".",
        });
      }
    }
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.style === "off" || !this.active || e.button !== 0) return;
    if (isInteractiveTarget(e.target)) return;
    const rect = this.container.getBoundingClientRect();
    const col = (e.clientX - rect.left) / CELL_W;
    const row = (e.clientY - rect.top) / CELL_H;
    this.pointer.col = col;
    this.pointer.row = row;
    this.pointer.active = true;
    this.pointer.strength = 1;
    this.spawnClickEffect(col, row);
    if (this.reducedMotion) {
      this.renderFrame();
    }
  }

  private handlePointerLeave(): void {
    this.pointer.active = false;
  }

  private isInsideCard(col: number, row: number, pad = 0): boolean {
    if (!this.cardBox.valid) return false;
    return (
      col >= this.cardBox.left - pad &&
      col <= this.cardBox.right + pad &&
      row >= this.cardBox.top - pad &&
      row <= this.cardBox.bottom + pad
    );
  }

  private spawnClickEffect(col: number, row: number): void {
    if (this.style === "drip") {
      const count = 3;
      for (let i = 0; i < count; i++) {
        if (this.userDrops.length >= 24) this.userDrops.shift();
        this.userDrops.push({
          col: col + (i - 1) * 1.6,
          row: Math.min(this.rows - 3, row + (i % 2) * 0.5),
          vy: 3.5 + i * 1.2,
          vx: (i - 1) * 0.6,
          amp: i === 1 ? 1.0 : 0.78,
        });
      }
    } else if (this.style === "curtain") {
      if (this.shimmerWaves.length >= 6) this.shimmerWaves.shift();
      this.shimmerWaves.push({ col, row, age: 0 });
      for (const f of this.curtainFilaments) {
        const dx = f.col - col;
        if (Math.abs(dx) < 8) {
          f.offsetX += Math.sign(dx || 1) * (1 - Math.abs(dx) / 8) * 1.6;
        }
      }
    } else if (this.style === "squids") {
      if (this.inkPuffs.length >= 6) this.inkPuffs.shift();
      this.inkPuffs.push({ x: col, y: row, age: 0, seed: Math.round(this.elapsed * 100) });
      for (const sq of this.squids) {
        const dx = sq.x - col;
        const dy = sq.y - row;
        const dist = Math.hypot(dx * 0.6, dy);
        if (dist < 24) {
          const push = (1 - dist / 24) * 5.2 + 1.8;
          const norm = Math.max(0.5, Math.hypot(dx, dy));
          sq.vx += (dx / norm) * push;
          sq.vy += (dy / norm) * push * 0.7;
          sq.boost = 1.0;
        }
      }
      for (let i = 0; i < 8 && this.spores.length < 44; i++) {
        const ang = (i / 8) * Math.PI * 2;
        this.spores.push({
          x: col,
          y: row,
          vx: Math.cos(ang) * (2.8 + Math.random() * 1.6),
          vy: Math.sin(ang) * (1.4 + Math.random() * 0.9),
          age: 0,
          life: 1.5 + Math.random() * 0.9,
          ch: i % 2 === 0 ? "*" : "+",
        });
      }
    } else if (this.style === "pool") {
      this.pushPoolRipple(col, row, 1.15, 5.8);
    }
  }

  private pushPoolRipple(col: number, row: number, strength: number, maxAge: number): void {
    if (this.poolRipples.length >= 10) this.poolRipples.shift();
    this.poolRipples.push({ col, row, age: 0.05, strength, maxAge });
  }

  private syncLoop(): void {
    const shouldRun =
      !this.destroyed &&
      this.active &&
      this.style !== "off" &&
      !this.reducedMotion &&
      !document.hidden;

    if (shouldRun && this.rafId === null) {
      this.lastFrameMs = 0;
      this.rafId = window.requestAnimationFrame((ts) => this.tick(ts));
    } else if (!shouldRun && this.rafId !== null) {
      this.stopLoop();
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private tick(ts: number): void {
    this.rafId = null;
    if (this.destroyed || !this.active || this.style === "off" || this.reducedMotion || document.hidden) {
      return;
    }

    if (this.lastFrameMs === 0) {
      this.lastFrameMs = ts;
    }
    const deltaMs = ts - this.lastFrameMs;
    if (deltaMs >= FRAME_INTERVAL_MS) {
      const dt = Math.min(0.08, deltaMs / 1000);
      this.lastFrameMs = ts;
      this.step(dt);
      this.renderFrame();
    }

    this.rafId = window.requestAnimationFrame((nextTs) => this.tick(nextTs));
  }

  private step(dt: number): void {
    this.elapsed += dt;
    if (!this.pointer.active && this.pointer.strength > 0) {
      this.pointer.strength = Math.max(0, this.pointer.strength - dt * 1.8);
    }

    if (this.cols < 8 || this.rows < 6) return;

    if (this.style === "drip") {
      const floorRow = this.rows - 2;
      for (let i = this.userDrops.length - 1; i >= 0; i--) {
        const d = this.userDrops[i];
        d.vy = Math.min(22, d.vy + dt * 16);
        if (this.pointer.strength > 0.1) {
          const dx = this.pointer.col - d.col;
          const dy = this.pointer.row - d.row;
          if (Math.hypot(dx * 0.6, dy) < 11) {
            d.vx += Math.sign(dx) * dt * 2.5;
          }
        }
        d.vx *= Math.pow(0.25, dt);
        d.col += d.vx * dt;
        d.row += d.vy * dt;
        if (d.row >= floorRow) {
          if (this.splashes.length >= 16) this.splashes.shift();
          this.splashes.push({ col: Math.round(d.col), row: floorRow, age: 0, amp: d.amp });
          this.userDrops.splice(i, 1);
        }
      }
      for (let i = this.splashes.length - 1; i >= 0; i--) {
        this.splashes[i].age += dt;
        if (this.splashes[i].age > 0.9) this.splashes.splice(i, 1);
      }
    } else if (this.style === "curtain") {
      for (const f of this.curtainFilaments) {
        f.row += f.speed * dt;
        if (f.row - f.len > this.rows + 3) {
          f.row = -2 - Math.random() * 6;
        }
        // Subtle parting near cursor
        if (this.pointer.strength > 0.1) {
          const dx = f.col + f.offsetX - this.pointer.col;
          const dy = f.row - f.len * 0.3 - this.pointer.row;
          const dist = Math.hypot(dx * 0.7, dy);
          if (dist < 8 && Math.abs(dx) > 0.1) {
            f.offsetX += Math.sign(dx) * (1 - dist / 8) * dt * 5;
          }
        }
        f.offsetX *= Math.pow(0.08, dt);
        f.offsetX = Math.max(-2.5, Math.min(2.5, f.offsetX));
      }
      for (let i = this.shimmerWaves.length - 1; i >= 0; i--) {
        this.shimmerWaves[i].age += dt;
        if (this.shimmerWaves[i].age > 3.2) this.shimmerWaves.splice(i, 1);
      }
    } else if (this.style === "squids") {
      for (const sq of this.squids) {
        const pulse = Math.sin(this.elapsed * 2.1 + sq.phase);
        const speedBase = sq.size === "lg" ? 1.55 : sq.size === "md" ? 1.9 : 2.2;
        const thrust = pulse > 0.55 ? 1.55 : 0.72;
        sq.boost = Math.max(0, sq.boost - dt * 1.4);

        // Gentle organic wander
        sq.vx += Math.sin(this.elapsed * 0.45 + sq.phase * 1.7) * dt * 0.55;
        sq.vy += Math.cos(this.elapsed * 0.55 + sq.phase * 2.3) * dt * 0.35;

        // Soft steering away from card center so squids prefer open canvas around & below card
        if (this.cardBox.valid) {
          const pad = sq.size === "lg" ? 5 : 3;
          if (this.isInsideCard(sq.x, sq.y, pad)) {
            const cx = (this.cardBox.left + this.cardBox.right) * 0.5;
            const cy = (this.cardBox.top + this.cardBox.bottom) * 0.5;
            const dx = sq.x - cx;
            const dy = sq.y - cy;
            const norm = Math.max(1, Math.hypot(dx, dy));
            sq.vx += (dx / norm) * dt * 3.6;
            sq.vy += (dy / norm) * dt * 2.8;
          }
        }

        // Gentle curiosity / avoidance around pointer
        if (this.pointer.strength > 0.15) {
          const dx = this.pointer.col - sq.x;
          const dy = this.pointer.row - sq.y;
          const dist = Math.hypot(dx * 0.65, dy);
          if (dist < 6 && dist > 0.2) {
            // Back off politely if cursor is right on top of the squid
            sq.vx -= (dx / dist) * dt * 4.2;
            sq.vy -= (dy / dist) * dt * 3.0;
          } else if (dist >= 8 && dist < 22) {
            // Drift gently closer out of curiosity
            sq.vx += (dx / dist) * dt * 0.9;
            sq.vy += (dy / dist) * dt * 0.65;
          }
        }

        // Clamp velocity smoothly
        const maxV = speedBase * (1 + sq.boost * 1.6);
        const spd = Math.hypot(sq.vx, sq.vy);
        if (spd > maxV) {
          sq.vx = (sq.vx / spd) * maxV;
          sq.vy = (sq.vy / spd) * maxV;
        }

        sq.x += sq.vx * thrust * dt;
        sq.y += sq.vy * thrust * dt;

        // Soft boundary reflection inside viewport margins
        const marginX = sq.size === "lg" ? 7 : 5;
        const marginTop = sq.size === "lg" ? 5 : 4;
        const marginBottom = sq.size === "lg" ? 8 : 5;
        if (sq.x < marginX) {
          sq.x = marginX;
          sq.vx = Math.abs(sq.vx) + 0.5;
        } else if (sq.x > this.cols - marginX) {
          sq.x = this.cols - marginX;
          sq.vx = -Math.abs(sq.vx) - 0.5;
        }
        if (sq.y < marginTop) {
          sq.y = marginTop;
          sq.vy = Math.abs(sq.vy) + 0.35;
        } else if (sq.y > this.rows - marginBottom) {
          sq.y = this.rows - marginBottom;
          sq.vy = -Math.abs(sq.vy) - 0.35;
        }

        // Occasional ambient bioluminescent spore shed on pulse stroke
        if (pulse > 0.92 && Math.random() < 0.08 && this.spores.length < 36) {
          this.spores.push({
            x: sq.x - sq.vx * 0.6,
            y: sq.y + (sq.size === "lg" ? 5 : 3),
            vx: -sq.vx * 0.25 + (Math.random() - 0.5) * 0.6,
            vy: 0.4 + Math.random() * 0.4,
            age: 0,
            life: 2.2 + Math.random() * 1.2,
            ch: Math.random() > 0.5 ? "+" : ".",
          });
        }
      }

      for (let i = this.inkPuffs.length - 1; i >= 0; i--) {
        this.inkPuffs[i].age += dt;
        if (this.inkPuffs[i].age > 3.6) this.inkPuffs.splice(i, 1);
      }
      for (let i = this.spores.length - 1; i >= 0; i--) {
        const sp = this.spores[i];
        sp.age += dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= Math.pow(0.4, dt);
        sp.vy *= Math.pow(0.5, dt);
        if (sp.age >= sp.life) this.spores.splice(i, 1);
      }
    } else if (this.style === "pool") {
      if (this.elapsed >= this.nextPoolDropAt) {
        this.nextPoolDropAt = this.elapsed + 1.8 + Math.random() * 1.6;
        // Pick an open canvas spot for an ambient falling ink drop
        let targetCol = 4 + Math.random() * Math.max(2, this.cols - 8);
        let targetRow = 4 + Math.random() * Math.max(2, this.rows - 8);
        for (let attempt = 0; attempt < 5; attempt++) {
          if (!this.isInsideCard(targetCol, targetRow, 1)) break;
          targetCol = 4 + Math.random() * Math.max(2, this.cols - 8);
          targetRow = 4 + Math.random() * Math.max(2, this.rows - 8);
        }
        if (this.poolDrops.length < 4) {
          this.poolDrops.push({
            col: targetCol,
            row: Math.max(0, targetRow - 6),
            targetRow,
            vy: 8.5,
            strength: 0.72 + Math.random() * 0.3,
          });
        }
      }

      for (let i = this.poolDrops.length - 1; i >= 0; i--) {
        const pd = this.poolDrops[i];
        pd.row += pd.vy * dt;
        if (pd.row >= pd.targetRow) {
          this.pushPoolRipple(pd.col, pd.targetRow, pd.strength, 5.2);
          this.poolDrops.splice(i, 1);
        }
      }
      for (let i = this.poolRipples.length - 1; i >= 0; i--) {
        this.poolRipples[i].age += dt;
        if (this.poolRipples[i].age > this.poolRipples[i].maxAge) {
          this.poolRipples.splice(i, 1);
        }
      }
    }
  }

  private getPoolEmblemAnchor(): {
    grid: readonly string[];
    cx: number;
    cy: number;
    halfW: number;
    halfH: number;
  } {
    const rightMargin = this.cardBox.valid ? this.cols - this.cardBox.right : this.cols;
    const belowSpace = this.cardBox.valid ? this.rows - this.cardBox.bottom : this.rows;
    const fitsFullRight = this.cardBox.valid && rightMargin >= 30;
    const grid = fitsFullRight || (!this.cardBox.valid && this.cols >= 50) ? LOGO_GRID : MINI_SAC;
    const halfW = grid[0].length;
    const halfH = Math.ceil(grid.length / 2);
    const cx = fitsFullRight
      ? Math.round(this.cardBox.right + rightMargin * 0.52)
      : Math.round(this.cols * 0.8);
    const cy = fitsFullRight
      ? Math.round(this.rows * 0.44)
      : this.cardBox.valid
        ? Math.min(
            this.rows - halfH - 2,
            Math.max(this.cardBox.bottom + halfH + 1, Math.round(this.cardBox.bottom + belowSpace * 0.5)),
          )
        : Math.round(this.rows * 0.5);
    return { grid, cx, cy, halfW, halfH };
  }

  renderFrame(): void {
    if (!this.canvas || this.style === "off") return;
    if (this.width <= 0 || this.height <= 0 || this.cols < 4 || this.rows < 4) return;
    if (!this.ctx) {
      try {
        this.ctx = this.canvas.getContext("2d");
      } catch {
        this.ctx = null;
      }
    }
    if (!this.ctx) return;
    this.ensureStyleState();

    const ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.font = `500 ${FONT_SIZE_PX}px ${this.palette.fontFamily}`;
    ctx.textBaseline = "top";

    const pal = this.palette;
    const cols = this.cols;
    const rows = this.rows;
    const pCol = this.pointer.col;
    const pRow = this.pointer.row;
    const pStr = this.pointer.strength;

    const drawChar = (col: number, row: number, ch: string, tint: number, alpha: number): void => {
      if (col < 0 || col >= cols || row < 0 || row >= rows || alpha <= 0.012 || ch === " ") return;
      let finalTint = tint;
      let finalAlpha = alpha;
      if (pStr > 0.05) {
        const d = Math.hypot((col - pCol) * 0.58, row - pRow);
        if (d < 8) {
          const boost = (1 - d / 8) * pStr;
          finalTint = Math.min(1, finalTint + boost * 0.45);
          finalAlpha = Math.min(0.86, finalAlpha + boost * 0.16);
        }
      }
      const rgb =
        finalTint <= 0
          ? pal.baseInk
          : finalTint >= 1
            ? pal.glowInk
            : mixRgb(pal.baseInk, pal.glowInk, finalTint);
      ctx.fillStyle = rgba(rgb, Math.min(0.88, finalAlpha * pal.alphaScale));
      ctx.fillText(ch, col * CELL_W, row * CELL_H);
    };

    if (this.style === "drip") {
      this.renderDrip(drawChar);
    } else if (this.style === "curtain") {
      this.renderCurtain(drawChar);
    } else if (this.style === "squids") {
      this.renderSquids(drawChar);
    } else if (this.style === "pool") {
      this.renderPool(drawChar);
    }
  }

  private drawLogoSac(
    drawChar: (col: number, row: number, ch: string, tint: number, alpha: number) => void,
    grid: readonly string[],
    cx: number,
    cy: number,
    amp: number,
    phase: number,
  ): { bottomRow: number } {
    const gw = grid[0].length;
    const gh = grid.length;
    const ox = Math.round(cx - gw);
    const oy = Math.round(cy - gh / 2);
    const pairMap: Record<number, [string, string]> = {
      1: [".", "."],
      2: [":", "-"],
      3: ["=", "+"],
      4: ["+", "*"],
      5: ["#", "*"],
    };
    const t = this.elapsed;

    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const v = sampleLogoGrid(grid, x, y);
        if (v === 0) continue;
        const c0 = ox + x * 2;
        const r0 = oy + y;
        if (v === 6) {
          const tw = 0.5 + 0.5 * Math.sin(t * 2.4 + x * 0.9 + phase);
          drawChar(c0, r0, tw > 0.65 ? "*" : "+", 1.0, (0.28 + tw * 0.34) * amp);
          continue;
        }
        const shimmer = 0.5 + 0.5 * Math.sin(t * 1.9 - (x + y) * 0.55 + phase);
        const [chA, chB] = pairMap[v];
        const ch1 = v >= 4 && shimmer > 0.72 ? "#" : chA;
        const ch2 = v >= 4 && shimmer > 0.45 ? "*" : chB;
        const tint = v === 5 ? 1.0 : v === 4 ? 0.88 : v === 3 ? 0.56 : v === 2 ? 0.3 : 0.14;
        const alpha =
          (v === 1 ? 0.17 : v === 2 ? 0.24 : v === 3 ? 0.32 : v === 4 ? 0.44 : 0.56) * amp;
        drawChar(c0, r0, ch1, tint, alpha);
        drawChar(c0 + 1, r0, ch2, tint, alpha * 0.94);
      }
    }
    return { bottomRow: oy + gh - 2 };
  }

  private renderDrip(
    drawChar: (col: number, row: number, ch: string, tint: number, alpha: number) => void,
  ): void {
    const t = this.elapsed;
    const cols = this.cols;
    const rows = this.rows;
    const rightMargin = this.cardBox.valid ? cols - this.cardBox.right : cols;
    const belowSpace = this.cardBox.valid ? rows - this.cardBox.bottom : rows;

    // Soft ambient bioluminescent motes
    const moteRand = mulberry32(4211);
    const moteCount = Math.min(48, Math.max(18, Math.floor((cols * rows) / 140)));
    for (let i = 0; i < moteCount; i++) {
      const mx = Math.floor(moteRand() * cols);
      const my = Math.floor(moteRand() * rows);
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.45 + moteRand() * 6.28);
      drawChar(mx, my, pulse > 0.82 ? "+" : ".", 0.85, 0.07 + pulse * 0.14);
    }

    // Primary hero Glow Ink Sac cleanly placed in open right flank or open lower-right area
    const fitsFullRight = this.cardBox.valid && rightMargin >= 28;
    const fitsFullBelow = !this.cardBox.valid || belowSpace >= 14;
    const primaryGrid = fitsFullRight || fitsFullBelow ? LOGO_GRID : MINI_SAC;
    const primaryHalfH = Math.ceil(primaryGrid.length / 2);
    const primaryCx = fitsFullRight
      ? Math.round(this.cardBox.right + rightMargin * 0.52)
      : Math.round(cols * 0.77);
    const primaryCy = fitsFullRight
      ? Math.round(rows * 0.42)
      : this.cardBox.valid
        ? Math.min(
            rows - primaryHalfH - 2,
            Math.max(
              this.cardBox.bottom + primaryHalfH - 2,
              Math.round(this.cardBox.bottom + belowSpace * 0.44),
            ),
          )
        : Math.round(rows * 0.42);
    const mainSac = this.drawLogoSac(drawChar, primaryGrid, primaryCx, primaryCy, 0.98, 0);

    // Companion delicate mini sac in opposite open space
    const leftMargin = this.cardBox.valid ? this.cardBox.left : cols;
    const fitsLeft = this.cardBox.valid && leftMargin >= 18;
    const miniCx = fitsLeft ? Math.round(leftMargin * 0.48) : Math.round(cols * 0.17);
    const miniCy = fitsLeft
      ? Math.round(rows * 0.58)
      : this.cardBox.valid
        ? Math.min(rows - 6, Math.max(this.cardBox.bottom + 5, Math.round(this.cardBox.bottom + belowSpace * 0.48)))
        : Math.round(rows * 0.62);
    const miniSac = this.drawLogoSac(drawChar, MINI_SAC, miniCx, miniCy, 0.78, 2.1);

    const floorRow = rows - 2;
    const dripSources = [
      { col: primaryCx - 3, baseRow: mainSac.bottomRow, phase: 0.2, rate: 0.55, amp: 1.0 },
      { col: primaryCx + 1, baseRow: mainSac.bottomRow, phase: 1.65, rate: 0.48, amp: 1.0 },
      { col: primaryCx + 4, baseRow: mainSac.bottomRow - 1, phase: 2.85, rate: 0.6, amp: 0.86 },
      { col: miniCx, baseRow: miniSac.bottomRow, phase: 1.15, rate: 0.52, amp: 0.82 },
      { col: Math.max(4, Math.round(leftMargin * 0.45)), baseRow: 0, phase: 0.9, rate: 0.34, amp: 0.66 },
      {
        col: Math.min(cols - 5, Math.round((this.cardBox.valid ? this.cardBox.right : cols * 0.75) + rightMargin * 0.5)),
        baseRow: 0,
        phase: 2.4,
        rate: 0.38,
        amp: 0.66,
      },
    ];

    for (const d of dripSources) {
      const cycle = (t * d.rate + d.phase) % 3.4;
      const dist = Math.max(2, floorRow - d.baseRow);
      if (cycle < 1.0) {
        const stretch = Math.min(3, Math.floor(cycle * 3.4));
        for (let s = 0; s <= stretch; s++) {
          const isTip = s === stretch;
          drawChar(
            d.col,
            d.baseRow + s,
            isTip ? (cycle > 0.65 ? "o" : ":") : "|",
            isTip ? 0.98 : 0.65,
            (isTip ? 0.52 : 0.26) * d.amp,
          );
        }
      } else if (cycle < 2.65) {
        const u = (cycle - 1.0) / 1.65;
        const y = d.baseRow + Math.floor(u * u * dist);
        drawChar(d.col, d.baseRow, ".", 0.5, 0.22 * d.amp);
        drawChar(d.col, y, "o", 1.0, 0.62 * d.amp);
        if (y - 1 > d.baseRow) drawChar(d.col, y - 1, ":", 0.78, 0.34 * d.amp);
        if (y - 2 > d.baseRow) drawChar(d.col, y - 2, "'", 0.5, 0.18 * d.amp);
      } else {
        const u = (cycle - 2.65) / 0.75;
        const r = Math.max(1, Math.round(u * 5));
        const fade = (1 - u) * d.amp;
        drawChar(d.col - r, floorRow, "(", 0.88, 0.38 * fade);
        drawChar(d.col + r, floorRow, ")", 0.88, 0.38 * fade);
        if (r >= 2) {
          drawChar(d.col - r + 1, floorRow, "~", 0.65, 0.24 * fade);
          drawChar(d.col + r - 1, floorRow, "~", 0.65, 0.24 * fade);
        }
        drawChar(d.col, floorRow, u < 0.35 ? "+" : ".", 1.0, 0.42 * fade);
      }
    }

    // User click-spawned droplets & splashes
    for (const ud of this.userDrops) {
      const c = Math.round(ud.col);
      const r = Math.round(ud.row);
      drawChar(c, r, "o", 1.0, 0.68 * ud.amp);
      drawChar(c, r - 1, ":", 0.82, 0.38 * ud.amp);
      drawChar(c, r - 2, "'", 0.55, 0.2 * ud.amp);
    }
    for (const sp of this.splashes) {
      const u = sp.age / 0.9;
      const r = Math.max(1, Math.round(u * 6));
      const fade = (1 - u) * sp.amp;
      drawChar(sp.col - r, sp.row, "(", 0.95, 0.44 * fade);
      drawChar(sp.col + r, sp.row, ")", 0.95, 0.44 * fade);
      if (r >= 2) {
        drawChar(sp.col - r + 1, sp.row, "~", 0.72, 0.26 * fade);
        drawChar(sp.col + r - 1, sp.row, "~", 0.72, 0.26 * fade);
      }
      drawChar(sp.col, sp.row, u < 0.3 ? "*" : ".", 1.0, 0.48 * fade);
    }

    // Gentle glowing ink tide line along bottom
    for (let c = 3; c < cols - 3; c++) {
      const w = Math.sin(c * 0.22 + t * 0.8) * Math.cos(c * 0.09 - t * 0.45);
      if (w > 0.25) {
        drawChar(c, floorRow + 1, w > 0.68 ? "~" : w > 0.45 ? "-" : ".", 0.72, (w - 0.2) * 0.34);
      }
    }
  }

  private renderCurtain(
    drawChar: (col: number, row: number, ch: string, tint: number, alpha: number) => void,
  ): void {
    const t = this.elapsed;
    const cols = this.cols;
    const rows = this.rows;
    const tileW = 28;
    const tileH = 14;

    const sampleTiledLogo = (c: number, r: number): number => {
      const rowBlock = Math.floor(r / tileH);
      const shiftedC = c + (rowBlock % 2 === 1 ? Math.floor(tileW / 2) : 0);
      const lx = Math.floor((((shiftedC % tileW) + tileW) % tileW - 5) / 2);
      const ly = (((r % tileH) + tileH) % tileH) - 2;
      return sampleLogoGrid(MINI_SAC, lx, ly);
    };

    // Subtle tiled Glow Ink Sac watermark lattice (brightens under cursor & click shimmer waves)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const lv = sampleTiledLogo(c, r);
        if (lv < 2) continue;

        let reveal = 0;
        if (this.pointer.strength > 0.05) {
          const pd = Math.hypot((c - this.pointer.col) * 0.56, r - this.pointer.row);
          if (pd < 11) reveal = Math.max(reveal, (1 - pd / 11) * this.pointer.strength);
        }
        for (const sw of this.shimmerWaves) {
          const sd = Math.hypot((c - sw.col) * 0.56, r - sw.row);
          const rad = sw.age * 11;
          const env = Math.exp(-Math.pow(sd - rad, 2) / 5.5) * Math.max(0, 1 - sw.age / 3.2);
          reveal = Math.max(reveal, env);
        }

        if (lv >= 3 || reveal > 0.15) {
          const wave = 0.5 + 0.5 * Math.sin(t * 0.9 + c * 0.09 + r * 0.14);
          const ch =
            lv === 6
              ? "+"
              : reveal > 0.45 && lv >= 4
                ? "*"
                : lv >= 5
                  ? "+"
                  : lv === 4
                    ? ":"
                    : ".";
          const alpha = (lv >= 3 ? 0.075 + wave * 0.075 : 0.03) + reveal * (lv >= 4 ? 0.34 : 0.18);
          drawChar(c, r, ch, Math.min(1, 0.72 + reveal * 0.28), alpha);
        }
      }
    }

    // Soft liquid meniscus beads along top edge
    for (let c = 2; c < cols - 2; c += 3) {
      const p = 0.5 + 0.5 * Math.sin(t * 0.7 + c * 0.6);
      if (p > 0.38) {
        drawChar(c, 0, p > 0.8 ? ":" : p > 0.58 ? "," : ".", 0.62, 0.15 + p * 0.18);
      }
    }

    const trail = ["o", ":", "|", ":", ".", "'"];
    for (const f of this.curtainFilaments) {
      const col = Math.round(f.col + f.offsetX);
      const head = f.row;
      for (let i = 0; i < f.len; i++) {
        const r = Math.floor(head) - i;
        if (r < 0 || r >= rows) continue;
        const fade = 1 - i / f.len;
        const lv = sampleTiledLogo(col, r);
        let ch =
          i === 0
            ? "o"
            : trail[Math.min(trail.length - 1, Math.floor((i / f.len) * trail.length))];
        let tint = i === 0 ? 0.96 : fade * 0.56;
        let alpha = i === 0 ? 0.46 : 0.09 + fade * 0.23;
        if (lv >= 2) {
          if (i <= 2 && lv >= 4) ch = "*";
          else if (lv >= 4) ch = "+";
          tint = Math.min(1, tint + 0.42);
          alpha += lv >= 4 ? 0.25 : 0.12;
        }
        drawChar(col, r, ch, tint, alpha);
      }

      if (head >= rows - 1 && head < rows + 2.5) {
        const sp = Math.round((head - (rows - 1)) * 1.3) + 1;
        const fade = Math.max(0, 1 - (head - (rows - 1)) / 2.5);
        drawChar(col - sp, rows - 1, ".", 0.8, 0.32 * fade);
        drawChar(col + sp, rows - 1, ".", 0.8, 0.32 * fade);
      }
    }
  }

  private renderSquids(
    drawChar: (col: number, row: number, ch: string, tint: number, alpha: number) => void,
  ): void {
    const t = this.elapsed;
    const cols = this.cols;
    const rows = this.rows;

    // Ambient deep-sea plankton sparkles
    const plankRand = mulberry32(9013);
    const plankCount = Math.min(54, Math.max(20, Math.floor((cols * rows) / 120)));
    for (let i = 0; i < plankCount; i++) {
      const px = Math.floor(plankRand() * cols);
      const py = Math.floor(plankRand() * rows);
      const tw = 0.5 + 0.5 * Math.sin(t * 1.5 + plankRand() * 8);
      drawChar(px, py, tw > 0.82 ? "+" : tw > 0.55 ? "." : "'", 0.84, 0.07 + tw * 0.15);
    }

    // Glowing ink cloud puffs
    for (const puff of this.inkPuffs) {
      const progress = puff.age / 3.6;
      const fade = Math.sin(Math.min(1, progress) * Math.PI);
      const count = 16;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + puff.seed * 0.13;
        const dist = (1.1 + progress * 4.2) * (0.65 + (i % 3) * 0.35);
        const cx = Math.round(puff.x + Math.cos(ang) * dist * 1.5);
        const cy = Math.round(puff.y + Math.sin(ang) * dist * 0.72);
        const ch = progress < 0.35 && i % 3 === 0 ? "*" : i % 2 === 0 ? "+" : ".";
        drawChar(cx, cy, ch, 0.96, 0.32 * fade);
      }
    }

    // Drifting bioluminescent spores
    for (const sp of this.spores) {
      const fade = Math.max(0, 1 - sp.age / sp.life);
      drawChar(Math.round(sp.x), Math.round(sp.y), sp.ch, 0.98, 0.44 * fade);
    }

    // Swimming articulated ASCII Glow Squids
    for (const sq of this.squids) {
      const pulse = Math.sin(t * 2.1 + sq.phase);
      const bobY = Math.sin(t * 2.1 + sq.phase - 0.8) * 0.35;
      const x0 = Math.round(sq.x);
      const y0 = Math.round(sq.y + bobY);
      const driftX = Math.max(-1.6, Math.min(1.6, sq.vx * 0.55));
      const dAlpha = sq.depthAlpha;

      if (sq.size === "lg") {
        const hood =
          pulse > 0.25
            ? ["   .===.   ", "  /* + *\\  ", " | + * + | ", " | o   o | ", "  '-+-+-'  "]
            : ["  .=====.  ", " /* + * +\\ ", "| + * + * |", "|  o   o  |", " '-+-+-+-' "];
        const ox = x0 - 5;
        const oy = y0 - 4;
        for (let ri = 0; ri < hood.length; ri++) {
          const line = hood[ri];
          for (let ci = 0; ci < line.length; ci++) {
            const ch = line[ci];
            if (ch === " ") continue;
            const isEye = ri === 3 && ch === "o";
            const isSpot = ch === "*" || ch === "+";
            const tw = isSpot ? 0.5 + 0.5 * Math.sin(t * 3.0 + ci * 0.8 + ri + sq.phase) : 0;
            const tint = isEye ? 1.0 : isSpot ? 0.96 : 0.42;
            const alpha = (isEye ? 0.68 : isSpot ? 0.46 + tw * 0.24 : 0.3) * dAlpha;
            drawChar(ox + ci, oy + ri, ch, tint, alpha);
          }
        }
        const tentCols = [-3, -1.5, 0, 1.5, 3];
        tentCols.forEach((tx, ti) => {
          const tLen = ti === 2 ? 6 : ti === 1 || ti === 3 ? 5 : 4;
          for (let s = 1; s <= tLen; s++) {
            const sway = Math.sin(t * 2.5 - s * 0.72 + sq.phase + ti * 0.7) * (0.4 + s * 0.16);
            const spread = tx * (1 - pulse * 0.14 + s * 0.03);
            const col = Math.round(x0 + spread + sway - driftX * s * 0.35);
            const row = oy + 4 + s;
            const fade = 1 - s / (tLen + 1.8);
            const ch = s === tLen ? "." : sway > 0.35 ? ")" : sway < -0.35 ? "(" : "|";
            const isSpark = s % 3 === 0 && s < tLen;
            drawChar(col, row, isSpark ? ":" : ch, isSpark ? 0.95 : 0.52, (0.16 + fade * 0.34) * dAlpha);
          }
        });
      } else if (sq.size === "md") {
        const hood = [" .===. ", "/*+*+*\\", "| o o |", " '-+-' "];
        const ox = x0 - 3;
        const oy = y0 - 3;
        for (let ri = 0; ri < hood.length; ri++) {
          const line = hood[ri];
          for (let ci = 0; ci < line.length; ci++) {
            const ch = line[ci];
            if (ch === " ") continue;
            const isGlow = ch === "*" || ch === "+" || ch === "o";
            drawChar(ox + ci, oy + ri, ch, isGlow ? 0.95 : 0.42, (isGlow ? 0.52 : 0.28) * dAlpha);
          }
        }
        [-1.6, 0, 1.6].forEach((tx, ti) => {
          for (let s = 1; s <= 4; s++) {
            const sway = Math.sin(t * 2.7 - s * 0.8 + sq.phase + ti) * 0.65;
            const col = Math.round(x0 + tx + sway - driftX * s * 0.25);
            const row = oy + 3 + s;
            const fade = 1 - s / 5.5;
            const ch = s === 4 ? "." : sway > 0.2 ? ")" : sway < -0.2 ? "(" : "|";
            drawChar(col, row, ch, 0.62, (0.14 + fade * 0.28) * dAlpha);
          }
        });
      } else {
        drawChar(x0, y0 - 1, "^", 0.88, 0.36 * dAlpha);
        drawChar(x0 - 1, y0, "(", 0.45, 0.26 * dAlpha);
        drawChar(x0, y0, "*", 0.95, 0.42 * dAlpha);
        drawChar(x0 + 1, y0, ")", 0.45, 0.26 * dAlpha);
        drawChar(x0 - 1, y0 + 1, "/", 0.5, 0.22 * dAlpha);
        drawChar(x0, y0 + 1, "|", 0.55, 0.24 * dAlpha);
        drawChar(x0 + 1, y0 + 1, "\\", 0.5, 0.22 * dAlpha);
      }
    }
  }

  private renderPool(
    drawChar: (col: number, row: number, ch: string, tint: number, alpha: number) => void,
  ): void {
    const t = this.elapsed;
    const cols = this.cols;
    const rows = this.rows;
    const emb = this.getPoolEmblemAnchor();
    const ringGlyphs = [" ", ".", "-", "~", ":", "=", "+", "*"];
    const subGlyphs = [" ", ".", ":", "-", "=", "*", "#"];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        let waveVal = 0;
        let energy = 0;
        let gradX = 0;
        let gradY = 0;

        for (const rp of this.poolRipples) {
          const dx = (c - rp.col) * 0.56;
          const dy = r - rp.row;
          const dist = Math.hypot(dx, dy);
          const radius = rp.age * 5.2;
          const d1 = dist - radius;
          const env1 = Math.exp(-(d1 * d1) / 1.15) * Math.exp(-rp.age * 0.34) * rp.strength;
          const d2 = dist - (radius - 2.6);
          const env2 =
            radius > 2.8
              ? Math.exp(-(d2 * d2) / 0.85) * Math.exp(-rp.age * 0.44) * 0.52 * rp.strength
              : 0;
          const w = Math.cos(d1 * 1.9) * env1 + Math.cos(d2 * 1.9) * env2;
          waveVal += w;
          energy += env1 + env2;
          if (dist > 0.01) {
            gradX += (dx / dist) * w;
            gradY += (dy / dist) * w;
          }
        }

        const refC = c - gradX * 1.1;
        const refR = r - gradY * 0.6;
        const lx = Math.floor((refC - (emb.cx - emb.halfW)) / 2);
        const ly = Math.floor(refR - (emb.cy - emb.halfH));
        const lv = sampleLogoGrid(emb.grid, lx, ly);

        if (energy > 0.14) {
          const mag = Math.min(1, Math.abs(waveVal) * 0.9 + energy * 0.45);
          let idx = Math.min(ringGlyphs.length - 1, Math.max(1, Math.round(mag * (ringGlyphs.length - 1))));
          if (lv >= 3) idx = Math.max(idx, lv + 1);
          const ch = lv === 6 ? "+" : ringGlyphs[idx];
          const tint = lv >= 4 ? 0.98 : Math.min(1, 0.36 + energy * 0.82);
          const alpha = Math.min(0.64, 0.1 + energy * 0.5 + (lv >= 3 ? 0.15 : 0));
          drawChar(c, r, ch, tint, alpha);
        } else if (lv >= 1) {
          if (lv === 6) {
            drawChar(c, r, "+", 1.0, 0.42);
          } else {
            const ch = subGlyphs[Math.min(subGlyphs.length - 1, lv)];
            const tint = lv >= 4 ? 0.94 : lv === 3 ? 0.58 : 0.26;
            const alpha =
              lv === 1 ? 0.14 : lv === 2 ? 0.2 : lv === 3 ? 0.28 : lv === 4 ? 0.4 : 0.52;
            drawChar(c, r, ch, tint, alpha);
          }
        } else if (hash2d(c, r) > 0.986) {
          const glint = 0.5 + 0.5 * Math.sin(t * 1.1 + c * 0.3 + r * 0.7);
          if (glint > 0.52) {
            drawChar(c, r, ".", 0.52, 0.11 + (glint - 0.52) * 0.24);
          }
        }
      }
    }

    // Falling drops about to strike the pool
    for (const pd of this.poolDrops) {
      const c = Math.round(pd.col);
      const r = Math.round(pd.row);
      drawChar(c, r - 2, "'", 0.5, 0.22);
      drawChar(c, r - 1, ":", 0.78, 0.38);
      drawChar(c, r, "o", 1.0, 0.64);
    }
  }
}
