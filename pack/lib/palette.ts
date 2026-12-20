/**
 * Shared visual tokens, OKLCH brand palettes, and micro-UI helpers for NusaCode.
 *
 * Centralises the NusaGate emerald & silver palette across the splash, welcome
 * screen, setup wizard, tool cards, and ask panel, adapting cleanly between dark
 * and light terminal themes.
 */
import type { Color, TerminalColorMode } from "@earendil-works/pi-tui";
import { foregroundAnsi, mixColors, parseColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";

export type BrandAppearance = "dark" | "light";

export interface BrandPalette {
  /** Top-to-bottom gradient for the N's silver/slate left & diagonal face. */
  readonly silver: readonly [Color, Color];
  /** Top-to-bottom gradient for the N's emerald right face. */
  readonly emerald: readonly [Color, Color];
  /** Top-to-bottom gradient for the lit inner bevel edge of the N. */
  readonly edge: readonly [Color, Color];
  /** Halo ring ramp: faint trail → NusaGate emerald → bright comet core. */
  readonly haloDim: Color;
  readonly haloMid: Color;
  readonly haloCore: Color;
  /** Wordmark colours ("Nusa" silver, "Code" emerald) and reveal flash. */
  readonly wordSilver: Color;
  readonly wordEmerald: Color;
  readonly wordGlow: Color;
  /** Splash fade-in endpoints for the tagline and skip hint. */
  readonly taglineStart: Color;
  readonly taglineEnd: Color;
  readonly hintStart: Color;
  readonly hintEnd: Color;
  /** Converging orbital dust endpoints during splash assembly. */
  readonly dustDim: Color;
  readonly dustBright: Color;
  /** Specular sweep sheen across the settled N. */
  readonly sheen: Color;
}

const DARK_PALETTE: BrandPalette = {
  silver: [parseColor("#eef6f2"), parseColor("#8da69b")],
  emerald: [parseColor("#5ae8a7"), parseColor("#0c714c")],
  edge: [parseColor("#95f7ca"), parseColor("#38c488")],
  haloDim: parseColor("#156346"),
  haloMid: parseColor("#4ed899"),
  haloCore: parseColor("#f2fff9"),
  wordSilver: parseColor("#e8f3ee"),
  wordEmerald: parseColor("#54e0a0"),
  wordGlow: parseColor("#f4fff9"),
  taglineStart: parseColor("#0c2a1f"),
  taglineEnd: parseColor("#93b3a4"),
  hintStart: parseColor("#0c2a1f"),
  hintEnd: parseColor("#6d8b7e"),
  dustDim: parseColor("#103b2a"),
  dustBright: parseColor("#4ed899"),
  sheen: parseColor("#f4fff9"),
};

const LIGHT_PALETTE: BrandPalette = {
  silver: [parseColor("#2a4038"), parseColor("#5f786e")],
  emerald: [parseColor("#0f8f60"), parseColor("#054a31")],
  edge: [parseColor("#18b279"), parseColor("#0a6f4a")],
  haloDim: parseColor("#84c4a8"),
  haloMid: parseColor("#0e8559"),
  haloCore: parseColor("#033322"),
  wordSilver: parseColor("#162d25"),
  wordEmerald: parseColor("#0a6e4a"),
  wordGlow: parseColor("#3bd491"),
  taglineStart: parseColor("#d6e6de"),
  taglineEnd: parseColor("#465f55"),
  hintStart: parseColor("#d6e6de"),
  hintEnd: parseColor("#637b71"),
  dustDim: parseColor("#b6d4c6"),
  dustBright: parseColor("#0e8559"),
  sheen: parseColor("#7cf0bb"),
};

const RESET_FG = "\x1b[39m";
const BRAILLE_SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** The NusaGate N mark by material: S silver face, G emerald face, g lit inner bevel. */
export const LOGO: readonly string[] = [
  "              GGGGG     ",
  "    SSSSS     GGGGGG    ",
  "   SSSSSSSS   GGGGGG    ",
  "   SSSSSSSSS  GGGGGG    ",
  "   SSSS SSSSS GGGGGG    ",
  "   SSgG  SSSSSSGGGGG    ",
  "   SSgG   SSSSSSGGGG    ",
  "   SSgG    SSSSSSSGG    ",
  "   SSgG     SSSSSSSS    ",
  "   SSgG      SSSSSSS    ",
  "   SSgG       SSSSSS    ",
];

/** Sculptural single-cell block glyphs for the N mark (gap-free at both 1x and 2x scale). */
export const LOGO_GLYPHS: Readonly<Record<string, string>> = { S: "█", G: "█", g: "█" };

/**
 * Computes the shaded base colour of a logo cell at (col, row) with subtle vertical
 * gradient and horizontal bevel lighting so the N reads with metallic/glass depth.
 */
export function logoCellColor(
  material: string,
  col: number,
  row: number,
  width: number,
  height: number,
  palette: BrandPalette,
): Color | null {
  const vertical = height > 1 ? row / (height - 1) : 0;
  const horizontal = width > 1 ? col / (width - 1) : 0;
  if (material === "S") {
    const base = mixOklch(palette.silver[0], palette.silver[1], vertical);
    // Subtle top-left catchlight across the silver stroke.
    const catchlight = Math.max(0, 1 - horizontal * 1.4) * (1 - vertical * 0.5) * 0.14;
    return catchlight > 0 ? mixOklch(base, palette.sheen, catchlight) : base;
  }
  if (material === "G") {
    const base = mixOklch(palette.emerald[0], palette.emerald[1], vertical);
    // Right edge of the emerald stroke catches a gentle highlight.
    const rim = Math.max(0, (horizontal - 0.55) / 0.45) * (1 - vertical * 0.6) * 0.16;
    return rim > 0 ? mixOklch(base, palette.sheen, rim) : base;
  }
  if (material === "g") {
    return mixOklch(palette.edge[0], palette.edge[1], vertical);
  }
  return null;
}

export function brandPalette(appearance: BrandAppearance = "dark"): BrandPalette {
  return appearance === "light" ? LIGHT_PALETTE : DARK_PALETTE;
}

/** Reads light/dark appearance from a Theme, defaulting to dark for minimal test mocks. */
export function themeAppearance(theme: { appearance?: unknown } | undefined): BrandAppearance {
  return theme?.appearance === "light" ? "light" : "dark";
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Perceptually smooth colour interpolation in OKLCH space. */
export function mixOklch(first: Color, second: Color, amount: number): Color {
  return mixColors(first, second, clamp01(amount), "oklch");
}

/** Halo ramp colour for an intensity in [0, 1]. */
export function haloRampColor(level: number, palette: BrandPalette): Color {
  const t = clamp01(level);
  return t < 0.58
    ? mixOklch(palette.haloDim, palette.haloMid, t / 0.58)
    : mixOklch(palette.haloMid, palette.haloCore, (t - 0.58) / 0.42);
}

/**
 * Custom animated working indicator for pi's streaming loader: a 3-cell orbital
 * emerald light pulse that echoes the NusaGate halo. Every glyph is single-cell.
 */
export function workingIndicatorFrames(mode: TerminalColorMode, appearance: BrandAppearance = "dark"): string[] {
  const palette = brandPalette(appearance);
  const steps = 12;
  const frames: string[] = [];
  for (let step = 0; step < steps; step++) {
    const phase = (step / steps) * 2 * Math.PI;
    let out = "";
    for (let dot = 0; dot < 3; dot++) {
      // Travelling wave across the three cells with gentle wrap-around.
      const wave = 0.5 + 0.5 * Math.cos(phase - dot * 1.35);
      const level = 0.16 + 0.84 * wave * wave;
      const glyph = level > 0.72 ? "●" : level > 0.38 ? "•" : "·";
      out += foregroundAnsi(haloRampColor(level, palette), mode) + glyph;
    }
    frames.push(out + RESET_FG);
  }
  return frames;
}

/** One luminous braille spinner cell for pending tool cards and verification states. */
export function toolSpinnerFrame(
  tick: number,
  mode: TerminalColorMode = "truecolor",
  appearance: BrandAppearance = "dark",
): string {
  const palette = brandPalette(appearance);
  const glyph = BRAILLE_SPINNER[((tick % BRAILLE_SPINNER.length) + BRAILLE_SPINNER.length) % BRAILLE_SPINNER.length]!;
  const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin((tick / BRAILLE_SPINNER.length) * 2 * Math.PI));
  return `${foregroundAnsi(haloRampColor(pulse, palette), mode)}${glyph}${RESET_FG}`;
}

/**
 * Thin architectural progress gauge using box-drawing strokes (`━` filled, `─` track).
 * Colour shifts from success → accent → warning → error as usage rises.
 */
export function contextGauge(percent: number | null, width: number, theme: Pick<Theme, "fg">): string {
  const cells = Math.max(1, width);
  if (percent === null) return theme.fg("dim", "─".repeat(cells));
  const ratio = clamp01(percent / 100);
  const filled = ratio > 0 ? Math.max(1, Math.round(ratio * cells)) : 0;
  const tone = percent > 90 ? "error" : percent > 70 ? "warning" : percent > 45 ? "accent" : "success";
  return theme.fg(tone, "━".repeat(filled)) + theme.fg("borderMuted", "─".repeat(cells - filled));
}

const KEY_LEAD = /^(ctrl\+\w+|alt\+\w+|shift\+\w+|↑↓|↑|↓|←→|enter|space|spasi|tab|esc|escape|\/|!)/i;

/**
 * Styles a `·`-separated keyboard hint bar without altering a single visible character:
 * leading key tokens get higher contrast while descriptions remain calm and muted.
 */
export function styleHints(hints: string, theme: Pick<Theme, "fg">): string {
  return hints
    .split(" · ")
    .map((segment) => {
      const match = KEY_LEAD.exec(segment);
      if (!match) return theme.fg("dim", segment);
      const key = match[0];
      const rest = segment.slice(key.length);
      return theme.fg("muted", key) + theme.fg("dim", rest);
    })
    .join(theme.fg("border", " · "));
}

/**
 * Full-width active selection highlight bar. Uses `selectedBg` when `theme.bg` is
 * present, re-applying the background after any full SGR reset (`\x1b[0m`) so
 * truncated rows stay solidly highlighted edge-to-edge.
 */
export function highlightRow(
  content: string,
  width: number,
  theme: { bg?: Theme["bg"]; getBgAnsi?: Theme["getBgAnsi"] },
): string {
  const fitted = visibleWidth(content) > width ? truncateToWidth(content, width, "…") : content;
  const pad = " ".repeat(Math.max(0, width - visibleWidth(fitted)));
  const row = fitted + pad;
  if (typeof theme.bg !== "function") return row;
  const bgAnsi = typeof theme.getBgAnsi === "function" ? theme.getBgAnsi("selectedBg") : "";
  const safe = bgAnsi ? row.replace(/\x1b\[0?m/g, (seq) => `${seq}${bgAnsi}`) : row;
  return theme.bg("selectedBg", safe);
}

/**
 * Formats a tool call target so file paths dim the parent directory and spotlight
 * the filename, while commands and queries stay uniformly muted.
 */
export function formatPathTarget(target: string, theme: Pick<Theme, "fg">): string {
  if (!target) return "";
  if (/\s/.test(target)) return theme.fg("muted", target);
  const slash = Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"));
  if (slash < 0 || slash === target.length - 1) return theme.fg("text", target);
  const dir = target.slice(0, slash + 1);
  const file = target.slice(slash + 1);
  return theme.fg("dim", dir) + theme.fg("text", file);
}
