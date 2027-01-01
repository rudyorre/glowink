export type ThemeMode = "light" | "dark";

export type ColorThemeId =
  | "glowink"
  | "obsidian"
  | "nord"
  | "catppuccin"
  | "solarized"
  | "forest";

export interface ThemeSwatch {
  bg: string;
  sidebar: string;
  accent: string;
  text: string;
  border: string;
}

export interface ColorThemePreset {
  id: ColorThemeId;
  name: string;
  description: string;
  preview: Record<ThemeMode, ThemeSwatch>;
}

export const DEFAULT_COLOR_THEME: ColorThemeId = "glowink";
export const STORAGE_COLOR_THEME = "glowink.colorTheme";

export const COLOR_THEMES: readonly ColorThemePreset[] = [
  {
    id: "glowink",
    name: "Glowink",
    description: "Crisp neutral slate with luminous teal accents",
    preview: {
      light: { bg: "#ffffff", sidebar: "#f7f7f9", accent: "#0d8a80", text: "#1a1d21", border: "#e5e7eb" },
      dark: { bg: "#141519", sidebar: "#1b1d23", accent: "#2dd4bf", text: "#e6e8ee", border: "#2a2d36" },
    },
  },
  {
    id: "obsidian",
    name: "Obsidian",
    description: "Classic violet accents on graphite surfaces",
    preview: {
      light: { bg: "#ffffff", sidebar: "#f6f5fa", accent: "#7c3aed", text: "#1f1d2b", border: "#e6e4f0" },
      dark: { bg: "#1e1e1e", sidebar: "#262626", accent: "#a78bfa", text: "#dcddde", border: "#34343a" },
    },
  },
  {
    id: "nord",
    name: "Nord",
    description: "Arctic Snow Storm & Polar Night frost palette",
    preview: {
      light: { bg: "#eceff4", sidebar: "#e5e9f0", accent: "#5e81ac", text: "#2e3440", border: "#d8dee9" },
      dark: { bg: "#2e3440", sidebar: "#272c36", accent: "#88c0d0", text: "#eceff4", border: "#3b4252" },
    },
  },
  {
    id: "catppuccin",
    name: "Catppuccin",
    description: "Soothing pastel Latte & Mocha with mauve highlights",
    preview: {
      light: { bg: "#eff1f5", sidebar: "#e6e9ef", accent: "#8839ef", text: "#4c4f69", border: "#ccd0da" },
      dark: { bg: "#1e1e2e", sidebar: "#181825", accent: "#cba6f7", text: "#cdd6f4", border: "#313244" },
    },
  },
  {
    id: "solarized",
    name: "Solarized",
    description: "Precision warm parchment & deep ocean teal",
    preview: {
      light: { bg: "#fdf6e3", sidebar: "#eee8d5", accent: "#268bd2", text: "#586e75", border: "#ddd6c1" },
      dark: { bg: "#002b36", sidebar: "#073642", accent: "#2aa198", text: "#93a1a1", border: "#134552" },
    },
  },
  {
    id: "forest",
    name: "Forest",
    description: "Warm paper & deep evergreen pine with sage ink",
    preview: {
      light: { bg: "#fafaf6", sidebar: "#f1f3ec", accent: "#2f7d4a", text: "#1f2922", border: "#dde3d7" },
      dark: { bg: "#131a16", sidebar: "#19221d", accent: "#6ee7b7", text: "#e2ebe5", border: "#27352d" },
    },
  },
] as const;

const THEME_ID_SET = new Set<string>(COLOR_THEMES.map((t) => t.id));

export function isColorThemeId(value: string | null | undefined): value is ColorThemeId {
  return typeof value === "string" && THEME_ID_SET.has(value);
}

export function resolveColorTheme(stored: string | null | undefined): ColorThemeId {
  return isColorThemeId(stored) ? stored : DEFAULT_COLOR_THEME;
}

export function applyThemeAttributes(
  mode: ThemeMode,
  colorTheme: ColorThemeId,
  el: HTMLElement = document.documentElement,
): void {
  el.dataset.theme = mode;
  el.dataset.colorTheme = colorTheme;

  // Keep iOS/Safari status bar and browser chrome matched to the active theme canvas.
  const doc = el.ownerDocument;
  if (doc && el === doc.documentElement) {
    const preset = COLOR_THEMES.find((t) => t.id === colorTheme) ?? COLOR_THEMES[0];
    let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta && doc.head) {
      meta = doc.createElement("meta");
      meta.name = "theme-color";
      doc.head.appendChild(meta);
    }
    if (meta) {
      meta.content = preset.preview[mode].bg;
    }
  }
}
