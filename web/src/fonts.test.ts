import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_BASE_FONT_SIZE,
  DEFAULT_FONT_SETTINGS,
  applyFontSettings,
  buildGoogleFontsHref,
  buildPreviewGoogleFontsHref,
  clearPreviewWebFonts,
  ensurePreviewWebFontsLoaded,
  fontsEqual,
  formatCssFontStack,
  getCachedLocalFonts,
  isLocalFontAccessSupported,
  normalizeFontFamily,
  normalizeFontSettings,
  parseFontList,
  queryInstalledLocalFonts,
  resetLocalFontsCacheForTests,
  resolveVaultFonts,
} from "./fonts";

describe("fonts", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("style");
    document.getElementById("glowink-webfonts")?.remove();
    document.getElementById("glowink-webfonts-preview")?.remove();
    delete (window as { queryLocalFonts?: unknown }).queryLocalFonts;
    resetLocalFontsCacheForTests();
  });

  it("parses, normalizes, deduplicates, and sanitizes Obsidian comma-separated font lists", () => {
    expect(parseFontList(`"Source Code Pro", Inter, 'source code pro', , Georgia`)).toEqual([
      "Source Code Pro",
      "Inter",
      "Georgia",
    ]);
    expect(normalizeFontFamily(`  "JetBrains Mono" , Menlo `)).toBe("JetBrains Mono, Menlo");
    expect(normalizeFontFamily("Inter; } body { color: red")).not.toMatch(/[;{}\\]/);
    expect(normalizeFontFamily("   ,  ")).toBe("");
  });

  it("formats CSS font stacks with proper quoting and unquoted generic family keywords", () => {
    expect(formatCssFontStack("", "--font-default")).toBe("");
    expect(formatCssFontStack("Source Code Pro", "--font-default")).toBe(
      `"Source Code Pro", var(--font-default)`,
    );
    expect(formatCssFontStack("Lora, Georgia, serif", "--font-interface")).toBe(
      `"Lora", "Georgia", serif, var(--font-interface)`,
    );
    expect(formatCssFontStack("JetBrains Mono, ui-monospace, monospace", "--font-monospace-default")).toBe(
      `"JetBrains Mono", ui-monospace, monospace, var(--font-monospace-default)`,
    );
  });

  it("normalizes and compares FontSettings including baseFontSize bounds", () => {
    expect(normalizeFontSettings({ baseFontSize: 0 })).toEqual(DEFAULT_FONT_SETTINGS);
    expect(normalizeFontSettings({ baseFontSize: 3 }).baseFontSize).toBe(8);
    expect(normalizeFontSettings({ baseFontSize: 99 }).baseFontSize).toBe(48);
    expect(normalizeFontSettings({ baseFontSize: 17.6 }).baseFontSize).toBe(18);

    expect(
      fontsEqual(
        { interfaceFontFamily: `"Source Code Pro"`, textFontFamily: "", monospaceFontFamily: "", baseFontSize: 16 },
        { interfaceFontFamily: "Source Code Pro", textFontFamily: "  ", monospaceFontFamily: "", baseFontSize: 0 },
      ),
    ).toBe(true);
    expect(
      fontsEqual(DEFAULT_FONT_SETTINGS, { ...DEFAULT_FONT_SETTINGS, baseFontSize: 18 }),
    ).toBe(false);
  });

  it("applies Obsidian CSS variables so blank Text font inherits Interface font, and resets cleanly", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);

    // Setting only Interface font sets --font-interface and leaves --font-text unset (inherits --font-interface)
    applyFontSettings(
      {
        interfaceFontFamily: "Source Code Pro",
        textFontFamily: "",
        monospaceFontFamily: "",
        baseFontSize: DEFAULT_BASE_FONT_SIZE,
      },
      el,
    );
    expect(el.style.getPropertyValue("--font-interface")).toBe(`"Source Code Pro", var(--font-default)`);
    expect(el.style.getPropertyValue("--font-text")).toBe("");
    expect(el.style.getPropertyValue("--font-monospace")).toBe("");
    expect(el.style.getPropertyValue("--font-text-size")).toBe("");

    // Setting Text, Monospace, and custom baseFontSize applies all overrides
    applyFontSettings(
      {
        interfaceFontFamily: "Inter",
        textFontFamily: "Lora, serif",
        monospaceFontFamily: "JetBrains Mono",
        baseFontSize: 18,
      },
      el,
    );
    expect(el.style.getPropertyValue("--font-interface")).toBe(`"Inter", var(--font-default)`);
    expect(el.style.getPropertyValue("--font-text")).toBe(`"Lora", serif, var(--font-interface)`);
    expect(el.style.getPropertyValue("--font-monospace")).toBe(
      `"JetBrains Mono", var(--font-monospace-default)`,
    );
    expect(el.style.getPropertyValue("--font-text-size")).toBe("18px");

    // Resetting removes all inline overrides
    applyFontSettings(DEFAULT_FONT_SETTINGS, el);
    expect(el.style.getPropertyValue("--font-interface")).toBe("");
    expect(el.style.getPropertyValue("--font-text")).toBe("");
    expect(el.style.getPropertyValue("--font-monospace")).toBe("");
    expect(el.style.getPropertyValue("--font-text-size")).toBe("");

    el.remove();
  });

  it("lazily injects a Google Fonts stylesheet only for curated web fonts and removes it when cleared", () => {
    // System / local fonts -> no external stylesheet
    expect(
      buildGoogleFontsHref({
        interfaceFontFamily: "SF Pro, Helvetica Neue",
        textFontFamily: "Georgia",
        monospaceFontFamily: "Menlo",
        baseFontSize: 16,
      }),
    ).toBeNull();

    applyFontSettings({
      interfaceFontFamily: "SF Pro",
      textFontFamily: "",
      monospaceFontFamily: "Menlo",
      baseFontSize: 16,
    });
    expect(document.getElementById("glowink-webfonts")).toBeNull();

    // Known Google Fonts -> single clean stylesheet link
    applyFontSettings({
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "Lora",
      monospaceFontFamily: "JetBrains Mono",
      baseFontSize: 16,
    });
    const link = document.getElementById("glowink-webfonts") as HTMLLinkElement | null;
    expect(link).not.toBeNull();
    expect(link!.href).toContain("https://fonts.googleapis.com/css2?");
    expect(link!.href).toContain("Source+Code+Pro");
    expect(link!.href).toContain("Lora");
    expect(link!.href).toContain("JetBrains+Mono");
    expect(link!.href).toContain("display=swap");

    // Resetting removes the stylesheet
    applyFontSettings(DEFAULT_FONT_SETTINGS);
    expect(document.getElementById("glowink-webfonts")).toBeNull();
  });

  it("loads text-subsetted preview fonts strictly before the full active-font stylesheet and cleans up on clear", () => {
    const previewHref = buildPreviewGoogleFontsHref();
    expect(previewHref).toContain("https://fonts.googleapis.com/css2?");
    expect(previewHref).toContain("&text=");
    expect(previewHref).toContain("Source+Code+Pro");
    expect(previewHref).toContain("Google+Sans");
    expect(previewHref).toContain("Google+Sans+Code");

    // Full active font already loaded
    applyFontSettings({
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
    });
    ensurePreviewWebFontsLoaded();

    const previewLink = document.getElementById("glowink-webfonts-preview") as HTMLLinkElement | null;
    const activeLink = document.getElementById("glowink-webfonts") as HTMLLinkElement | null;
    expect(previewLink).not.toBeNull();
    expect(activeLink).not.toBeNull();
    // Preview subset must precede full active font in document.head so full charsets always win
    expect(previewLink!.compareDocumentPosition(activeLink!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    clearPreviewWebFonts();
    expect(document.getElementById("glowink-webfonts-preview")).toBeNull();
    expect(document.getElementById("glowink-webfonts")).not.toBeNull();
  });

  it("resolves per-vault font configs with root fallback", () => {
    const config = {
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
      fonts: [
        {
          vault: "",
          interfaceFontFamily: "Source Code Pro",
          textFontFamily: "",
          monospaceFontFamily: "",
          baseFontSize: 16,
        },
        {
          vault: "Work",
          interfaceFontFamily: "",
          textFontFamily: "Source Code Pro",
          monospaceFontFamily: "JetBrains Mono",
          baseFontSize: 18,
        },
      ],
    };

    expect(resolveVaultFonts(config, "")).toEqual({
      interfaceFontFamily: "Source Code Pro",
      textFontFamily: "",
      monospaceFontFamily: "",
      baseFontSize: 16,
    });
    expect(resolveVaultFonts(config, "Work")).toEqual({
      interfaceFontFamily: "",
      textFontFamily: "Source Code Pro",
      monospaceFontFamily: "JetBrains Mono",
      baseFontSize: 18,
    });
    expect(resolveVaultFonts(config, "Unknown")).toEqual(DEFAULT_FONT_SETTINGS);
  });

  it("detects installed local fonts via Local Font Access API, filtering private dot-fonts and catalog duplicates", async () => {
    expect(isLocalFontAccessSupported()).toBe(false);
    expect(await queryInstalledLocalFonts()).toEqual([]);

    (window as { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts = async () => [
      { family: ".SF NS" },
      { family: "Inter" },
      { family: "Maple Mono" },
      { family: "maple mono" },
      { family: "Avenir Next" },
    ];

    expect(isLocalFontAccessSupported()).toBe(true);
    const detected = await queryInstalledLocalFonts();
    expect(detected).toEqual(["Avenir Next", "Maple Mono"]);
    expect(getCachedLocalFonts()).toEqual(["Avenir Next", "Maple Mono"]);
  });
});
