import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_HOME_ASCII,
  HOME_ASCII_STYLES,
  HomeAsciiBackground,
  LOGO_GRID,
  isHomeAsciiStyleId,
  minecraftSquidFlare,
  resolveHomeAsciiStyle,
  sampleLogoGrid,
  type ActiveHomeAsciiStyleId,
} from "./homeAscii";

function makeMockCtx() {
  const drawn: Array<{ text: string; x: number; y: number; fillStyle: string }> = [];
  let fillStyle = "";
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillText: vi.fn((text: string, x: number, y: number) => {
      drawn.push({ text, x, y, fillStyle });
    }),
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(val: string) {
      fillStyle = val;
    },
    font: "",
    textBaseline: "top",
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn };
}

function makeHost(width = 1040, height = 720): { host: HTMLDivElement; card: HTMLDivElement } {
  const host = document.createElement("div");
  host.className = "surface-card welcome-view";
  host.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      width,
      height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;

  const scroll = document.createElement("div");
  scroll.className = "welcome-scroll";
  const card = document.createElement("div");
  card.className = "welcome-box";
  card.getBoundingClientRect = () =>
    ({
      left: 140,
      top: 36,
      right: 900,
      bottom: 420,
      width: 760,
      height: 384,
      x: 140,
      y: 36,
      toJSON: () => ({}),
    }) as DOMRect;
  const btn = document.createElement("button");
  btn.textContent = "Action";
  card.appendChild(btn);
  scroll.appendChild(card);
  host.appendChild(scroll);
  document.body.appendChild(host);
  return { host, card };
}

describe("homeAscii helpers and background engine", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    delete document.documentElement.dataset.theme;
  });

  it("validates and resolves stored ASCII style ids safely", () => {
    expect(DEFAULT_HOME_ASCII).toBe("drip");
    expect(HOME_ASCII_STYLES.map((s) => s.id)).toEqual(["drip", "curtain", "squids", "pool"]);

    expect(isHomeAsciiStyleId("off")).toBe(true);
    expect(isHomeAsciiStyleId("drip")).toBe(true);
    expect(isHomeAsciiStyleId("curtain")).toBe(true);
    expect(isHomeAsciiStyleId("squids")).toBe(true);
    expect(isHomeAsciiStyleId("pool")).toBe(true);
    expect(isHomeAsciiStyleId("unknown")).toBe(false);
    expect(isHomeAsciiStyleId(null)).toBe(false);

    expect(resolveHomeAsciiStyle("squids")).toBe("squids");
    expect(resolveHomeAsciiStyle("off")).toBe("off");
    expect(resolveHomeAsciiStyle("invalid")).toBe(DEFAULT_HOME_ASCII);
    expect(resolveHomeAsciiStyle(null)).toBe(DEFAULT_HOME_ASCII);
  });

  it("encodes the 16x16 Glow Ink Sac luminance map accurately", () => {
    expect(LOGO_GRID.length).toBe(16);
    expect(LOGO_GRID.every((row) => row.length === 16)).toBe(true);
    expect(sampleLogoGrid(LOGO_GRID, 7, 6)).toBe(5); // bright core highlight
    expect(sampleLogoGrid(LOGO_GRID, 13, 3)).toBe(6); // top-right floating sparkle
    expect(sampleLogoGrid(LOGO_GRID, -1, 0)).toBe(0);
    expect(sampleLogoGrid(LOGO_GRID, 0, 99)).toBe(0);
  });

  it("renders pure ASCII characters for all 4 approaches and responds to theme & click interactions", () => {
    const { ctx, drawn } = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { host } = makeHost();
    const bg = new HomeAsciiBackground(host, "off");
    bg.setActive(true);
    expect(host.querySelector(".home-ascii-canvas")).toBeNull();

    const styles: ActiveHomeAsciiStyleId[] = ["drip", "curtain", "squids", "pool"];
    for (const style of styles) {
      drawn.length = 0;
      bg.setStyle(style);
      expect(host.classList.contains("has-ascii-bg")).toBe(true);
      expect(host.dataset.asciiStyle).toBe(style);
      expect(host.querySelector(".home-ascii-canvas")).not.toBeNull();
      expect(drawn.length).toBeGreaterThan(20);
      // Every rendered glyph is printable 7-bit ASCII
      for (const call of drawn) {
        expect(call.text.length).toBe(1);
        const code = call.text.charCodeAt(0);
        expect(code).toBeGreaterThanOrEqual(33);
        expect(code).toBeLessThanOrEqual(126);
      }

      // Trigger pointer interaction cleanly without throwing
      bg.triggerInteraction(20, 42);
    }

    // Theme refresh re-renders with updated dark palette
    drawn.length = 0;
    document.documentElement.dataset.theme = "dark";
    bg.refreshTheme();
    expect(drawn.length).toBeGreaterThan(20);

    // Turning off removes canvas and classes cleanly
    bg.setStyle("off");
    expect(host.classList.contains("has-ascii-bg")).toBe(false);
    expect(host.dataset.asciiStyle).toBeUndefined();
    expect(host.querySelector(".home-ascii-canvas")).toBeNull();

    bg.destroy();
  });

  it("pauses animation when inactive, respects prefers-reduced-motion, and ignores clicks on buttons", () => {
    const { ctx } = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(42);
    const cancelSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const { host, card } = makeHost();
    const bg = new HomeAsciiBackground(host, "pool");
    bg.setActive(true);
    expect(rafSpy).toHaveBeenCalledTimes(1);

    // Switching away from home cancels animation loop
    bg.setActive(false);
    expect(cancelSpy).toHaveBeenCalledWith(42);

    // Clicking a button inside .welcome-box does not trigger background splash
    bg.setActive(true);
    const btn = card.querySelector("button")!;
    const clearCallsBefore = (ctx.clearRect as ReturnType<typeof vi.fn>).mock.calls.length;
    btn.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 200, clientY: 80 }));
    expect((ctx.clearRect as ReturnType<typeof vi.fn>).mock.calls.length).toBe(clearCallsBefore);

    bg.destroy();

    // Reduced motion renders static frame without scheduling continuous rAF loop
    rafSpy.mockClear();
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: query.includes("prefers-reduced-motion"),
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          onchange: null,
          dispatchEvent: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    const bgReduced = new HomeAsciiBackground(host, "drip");
    bgReduced.setActive(true);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(host.querySelector(".home-ascii-canvas")).not.toBeNull();
    bgReduced.destroy();
  });

  it("resizes newly mounted canvas properly after toggling off and back on, resolves font without var(), and draws non-overlapping Minecraft squids", () => {
    const { ctx, drawn } = makeMockCtx();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(7);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    document.documentElement.style.setProperty("--font-monospace", '"JetBrains Mono", var(--font-monospace-default)');

    const { host } = makeHost(1040, 720);
    const bg = new HomeAsciiBackground(host, "drip");
    bg.setActive(true);

    // Toggle off (unmounts canvas) -> switch to squids (mounts fresh canvas)
    bg.setStyle("off");
    expect(host.querySelector(".home-ascii-canvas")).toBeNull();

    drawn.length = 0;
    bg.setStyle("squids");
    const canvas = host.querySelector<HTMLCanvasElement>(".home-ascii-canvas")!;
    expect(canvas).not.toBeNull();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    expect(canvas.width).toBe(Math.round(1040 * dpr));
    expect(canvas.height).toBe(Math.round(720 * dpr));
    expect(ctx.font).not.toContain("var(");
    expect(drawn.length).toBeGreaterThan(40);

    // Zero duplicate (x, y) overdraws in Minecraft Glow Squids mode
    const coords = new Set(drawn.map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)}`));
    expect(coords.size).toBe(drawn.length);

    // Authentic Minecraft tentacle flare curve: tight streamlined at end of thrust, flared wide at end of glide
    expect(minecraftSquidFlare(0.22)).toBeLessThan(0.1);
    expect(minecraftSquidFlare(0.95)).toBeGreaterThan(0.85);

    bg.destroy();
    document.documentElement.style.removeProperty("--font-monospace");
  });
});
