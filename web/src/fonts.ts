import type { VaultConfig, VaultFontConfig } from "./types";

export interface FontSettings {
  interfaceFontFamily: string;
  textFontFamily: string;
  monospaceFontFamily: string;
  baseFontSize: number;
}

export const DEFAULT_BASE_FONT_SIZE = 16;
export const MIN_SLIDER_FONT_SIZE = 10;
export const MAX_SLIDER_FONT_SIZE = 30;
export const MIN_BASE_FONT_SIZE = 8;
export const MAX_BASE_FONT_SIZE = 48;

export const DEFAULT_FONT_SETTINGS: FontSettings = {
  interfaceFontFamily: "",
  textFontFamily: "",
  monospaceFontFamily: "",
  baseFontSize: DEFAULT_BASE_FONT_SIZE,
};

export type FontCategory = "sans" | "serif" | "mono";
export type FontRole = "interface" | "text" | "monospace";

export interface FontCatalogEntry {
  name: string;
  category: FontCategory;
  source: "web" | "system";
}

/**
 * Curated font catalog for Settings combobox pickers.
 * Users can pick any catalog font or type any locally installed font (or comma-separated stack).
 */
export const FONT_CATALOG: readonly FontCatalogEntry[] = [
  // Sans-serif
  { name: "Inter", category: "sans", source: "web" },
  { name: "Google Sans", category: "sans", source: "web" },
  { name: "Google Sans Text", category: "sans", source: "web" },
  { name: "Google Sans Flex", category: "sans", source: "web" },
  { name: "IBM Plex Sans", category: "sans", source: "web" },
  { name: "Source Sans 3", category: "sans", source: "web" },
  { name: "Geist", category: "sans", source: "web" },
  { name: "Plus Jakarta Sans", category: "sans", source: "web" },
  { name: "DM Sans", category: "sans", source: "web" },
  { name: "Work Sans", category: "sans", source: "web" },
  { name: "Atkinson Hyperlegible", category: "sans", source: "web" },
  { name: "Roboto", category: "sans", source: "web" },
  { name: "Open Sans", category: "sans", source: "web" },
  { name: "Lato", category: "sans", source: "web" },
  { name: "Nunito", category: "sans", source: "web" },
  { name: "SF Pro", category: "sans", source: "system" },
  { name: "Segoe UI", category: "sans", source: "system" },
  { name: "Helvetica Neue", category: "sans", source: "system" },
  // Serif
  { name: "Merriweather", category: "serif", source: "web" },
  { name: "Lora", category: "serif", source: "web" },
  { name: "Literata", category: "serif", source: "web" },
  { name: "Newsreader", category: "serif", source: "web" },
  { name: "Source Serif 4", category: "serif", source: "web" },
  { name: "IBM Plex Serif", category: "serif", source: "web" },
  { name: "Spectral", category: "serif", source: "web" },
  { name: "Georgia", category: "serif", source: "system" },
  { name: "New York", category: "serif", source: "system" },
  // Monospace
  { name: "Source Code Pro", category: "mono", source: "web" },
  { name: "Google Sans Code", category: "mono", source: "web" },
  { name: "Google Sans Mono", category: "mono", source: "web" },
  { name: "JetBrains Mono", category: "mono", source: "web" },
  { name: "Fira Code", category: "mono", source: "web" },
  { name: "IBM Plex Mono", category: "mono", source: "web" },
  { name: "Geist Mono", category: "mono", source: "web" },
  { name: "Roboto Mono", category: "mono", source: "web" },
  { name: "DM Mono", category: "mono", source: "web" },
  { name: "Inconsolata", category: "mono", source: "web" },
  { name: "Space Mono", category: "mono", source: "web" },
  { name: "Ubuntu Mono", category: "mono", source: "web" },
  { name: "SF Mono", category: "mono", source: "system" },
  { name: "Menlo", category: "mono", source: "system" },
  { name: "Consolas", category: "mono", source: "system" },
  { name: "Cascadia Mono", category: "mono", source: "system" },
];

const ROLE_CATEGORY_ORDER: Record<FontRole, readonly FontCategory[]> = {
  interface: ["sans", "mono", "serif"],
  text: ["sans", "serif", "mono"],
  monospace: ["mono", "sans", "serif"],
};

export function getFontCatalogForRole(role: FontRole): FontCatalogEntry[] {
  const order = ROLE_CATEGORY_ORDER[role];
  return [...FONT_CATALOG].sort(
    (a, b) => order.indexOf(a.category) - order.indexOf(b.category),
  );
}

interface LocalFontDataLike {
  family?: string;
}

type WindowWithLocalFonts = Window & {
  queryLocalFonts?: () => Promise<LocalFontDataLike[]>;
};

let cachedLocalFonts: string[] | null = null;

export function isLocalFontAccessSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as WindowWithLocalFonts).queryLocalFonts === "function"
  );
}

export function getCachedLocalFonts(): readonly string[] {
  return cachedLocalFonts ?? [];
}

/**
 * Prompts the browser's Local Font Access API (Chromium desktop) on explicit user click
 * and returns deduplicated, sorted local font family names not already in FONT_CATALOG.
 */
export async function queryInstalledLocalFonts(): Promise<string[]> {
  if (!isLocalFontAccessSupported()) return [];
  const raw = await (window as WindowWithLocalFonts).queryLocalFonts!();
  const catalogNames = new Set(FONT_CATALOG.map((e) => e.name.toLowerCase()));
  const seen = new Set<string>();
  const families: string[] = [];

  for (const item of raw) {
    const family = typeof item?.family === "string" ? item.family.trim() : "";
    // Skip hidden/private OS system font faces (e.g. ".SF NS", ".AppleSystemUIFont")
    if (!family || family.startsWith(".")) continue;
    const key = family.toLowerCase();
    if (catalogNames.has(key) || seen.has(key)) continue;
    seen.add(key);
    families.push(family);
  }

  families.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  cachedLocalFonts = families;
  return families;
}

export function resetLocalFontsCacheForTests(): void {
  cachedLocalFonts = null;
}

/**
 * Verified Google Fonts CSS2 family specs, lazily loaded ONLY when a matching font is configured
 * so devices without the font installed locally (e.g. mobile Safari) still match Obsidian desktop.
 */
const GOOGLE_FONT_SPECS: Readonly<Record<string, string>> = {
  "atkinson hyperlegible": "Atkinson+Hyperlegible:ital,wght@0,400;0,700;1,400;1,700",
  "dm mono": "DM+Mono:ital,wght@0,400;0,500;1,400;1,500",
  "dm sans": "DM+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "fira code": "Fira+Code:wght@400;500;600;700",
  geist: "Geist:wght@400;500;600;700",
  "geist mono": "Geist+Mono:wght@400;500;600;700",
  "google sans": "Google+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "google sans code": "Google+Sans+Code:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "google sans flex": "Google+Sans+Flex:wght@400;500;600;700",
  "google sans mono": "Google+Sans+Mono:wght@400;500;700",
  "google sans text": "Google+Sans+Text:ital,wght@0,400;0,500;0,700;1,400;1,700",
  "ibm plex mono": "IBM+Plex+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "ibm plex sans": "IBM+Plex+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "ibm plex serif": "IBM+Plex+Serif:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  inconsolata: "Inconsolata:wght@400;500;600;700",
  inter: "Inter:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "jetbrains mono": "JetBrains+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  lato: "Lato:ital,wght@0,400;0,700;1,400;1,700",
  literata: "Literata:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  lora: "Lora:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  merriweather: "Merriweather:ital,wght@0,400;0,700;1,400;1,700",
  newsreader: "Newsreader:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  nunito: "Nunito:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "open sans": "Open+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "plus jakarta sans": "Plus+Jakarta+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  roboto: "Roboto:ital,wght@0,400;0,500;0,700;1,400;1,700",
  "roboto mono": "Roboto+Mono:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "source code pro": "Source+Code+Pro:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "source sans 3": "Source+Sans+3:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "source serif 4": "Source+Serif+4:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "space mono": "Space+Mono:ital,wght@0,400;0,700;1,400;1,700",
  spectral: "Spectral:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
  "ubuntu mono": "Ubuntu+Mono:ital,wght@0,400;0,700;1,400;1,700",
  "work sans": "Work+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400;1,700",
};

const CSS_GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
]);

const WEBFONT_LINK_ID = "glowink-webfonts";
const PREVIEW_WEBFONT_LINK_ID = "glowink-webfonts-preview";

const CATEGORY_GENERIC_FALLBACK: Record<FontCategory, string> = {
  sans: "sans-serif",
  serif: "serif",
  mono: "monospace",
};

export function formatCatalogPreviewFontFamily(entry: FontCatalogEntry): string {
  const escaped = entry.name.replace(/"/g, '\\"');
  return `"${escaped}", ${CATEGORY_GENERIC_FALLBACK[entry.category]}`;
}

/**
 * Builds a single text-subsetted Google Fonts CSS2 URL covering only the unique
 * characters appearing in catalog web-font names (~4 KB/font, ~125 KB total),
 * loaded lazily only when the user opens a font picker.
 */
export function buildPreviewGoogleFontsHref(): string {
  const webEntries = FONT_CATALOG.filter((e) => e.source === "web");
  const chars = Array.from(new Set(webEntries.map((e) => e.name).join("").split("")))
    .sort()
    .join("");
  const families = webEntries
    .map((e) => `family=${encodeURIComponent(e.name).replace(/%20/g, "+")}`)
    .sort();
  return `https://fonts.googleapis.com/css2?${families.join("&")}&text=${encodeURIComponent(chars)}&display=swap`;
}

export function ensurePreviewWebFontsLoaded(doc: Document = document): void {
  if (doc.getElementById(PREVIEW_WEBFONT_LINK_ID)) return;
  const link = doc.createElement("link");
  link.id = PREVIEW_WEBFONT_LINK_ID;
  link.rel = "stylesheet";
  link.href = buildPreviewGoogleFontsHref();
  // Always insert BEFORE the full active-font stylesheet so full charsets take precedence.
  const activeLink = doc.getElementById(WEBFONT_LINK_ID);
  if (activeLink && activeLink.parentNode === doc.head) {
    doc.head.insertBefore(link, activeLink);
  } else {
    doc.head.appendChild(link);
  }
}

export function clearPreviewWebFonts(doc: Document = document): void {
  doc.getElementById(PREVIEW_WEBFONT_LINK_ID)?.remove();
}

export function parseFontList(raw: string): string[] {
  if (!raw) return [];
  // Strip control characters and CSS-breaking characters before splitting.
  // eslint-disable-next-line no-control-regex
  const safe = raw.replace(/[\u0000-\u001f\u007f;{}\\]/g, "");
  const parts = safe.split(",");
  const seen = new Set<string>();
  const out: string[] = [];

  for (const part of parts) {
    let clean = part.trim();
    if (
      clean.length >= 2 &&
      ((clean[0] === '"' && clean[clean.length - 1] === '"') ||
        (clean[0] === "'" && clean[clean.length - 1] === "'"))
    ) {
      clean = clean.slice(1, -1).trim();
    }
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function normalizeFontFamily(raw: string): string {
  return parseFontList(raw).join(", ");
}

export function normalizeBaseFontSize(raw: number | null | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_BASE_FONT_SIZE;
  }
  return Math.max(MIN_BASE_FONT_SIZE, Math.min(MAX_BASE_FONT_SIZE, Math.round(raw)));
}

export function normalizeFontSettings(raw?: Partial<FontSettings> | null): FontSettings {
  return {
    interfaceFontFamily: normalizeFontFamily(raw?.interfaceFontFamily ?? ""),
    textFontFamily: normalizeFontFamily(raw?.textFontFamily ?? ""),
    monospaceFontFamily: normalizeFontFamily(raw?.monospaceFontFamily ?? ""),
    baseFontSize: normalizeBaseFontSize(raw?.baseFontSize),
  };
}

export function fontsEqual(a: FontSettings, b: FontSettings): boolean {
  const na = normalizeFontSettings(a);
  const nb = normalizeFontSettings(b);
  return (
    na.interfaceFontFamily === nb.interfaceFontFamily &&
    na.textFontFamily === nb.textFontFamily &&
    na.monospaceFontFamily === nb.monospaceFontFamily &&
    na.baseFontSize === nb.baseFontSize
  );
}

/**
 * Formats an Obsidian comma-separated font list into a safe CSS font-family stack
 * with the specified CSS custom-property fallback appended.
 */
export function formatCssFontStack(raw: string, fallbackVar: string): string {
  const families = parseFontList(raw);
  if (families.length === 0) return "";
  const formatted = families.map((name) => {
    const lower = name.toLowerCase();
    if (CSS_GENERIC_FAMILIES.has(lower)) {
      return lower;
    }
    const escaped = name.replace(/"/g, '\\"');
    return `"${escaped}"`;
  });
  return `${formatted.join(", ")}, var(${fallbackVar})`;
}

export function resolveVaultFonts(
  config: Pick<
    VaultConfig,
    "fonts" | "interfaceFontFamily" | "textFontFamily" | "monospaceFontFamily" | "baseFontSize"
  >,
  activeVault: string,
): FontSettings {
  const list: VaultFontConfig[] = config.fonts ?? [];
  const matched = list.find((f) => f.vault === activeVault);
  if (matched) {
    return normalizeFontSettings(matched);
  }
  if (activeVault === "") {
    return normalizeFontSettings({
      interfaceFontFamily: config.interfaceFontFamily,
      textFontFamily: config.textFontFamily,
      monospaceFontFamily: config.monospaceFontFamily,
      baseFontSize: config.baseFontSize,
    });
  }
  return { ...DEFAULT_FONT_SETTINGS };
}

export function buildGoogleFontsHref(settings: FontSettings): string | null {
  const allNames = [
    ...parseFontList(settings.interfaceFontFamily),
    ...parseFontList(settings.textFontFamily),
    ...parseFontList(settings.monospaceFontFamily),
  ];
  const specs: string[] = [];
  const seen = new Set<string>();
  for (const name of allNames) {
    const spec = GOOGLE_FONT_SPECS[name.toLowerCase()];
    if (spec && !seen.has(spec)) {
      seen.add(spec);
      specs.push(`family=${spec}`);
    }
  }
  if (specs.length === 0) return null;
  specs.sort();
  return `https://fonts.googleapis.com/css2?${specs.join("&")}&display=swap`;
}

export function ensureWebFontsLoaded(
  settings: FontSettings,
  doc: Document = document,
): void {
  const href = buildGoogleFontsHref(settings);
  const existing = doc.getElementById(WEBFONT_LINK_ID) as HTMLLinkElement | null;
  if (!href) {
    existing?.remove();
    return;
  }
  if (existing) {
    if (existing.getAttribute("href") !== href) {
      existing.setAttribute("href", href);
    }
    return;
  }
  const link = doc.createElement("link");
  link.id = WEBFONT_LINK_ID;
  link.rel = "stylesheet";
  link.href = href;
  doc.head.appendChild(link);
}

/**
 * Applies Obsidian-compatible CSS typography variables to :root:
 * - --font-interface falls back to --font-default
 * - --font-text falls back to --font-interface (so Interface font cascades into notes unless Text font is set)
 * - --font-monospace falls back to --font-monospace-default
 * - --font-text-size controls reading view & editor text size in px
 */
export function applyFontSettings(
  settings: FontSettings,
  el: HTMLElement = document.documentElement,
): void {
  const norm = normalizeFontSettings(settings);

  const interfaceStack = formatCssFontStack(norm.interfaceFontFamily, "--font-default");
  if (interfaceStack) {
    el.style.setProperty("--font-interface", interfaceStack);
  } else {
    el.style.removeProperty("--font-interface");
  }

  const textStack = formatCssFontStack(norm.textFontFamily, "--font-interface");
  if (textStack) {
    el.style.setProperty("--font-text", textStack);
  } else {
    el.style.removeProperty("--font-text");
  }

  const monoStack = formatCssFontStack(norm.monospaceFontFamily, "--font-monospace-default");
  if (monoStack) {
    el.style.setProperty("--font-monospace", monoStack);
  } else {
    el.style.removeProperty("--font-monospace");
  }

  if (norm.baseFontSize !== DEFAULT_BASE_FONT_SIZE) {
    el.style.setProperty("--font-text-size", `${norm.baseFontSize}px`);
  } else {
    el.style.removeProperty("--font-text-size");
  }

  if (el.ownerDocument) {
    ensureWebFontsLoaded(norm, el.ownerDocument);
  }
}
