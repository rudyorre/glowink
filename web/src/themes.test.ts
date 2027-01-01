import { describe, expect, it } from "vitest";
import {
  COLOR_THEMES,
  DEFAULT_COLOR_THEME,
  applyThemeAttributes,
  isColorThemeId,
  resolveColorTheme,
} from "./themes";

describe("themes", () => {
  it("defines unique color theme presets with light and dark swatches", () => {
    const ids = COLOR_THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(COLOR_THEMES.length);
    expect(ids).toContain(DEFAULT_COLOR_THEME);
    for (const theme of COLOR_THEMES) {
      expect(theme.preview.light.bg).toMatch(/^#/);
      expect(theme.preview.dark.bg).toMatch(/^#/);
      expect(theme.preview.light.accent).toMatch(/^#/);
      expect(theme.preview.dark.accent).toMatch(/^#/);
    }
  });

  it("validates and resolves color theme IDs with fallback to default", () => {
    expect(isColorThemeId("nord")).toBe(true);
    expect(isColorThemeId("catppuccin")).toBe(true);
    expect(isColorThemeId("unknown")).toBe(false);
    expect(isColorThemeId(null)).toBe(false);

    expect(resolveColorTheme("solarized")).toBe("solarized");
    expect(resolveColorTheme("invalid")).toBe(DEFAULT_COLOR_THEME);
    expect(resolveColorTheme(undefined)).toBe(DEFAULT_COLOR_THEME);
  });

  it("applies data-theme and data-color-theme attributes to the target element", () => {
    const el = document.createElement("div");
    applyThemeAttributes("dark", "catppuccin", el);
    expect(el.dataset.theme).toBe("dark");
    expect(el.dataset.colorTheme).toBe("catppuccin");

    applyThemeAttributes("light", "glowink", el);
    expect(el.dataset.theme).toBe("light");
    expect(el.dataset.colorTheme).toBe("glowink");
  });

  it("syncs meta[name=theme-color] when applied to documentElement", () => {
    document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());

    applyThemeAttributes("dark", "solarized");
    const meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta?.content).toBe("#002b36");

    applyThemeAttributes("light", "glowink");
    expect(meta?.content).toBe("#ffffff");
  });
});
