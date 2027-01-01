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
    description: "Minecraft-style swimming ASCII glow squids & ink puffs",
    glyph: "|O O|",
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
  angle: number;
  targetAngle: number;
  speed: number;
  cycle: number;
  period: number;
  size: "lg" | "md" | "sm";
  phase: number;
  depthAlpha: number;
  darkTimer: number;
  strokesUntilTurn: number;
  fleeTimer: number;
}

interface SquidSprite {
  rows: readonly string[];
  ox: number;
  oy: number;
  roots: readonly (readonly [number, number])[];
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

interface CellEntry {
  col: number;
  row: number;
  ch: string;
  tint: number;
  alpha: number;
  priority: number;
}

const FRAME_INTERVAL_MS = 33; // ~30 fps for calm ambient motion
const CELL_W = 7.6;
const CELL_H = 13.4;
const CELL_ASPECT = CELL_H / CELL_W;
const FONT_SIZE_PX = 12;
const DEFAULT_MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

// Crisp 8-directional boxy Minecraft Glow Squid mantles (octants: 0=E, 1=SE, 2=S, 3=SW, 4=W, 5=NW, 6=N, 7=NE)
const LG_SQUID_MANTLES: Record<number, SquidSprite> = {
  0: {
    rows: ["+-------+", "|O : * +|", "|  * : *|", "|O + : *|", "+-------+"],
    ox: 0,
    oy: -2,
    roots: [[-1, -2], [-1, -1], [-1, 0], [-1, 1], [-1, 2]],
  },
  1: {
    rows: [" +---+.  ", " | O : O|", " '* : * |", "  '+ * :|", "    '---+"],
    ox: -3,
    oy: -1,
    roots: [[-3, 0], [-2, -1], [-1, -1], [0, -2], [1, -2]],
  },
  2: {
    rows: ["+-------+", "| O   O |", "| : * : |", "| + : * |", "+-------+"],
    ox: -4,
    oy: 0,
    roots: [[-3, -1], [-1.5, -1], [0, -1], [1.5, -1], [3, -1]],
  },
  3: {
    rows: ["  .+---+ ", "|O : O | ", "| * : *' ", "|: * +'  ", "+---'    "],
    ox: -5,
    oy: -1,
    roots: [[3, 0], [2, -1], [1, -1], [0, -2], [-1, -2]],
  },
  4: {
    rows: ["+-------+", "|+ * : O|", "|* : *  |", "|* : + O|", "+-------+"],
    ox: -8,
    oy: -2,
    roots: [[1, -2], [1, -1], [1, 0], [1, 1], [1, 2]],
  },
  5: {
    rows: ["+---.    ", "|: * +.  ", "| * : *. ", "|O : O | ", "  '+---+ "],
    ox: -5,
    oy: -3,
    roots: [[3, 0], [2, 1], [1, 1], [0, 2], [-1, 2]],
  },
  6: {
    rows: ["+-------+", "| * : + |", "| : * : |", "| O   O |", "+-------+"],
    ox: -4,
    oy: -4,
    roots: [[-3, 1], [-1.5, 1], [0, 1], [1.5, 1], [3, 1]],
  },
  7: {
    rows: ["    .---+", "  .+ * :|", " .* : * |", " | O : O|", " +---+'  "],
    ox: -3,
    oy: -3,
    roots: [[-3, 0], [-2, 1], [-1, 1], [0, 2], [1, 2]],
  },
};

const MD_SQUID_MANTLES: Record<number, SquidSprite> = {
  0: {
    rows: ["+-----+", "|o * +|", "|o + *|", "+-----+"],
    ox: 0,
    oy: -1,
    roots: [[-1, -1], [-1, 0], [-1, 1], [-1, 2]],
  },
  1: {
    rows: ["+--+. ", "|o  o|", "'* :*|", "  '--+"],
    ox: -2,
    oy: -1,
    roots: [[-2, 0], [-1, -1], [0, -1], [1, -2]],
  },
  2: {
    rows: ["+-----+", "|o   o|", "|+ : *|", "+-----+"],
    ox: -3,
    oy: 0,
    roots: [[-2, -1], [-0.7, -1], [0.7, -1], [2, -1]],
  },
  3: {
    rows: [" .+--+ ", "|o  o| ", "|*: *' ", "+--'   "],
    ox: -4,
    oy: -1,
    roots: [[2, 0], [1, -1], [0, -1], [-1, -2]],
  },
  4: {
    rows: ["+-----+", "|+ * o|", "|* + o|", "+-----+"],
    ox: -6,
    oy: -1,
    roots: [[1, -1], [1, 0], [1, 1], [1, 2]],
  },
  5: {
    rows: ["+--.", "|*: *.", "|o  o|", " '+--+"],
    ox: -4,
    oy: -2,
    roots: [[2, 0], [1, 1], [0, 1], [-1, 2]],
  },
  6: {
    rows: ["+-----+", "|* : +|", "|o   o|", "+-----+"],
    ox: -3,
    oy: -3,
    roots: [[-2, 1], [-0.7, 1], [0.7, 1], [2, 1]],
  },
  7: {
    rows: ["  .--+", ".* :*|", "|o  o|", "+--+' "],
    ox: -2,
    oy: -2,
    roots: [[-2, 0], [-1, 1], [0, 1], [1, 2]],
  },
};

const SM_SQUID_MANTLES: Record<number, SquidSprite> = {
  0: { rows: [".---.", "|o*+|", "'---'"], ox: 0, oy: -1, roots: [[-1, -1], [-1, 0], [-1, 1]] },
  1: { rows: [" .--.", "|o*+|", " '--'"], ox: -2, oy: -1, roots: [[-2, 0], [-1, -1], [0, -1]] },
  2: { rows: [".---.", "|o*o|", "'---'"], ox: -2, oy: 0, roots: [[-1, -1], [0, -1], [1, -1]] },
  3: { rows: [".--. ", "|+*o|", "'--' "], ox: -3, oy: -1, roots: [[2, 0], [1, -1], [0, -1]] },
  4: { rows: [".---.", "|+*o|", "'---'"], ox: -4, oy: -1, roots: [[1, -1], [1, 0], [1, 1]] },
  5: { rows: [".--. ", "|+*o|", "'--' "], ox: -3, oy: -1, roots: [[2, 0], [1, 1], [0, 1]] },
  6: { rows: [".---.", "|o*o|", "'---'"], ox: -2, oy: -2, roots: [[-1, 1], [0, 1], [1, 1]] },
  7: { rows: [" .--.", "|o*+|", " '--'"], ox: -2, oy: -1, roots: [[-2, 0], [-1, 1], [0, 1]] },
};

function angleToOctant(angle: number): number {
  const norm = ((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  return Math.round(norm / (Math.PI / 4)) % 8;
}

function wrapAngleDiff(target: number, current: number): number {
  let d = (target - current) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function dirStroke(dx: number, dy: number): string {
  const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 180) % 180;
  if (deg < 22 || deg >= 158) return "-";
  if (deg < 68) return "\\";
  if (deg < 112) return "|";
  return "/";
}

/**
 * Minecraft squid propulsion tentacle flare curve across cycle [0, 1):
 * 0.00 -> 0.22: rapid snap inward to streamlined jet thrust (flare -> 0.04)
 * 0.22 -> 0.90: slow umbrella-like opening outward during glide (flare -> 0.95)
 */
export function minecraftSquidFlare(cycle: number): number {
  const c = ((cycle % 1) + 1) % 1;
  if (c < 0.22) {
    const u = c / 0.22;
    // Ease-out snap from open (0.95) to tight streamlined (0.04)
    return 0.95 - (1 - Math.pow(1 - u, 2.4)) * 0.91;
  }
  const u = (c - 0.22) / 0.78;
  // Smooth ease-in-out open back out to 0.95
  return 0.04 + (0.5 - 0.5 * Math.cos(u * Math.PI)) * 0.91;
}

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
  private observedCard: HTMLElement | null = null;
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
    fontFamily: DEFAULT_MONO_FONT,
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
    this.initializedGridKey = "";
    this.lastFrameMs = 0;
    this.pointer.strength = 0;
    this.applyStyleMount();
    if (this.active && this.style !== "off") {
      this.refreshLayout();
    }
    this.syncLoop();
  }

  setActive(active: boolean): void {
    if (this.destroyed) return;
    this.active = active;
    if (active && this.style !== "off") {
      this.lastFrameMs = 0;
      this.palette = this.readPalette();
      this.refreshLayout();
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
    this.observeCard();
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

  private observeCard(): void {
    if (!this.resizeObserver) return;
    const card = this.container.querySelector<HTMLElement>(".welcome-box");
    if (card === this.observedCard) return;
    if (this.observedCard) {
      this.resizeObserver.unobserve(this.observedCard);
    }
    this.observedCard = card;
    if (card) {
      this.resizeObserver.observe(card);
    }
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
        this.observeCard();
      }
    }

    this.palette = this.readPalette();
    this.measureGeometry();
    this.ensureStyleState();
  }

  private unmountCanvas(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.observedCard = null;
    this.container.removeEventListener("pointermove", this.onPointerMoveBound);
    this.container.removeEventListener("pointerdown", this.onPointerDownBound);
    this.container.removeEventListener("pointerleave", this.onPointerLeaveBound);
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    // Reset cached geometry so remounting a new <canvas> always syncs pixel dimensions from HTML's 300x150 default
    this.width = 0;
    this.height = 0;
    this.cols = 0;
    this.rows = 0;
    this.initializedStyle = null;
    this.initializedGridKey = "";
    this.lastFrameMs = 0;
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

    // Read resolved CSS font-family from the canvas element itself (never raw var(...) tokens,
    // which Canvas2D rejects and silently falls back to proportional 10px sans-serif).
    let mono = "";
    if (this.canvas) {
      mono = window.getComputedStyle(this.canvas).fontFamily.replace(/\s+/g, " ").trim();
    }
    if (!mono || mono.includes("var(")) {
      const rawVar = cs.getPropertyValue("--font-monospace").replace(/\s+/g, " ").trim();
      mono = rawVar && !rawVar.includes("var(") ? rawVar : DEFAULT_MONO_FONT;
    }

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
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));

    this.width = w;
    this.height = h;
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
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
      const leftMargin = this.cardBox.valid ? this.cardBox.left : Math.round(this.cols * 0.25);
      const belowSpace = this.cardBox.valid ? this.rows - this.cardBox.bottom : Math.round(this.rows * 0.4);
      const belowTop = this.cardBox.valid ? this.cardBox.bottom + 5 : Math.round(this.rows * 0.55);
      const lowerRow = Math.min(this.rows - 6, Math.max(belowTop, Math.round(this.rows * 0.76)));

      const rightX =
        this.cardBox.valid && rightMargin >= 16
          ? this.cardBox.right + rightMargin * 0.52
          : this.cols * 0.86;
      const leftX =
        this.cardBox.valid && leftMargin >= 14 ? leftMargin * 0.48 : this.cols * 0.14;

      const makeSquid = (
        x: number,
        y: number,
        angle: number,
        size: "lg" | "md" | "sm",
        cycle: number,
        period: number,
        phase: number,
        depthAlpha: number,
      ): SquidEntity => ({
        x: Math.max(6, Math.min(this.cols - 6, x)),
        y: Math.max(5, Math.min(this.rows - 5, y)),
        angle,
        targetAngle: angle,
        speed: size === "lg" ? 1.8 : size === "md" ? 2.1 : 2.3,
        cycle,
        period,
        size,
        phase,
        depthAlpha,
        darkTimer: 0,
        strokesUntilTurn: 1 + Math.floor(rand() * 2),
        fleeTimer: 0,
      });

      this.squids = [
        // Hero Minecraft Glow Squid patrolling the right flank / deep water
        makeSquid(
          rightMargin >= 18 ? rightX : this.cols * 0.74,
          rightMargin >= 18 ? this.rows * 0.36 : lowerRow,
          -Math.PI * 0.5,
          "lg",
          0.62,
          2.8,
          0.4,
          1.0,
        ),
        // Second hero swimming diagonally up-left across the lower water
        makeSquid(
          this.cols * 0.66,
          belowSpace >= 10 ? lowerRow : this.rows * 0.82,
          -Math.PI * 0.75,
          "lg",
          0.14,
          3.1,
          3.2,
          0.96,
        ),
        // Medium cruising squid on the left flank
        makeSquid(leftX, this.rows * 0.42, -Math.PI * 0.25, "md", 0.18, 2.5, 1.9, 0.92),
        // Medium cruising squid in lower-left open water
        makeSquid(
          this.cols * 0.26,
          belowSpace >= 10 ? lowerRow : this.rows * 0.8,
          0,
          "md",
          0.74,
          2.7,
          4.4,
          0.9,
        ),
        // Two cute baby distant glow squids
        makeSquid(
          this.cols * 0.48,
          Math.min(this.rows - 4, lowerRow + 1),
          Math.PI,
          "sm",
          0.48,
          2.3,
          2.6,
          0.84,
        ),
        makeSquid(
          rightX,
          Math.min(this.rows - 5, this.rows * 0.78),
          -Math.PI * 0.5,
          "sm",
          0.08,
          2.2,
          5.1,
          0.82,
        ),
      ];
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
    } else if (!this.reducedMotion && this.style === "squids" && Math.random() < 0.15) {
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
      // Authentic Minecraft Glow Squid startled reaction:
      // glowing cyan ink cloud + brief bioluminescence dimming (darkTicks) + jet flee away!
      if (this.inkPuffs.length >= 6) this.inkPuffs.shift();
      this.inkPuffs.push({ x: col, y: row, age: 0, seed: Math.round(this.elapsed * 100) });
      for (const sq of this.squids) {
        const dx = (sq.x - col) / CELL_ASPECT;
        const dy = sq.y - row;
        const dist = Math.hypot(dx, dy);
        if (dist < 22) {
          const fleeAng = Math.atan2(dy || -0.5, dx || 0.5);
          sq.targetAngle = fleeAng;
          sq.angle = fleeAng;
          sq.cycle = 0.02; // fire immediate jet-propulsion stroke!
          sq.speed = (sq.size === "lg" ? 6.2 : 7.0) * (1.15 - (dist / 22) * 0.35);
          sq.darkTimer = 1.6; // authentic MC glow squid temporary dim
          sq.fleeTimer = 2.0;
          sq.strokesUntilTurn = 2;
        }
      }
      for (let i = 0; i < 10 && this.spores.length < 48; i++) {
        const ang = (i / 10) * Math.PI * 2;
        this.spores.push({
          x: col,
          y: row,
          vx: Math.cos(ang) * (3.0 + Math.random() * 1.8),
          vy: Math.sin(ang) * (1.5 + Math.random() * 0.9),
          age: 0,
          life: 1.6 + Math.random() * 0.9,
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
      // Authentic Minecraft Squid / Glow Squid movement physics:
      // rhythmic jet-propulsion bursts along heading + water drag coasting + tentacle flare/snap + lazy random turns!
      for (const sq of this.squids) {
        const prevCycle = sq.cycle;
        const speedMult = sq.fleeTimer > 0 ? 1.75 : 1.0;
        sq.cycle = (sq.cycle + (dt / sq.period) * speedMult) % 1;
        sq.darkTimer = Math.max(0, sq.darkTimer - dt);
        sq.fleeTimer = Math.max(0, sq.fleeTimer - dt);

        // New jet-propulsion stroke triggers at cycle wrap (tentacles snap together -> surge forward!)
        if (sq.cycle < prevCycle) {
          const baseBurst = sq.size === "lg" ? 3.8 : sq.size === "md" ? 4.3 : 4.7;
          sq.speed = baseBurst * (sq.fleeTimer > 0 ? 1.45 : 1.0);
          sq.strokesUntilTurn -= 1;

          // Emit 1-2 Minecraft glow-squid cyan particles from the tail on each thrust!
          if (this.spores.length < 40) {
            const tailX = sq.x - Math.cos(sq.angle) * (sq.size === "lg" ? 4.5 : 2.8) * CELL_ASPECT;
            const tailY = sq.y - Math.sin(sq.angle) * (sq.size === "lg" ? 4.5 : 2.8);
            this.spores.push({
              x: tailX + (Math.random() - 0.5) * 2.0,
              y: tailY + (Math.random() - 0.5) * 1.2,
              vx: -Math.cos(sq.angle) * 1.1 + (Math.random() - 0.5) * 0.6,
              vy: -Math.sin(sq.angle) * 0.6 + (Math.random() - 0.5) * 0.4,
              age: 0,
              life: 1.8 + Math.random() * 1.1,
              ch: Math.random() > 0.5 ? "+" : "*",
            });
          }

          // Pick a new lazy random heading every 1-3 strokes (like SquidRandomMovementGoal)
          if (sq.strokesUntilTurn <= 0 && sq.fleeTimer <= 0) {
            sq.strokesUntilTurn = 1 + Math.floor(Math.random() * 2);
            const delta = (Math.random() - 0.5) * Math.PI * 1.15;
            sq.targetAngle = sq.angle + delta;
          }
        }

        // Smooth boundary & card-avoidance steering (pick open-water target heading!)
        const padX = sq.size === "lg" ? 11 : sq.size === "md" ? 8 : 6;
        const padY = sq.size === "lg" ? 7 : sq.size === "md" ? 5 : 4;
        let steerX = 0;
        let steerY = 0;
        if (sq.x < padX) steerX += 1.4;
        else if (sq.x > this.cols - padX) steerX -= 1.4;
        if (sq.y < padY) steerY += 1.4;
        else if (sq.y > this.rows - padY) steerY -= 1.4;

        // Look ahead slightly so squids gracefully bank around .welcome-box rather than colliding
        const aheadX = sq.x + Math.cos(sq.angle) * 7 * CELL_ASPECT;
        const aheadY = sq.y + Math.sin(sq.angle) * 7;
        if (this.cardBox.valid && (this.isInsideCard(sq.x, sq.y, 4) || this.isInsideCard(aheadX, aheadY, 2))) {
          const cx = (this.cardBox.left + this.cardBox.right) * 0.5;
          const cy = (this.cardBox.top + this.cardBox.bottom) * 0.5;
          const dx = (sq.x - cx) / CELL_ASPECT;
          const dy = sq.y - cy;
          const norm = Math.max(0.5, Math.hypot(dx, dy));
          steerX += (dx / norm) * 1.6;
          steerY += (dy / norm) * 1.6;
        }

        // Gentle shyness when cursor gets right next to a squid
        if (this.pointer.strength > 0.15) {
          const dx = (sq.x - this.pointer.col) / CELL_ASPECT;
          const dy = sq.y - this.pointer.row;
          const dist = Math.hypot(dx, dy);
          if (dist < 7 && dist > 0.2) {
            steerX += (dx / dist) * 1.5;
            steerY += (dy / dist) * 1.5;
          }
        }

        if (steerX !== 0 || steerY !== 0) {
          sq.targetAngle = Math.atan2(steerY, steerX);
        }

        // Smooth body rotation (faster while coasting/gliding or steering away, steady during thrust)
        const turnRate = steerX !== 0 || steerY !== 0 ? 3.2 : sq.cycle > 0.3 ? 1.8 : 0.9;
        const diff = wrapAngleDiff(sq.targetAngle, sq.angle);
        sq.angle += Math.max(-turnRate * dt, Math.min(turnRate * dt, diff));

        // Exponential water drag between propulsion strokes (authentic Minecraft surge -> slow coast!)
        sq.speed *= Math.pow(0.24, dt);
        const minDrift = 0.22;
        const activeSpeed = Math.max(minDrift, sq.speed);

        sq.x += Math.cos(sq.angle) * activeSpeed * CELL_ASPECT * dt;
        sq.y += Math.sin(sq.angle) * activeSpeed * dt;

        // Hard safety clamp within viewport
        const minX = sq.size === "lg" ? 6 : 4;
        const minY = sq.size === "lg" ? 5 : 3;
        sq.x = Math.max(minX, Math.min(this.cols - minX, sq.x));
        sq.y = Math.max(minY, Math.min(this.rows - minY, sq.y));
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
        sp.vx *= Math.pow(0.35, dt);
        sp.vy *= Math.pow(0.45, dt);
        if (sp.age >= sp.life) this.spores.splice(i, 1);
      }
    } else if (this.style === "pool") {
      if (this.elapsed >= this.nextPoolDropAt) {
        this.nextPoolDropAt = this.elapsed + 1.8 + Math.random() * 1.6;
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
    if (this.width <= 0 || this.height <= 0 || this.cols < 4 || this.rows < 4) {
      this.measureGeometry();
    }
    if (this.width <= 0 || this.height <= 0 || this.cols < 4 || this.rows < 4) return;

    // Guarantee canvas backing store always matches current CSS size * DPR
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const expectedW = Math.max(1, Math.round(this.width * dpr));
    const expectedH = Math.max(1, Math.round(this.height * dpr));
    if (this.canvas.width !== expectedW || this.canvas.height !== expectedH) {
      this.canvas.width = expectedW;
      this.canvas.height = expectedH;
    }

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

    const moteRand = mulberry32(4211);
    const moteCount = Math.min(48, Math.max(18, Math.floor((cols * rows) / 140)));
    for (let i = 0; i < moteCount; i++) {
      const mx = Math.floor(moteRand() * cols);
      const my = Math.floor(moteRand() * rows);
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.45 + moteRand() * 6.28);
      drawChar(mx, my, pulse > 0.82 ? "+" : ".", 0.85, 0.07 + pulse * 0.14);
    }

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

    // Priority cell buffer prevents any overlapping characters between tentacles, mantle, and particles
    const cells = new Map<number, CellEntry>();
    const put = (col: number, row: number, ch: string, tint: number, alpha: number, priority: number): void => {
      if (col < 0 || col >= cols || row < 0 || row >= rows || alpha <= 0.012 || ch === " ") return;
      const key = row * cols + col;
      const prev = cells.get(key);
      if (!prev || priority >= prev.priority) {
        cells.set(key, { col, row, ch, tint, alpha, priority });
      }
    };

    // Ambient deep-sea plankton sparkles (priority 0)
    const plankRand = mulberry32(9013);
    const plankCount = Math.min(54, Math.max(20, Math.floor((cols * rows) / 120)));
    for (let i = 0; i < plankCount; i++) {
      const px = Math.floor(plankRand() * cols);
      const py = Math.floor(plankRand() * rows);
      const tw = 0.5 + 0.5 * Math.sin(t * 1.5 + plankRand() * 8);
      put(px, py, tw > 0.82 ? "+" : tw > 0.55 ? "." : "'", 0.84, 0.07 + tw * 0.14, 0);
    }

    // Glowing ink cloud puffs (priority 1)
    for (const puff of this.inkPuffs) {
      const progress = puff.age / 3.6;
      const fade = Math.sin(Math.min(1, progress) * Math.PI);
      const count = 16;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + puff.seed * 0.13;
        const dist = (1.1 + progress * 4.4) * (0.65 + (i % 3) * 0.35);
        const cx = Math.round(puff.x + Math.cos(ang) * dist * 1.5);
        const cy = Math.round(puff.y + Math.sin(ang) * dist * 0.72);
        const ch = progress < 0.35 && i % 3 === 0 ? "*" : i % 2 === 0 ? "+" : ".";
        put(cx, cy, ch, 0.96, 0.34 * fade, 1);
      }
    }

    // Drifting Minecraft glow-squid cyan particles (priority 1)
    for (const sp of this.spores) {
      const fade = Math.max(0, 1 - sp.age / sp.life);
      put(Math.round(sp.x), Math.round(sp.y), sp.ch, 0.98, 0.44 * fade, 1);
    }

    // Minecraft Glow Squids (8-way boxy mantles + outward-flaring/snapping tentacles)
    for (const sq of this.squids) {
      const oct = angleToOctant(sq.angle);
      const snapAngle = (oct * Math.PI) / 4;
      const flare = minecraftSquidFlare(sq.cycle);
      const darkFade = Math.min(1, sq.darkTimer / 1.4);
      const glowDim = 1 - darkFade * 0.74;
      const x0 = Math.round(sq.x);
      const y0 = Math.round(sq.y);
      const dAlpha = sq.depthAlpha;

      const table =
        sq.size === "lg"
          ? LG_SQUID_MANTLES
          : sq.size === "md"
            ? MD_SQUID_MANTLES
            : SM_SQUID_MANTLES;
      const sprite = table[oct];
      const tentLen = sq.size === "lg" ? 5.2 : sq.size === "md" ? 3.6 : 2.3;

      // 1. Articulated Minecraft tentacles: flare cleanly outward along R = (-sin θ, cos θ)
      const bX = -Math.cos(snapAngle);
      const bY = -Math.sin(snapAngle);
      const rX = -Math.sin(snapAngle);
      const rY = Math.cos(snapAngle);
      const roots = sprite.roots;
      const projections = roots.map(([rx, ry]) => (rx / CELL_ASPECT) * rX + ry * rY);
      const maxProj = Math.max(0.001, ...projections.map((p) => Math.abs(p)));

      for (let ti = 0; ti < roots.length; ti++) {
        const [rx, ry] = roots[ti];
        const sideFrac = projections[ti] / maxProj;
        const spread = sideFrac * (0.04 + flare * 0.45);
        const cosS = Math.cos(spread);
        const sinS = Math.sin(spread);
        const tdx = bX * cosS + rX * sinS;
        const tdy = bY * cosS + rY * sinS;
        const stroke = dirStroke(tdx, tdy);
        const pixelSteps = Math.max(3, Math.ceil(tentLen * Math.hypot(tdx * CELL_ASPECT, tdy)) + 1);

        for (let si = 0; si < pixelSteps; si++) {
          const frac = si / Math.max(1, pixelSteps - 1);
          const dist = frac * tentLen;
          const sway = Math.sin(t * 2.2 + sq.phase + ti * 0.7) * 0.12 * frac;
          const gc = Math.round(x0 + rx + (tdx * dist + rX * sway) * CELL_ASPECT);
          const gr = Math.round(y0 + ry + (tdy * dist + rY * sway));
          const fade = 1 - frac * 0.78;
          const isTip = si === pixelSteps - 1;
          const isSpark = sq.size === "lg" && si === Math.floor(pixelSteps * 0.45) && ti % 2 === 1;
          const ch = isTip ? "." : isSpark ? ":" : stroke;
          const tint = (isSpark ? 0.98 : 0.56) * glowDim;
          const alpha = (0.16 + fade * 0.34) * dAlpha;
          put(gc, gr, ch, tint, alpha, 2);
        }
      }

      // 2. Boxy Minecraft Glow Squid mantle (priority 4 / eyes priority 5)
      for (let ri = 0; ri < sprite.rows.length; ri++) {
        const line = sprite.rows[ri];
        for (let ci = 0; ci < line.length; ci++) {
          const ch = line[ci];
          if (ch === " ") continue;
          const isEye = ch === "O" || ch === "o";
          const isInnerPlus =
            ch === "+" && ci > 0 && ci < line.length - 1 && ri > 0 && ri < sprite.rows.length - 1;
          const isSpot = ch === "*" || isInnerPlus;
          const isFill = ch === ":";
          const tw = isSpot ? 0.5 + 0.5 * Math.sin(t * 2.8 + ci * 0.9 + ri * 1.1 + sq.phase) : 0;
          const renderCh = isSpot && tw > 0.78 && darkFade < 0.2 ? "#" : ch;
          const tint = isEye
            ? 1.0
            : isSpot
              ? 0.98 * glowDim
              : isFill
                ? 0.38 * glowDim
                : 0.45 * glowDim;
          const alpha =
            (isEye
              ? 0.74
              : isSpot
                ? (0.44 + tw * 0.26) * (0.4 + 0.6 * glowDim)
                : isFill
                  ? 0.24
                  : 0.36) * dAlpha;
          put(x0 + sprite.ox + ci, y0 + sprite.oy + ri, renderCh, tint, alpha, isEye ? 5 : 4);
        }
      }

      // 3. Orbiting Minecraft glow-squid cyan sparkles around the mantle
      if (sq.size !== "sm" && darkFade < 0.5) {
        const bCos = Math.cos(snapAngle);
        const bSin = Math.sin(snapAngle);
        const auraPts: ReadonlyArray<readonly [number, number]> = [
          [3.1, -2.5],
          [2.3, 2.7],
          [-3.4, -2.2],
          [-4.1, 2.0],
        ];
        for (let i = 0; i < auraPts.length; i++) {
          const [pf, ps] = auraPts[i];
          const tw = 0.5 + 0.5 * Math.sin(t * 2.3 + i * 1.8 + sq.phase);
          if (tw < 0.35) continue;
          const gc = Math.round(x0 + (pf * bCos - ps * bSin) * CELL_ASPECT);
          const gr = Math.round(y0 + (pf * bSin + ps * bCos));
          put(gc, gr, tw > 0.74 ? "*" : "+", 1.0 * glowDim, (0.18 + tw * 0.32) * dAlpha * glowDim, 1);
        }
      }
    }

    for (const cell of cells.values()) {
      drawChar(cell.col, cell.row, cell.ch, cell.tint, cell.alpha);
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

    for (const pd of this.poolDrops) {
      const c = Math.round(pd.col);
      const r = Math.round(pd.row);
      drawChar(c, r - 2, "'", 0.5, 0.22);
      drawChar(c, r - 1, ":", 0.78, 0.38);
      drawChar(c, r, "o", 1.0, 0.64);
    }
  }
}
