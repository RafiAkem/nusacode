/**
 * The opening scene of `/setup`, choreographed around NusaGate's emerald & silver
 * mark: the sculptural N encircled by a tilted orbital halo of light.
 *
 * Luminous orbital dust spirals counter-clockwise into the N along a bottom-left to
 * top-right wave, locking into bevel-lit blocks with a specular flash. Immediately
 * as the final cell lands, a bright comet ignites on the left edge and sweeps
 * around the tilted 3D ellipse, casting radial OKLCH light spill onto the N. As
 * the comet crosses the front arc, the wordmark crystallizes with ease-out timing;
 * when the ring closes, a synchronized pulse sweeps a diagonal metallic sheen
 * across the N, expands a center hairline rule, shimmers the wordmark, and brings
 * in the tagline and skip hint before settling into a calm orbiting glint.
 *
 * The scene sits on the terminal's own background: no cell background colour is
 * ever painted, so terminals without synchronized output stay flicker-free.
 *
 * Every frame is a pure function of (size, elapsed, mode, appearance), so the
 * scene is testable without a terminal: see pack/test/splash.test.ts.
 */
import type { Color } from "@earendil-works/pi-tui";
import { foregroundAnsi } from "@earendil-works/pi-tui";
import { messages } from "./i18n.ts";
import {
  LOGO,
  LOGO_GLYPHS,
  brandPalette,
  clamp01,
  haloRampColor,
  logoCellColor,
  mixOklch,
  type BrandAppearance,
} from "./palette.ts";

const EN = { tagline: "A coding agent that shows what every prompt costs", hint: "press enter to continue" };
const t = messages(EN, { tagline: "Coding agent yang menunjukkan biaya setiap prompt", hint: "tekan enter untuk lanjut" });

/** The wizard moves on after this, unless a key gets there first. */
export const SPLASH_MS = 3_000;
/** Everything has arrived by this point; after it only the halo's glint moves. */
export const SPLASH_SETTLED_MS = 2_250;

type Mode = Parameters<typeof foregroundAnsi>[1];

const RESET = "\x1b[0m";
const BOLD = "\x1b[1m";
const BOLD_OFF = "\x1b[22m";

/** Each speck spirals home for FLIGHT_MS; wave delays are normalized so the last lands exactly at GATHER_MS. */
const FLIGHT_MS = 580;
export const GATHER_MS = 950;
/** How long a landed cell holds its white-mint specular flash before cooling in OKLCH. */
const FLASH_MS = 180;
/** Specks fade in smoothly from background-blended dust over this duration. */
const DUST_FADE_MS = 180;

/** The comet draws the halo: one lap, igniting 30ms after the letter locks in. */
export const HALO_START_MS = 980;
const HALO_DRAW_MS = 740;
/** The ring pulses once when the lap closes, triggering the N's diagonal sheen and wordmark shimmer. */
const PULSE_START_MS = HALO_START_MS + HALO_DRAW_MS;
const PULSE_MS = 320;
/** While the scene holds, a soft glint keeps circling the ring. */
const GLINT_START_MS = PULSE_START_MS + PULSE_MS;
const GLINT_LAP_MS = 1_450;
const GLINT_FADE_MS = 200;
/** Angular tail lengths for the comet and the resting glint. */
const TAIL = 1.15;
const GLINT_TAIL = 1.45;
/** Radial reach of the comet's light spill onto the N, in columns. */
const SPILL_RADIUS = 6;

const WORD_NUSA = "Nusa";
const WORD_CODE = "Code";
const WORDMARK = WORD_NUSA + WORD_CODE;
const WORD_START_MS = 1_220;
const WORD_STAGGER_MS = 340;
/** Each letter crystallizes through `·` -> `─` -> bold glowing glyph over this duration. */
const WORD_CRYSTALLIZE_MS = 140;
const WORD_COOL_MS = 220;

/** Subtle center hairline rule between wordmark and tagline. */
const RULE_START_MS = 1_680;
const RULE_DURATION_MS = 280;

/** The English lines, for tests; the frame draws whichever language is in use. */
export const TAGLINE = EN.tagline;
const TAGLINE_START_MS = 1_820;
const TAGLINE_FADE_MS = 300;

export const SKIP_HINT = EN.hint;
const HINT_START_MS = PULSE_START_MS + PULSE_MS;
const HINT_FADE_MS = SPLASH_SETTLED_MS - HINT_START_MS;

/** Below this there is no room for the mark, and the splash keeps just the words. */
const MIN_ART_WIDTH = 34;

/** Stable noise in [0, 1) for a cell and a channel. */
function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ Math.imul(seed + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const easeOutCubic = (t: number): number => 1 - (1 - t) ** 3;
const easeOutQuart = (t: number): number => 1 - (1 - t) ** 4;
const easeInOutSine = (t: number): number => 0.5 - 0.5 * Math.cos(Math.PI * t);
const TAU = 2 * Math.PI;
const wrap = (angle: number): number => ((angle % TAU) + TAU) % TAU;

/** The mark, doubled in both axes when the terminal has room for it. */
function markArt(scale: 1 | 2): readonly string[] {
  if (scale === 1) return LOGO;
  return LOGO.flatMap((line) => {
    let wide = "";
    for (const char of line) wide += char === " " ? "  " : `${char}${char}`;
    return [wide, wide];
  });
}

interface MarkCell {
  col: number;
  row: number;
  material: string;
  glyph: string;
  /** Normalized bottom-left to top-right diagonal position in [0, 1]. */
  order: number;
  radiusHash: number;
  swirlHash: number;
  fadeHash: number;
  angleJitter: number;
}

function buildMarkCells(art: readonly string[]): MarkCell[] {
  const height = art.length;
  const width = height > 0 ? art[0]!.length : 0;
  const denom = Math.max(1, width - 1 + height - 1);
  const raw: { col: number; row: number; material: string; glyph: string; diag: number }[] = [];
  let minDiag = Infinity;
  let maxDiag = -Infinity;
  art.forEach((line, row) => {
    let col = 0;
    for (const material of line) {
      const x = col++;
      const glyph = LOGO_GLYPHS[material];
      if (!glyph) continue;
      const diag = (x + (height - 1 - row)) / denom;
      if (diag < minDiag) minDiag = diag;
      if (diag > maxDiag) maxDiag = diag;
      raw.push({ col: x, row, material, glyph, diag });
    }
  });
  const span = maxDiag - minDiag;
  return raw.map(({ col, row, material, glyph, diag }) => ({
    col,
    row,
    material,
    glyph,
    order: span > 0 ? (diag - minDiag) / span : 0,
    radiusHash: hash(col, row, 1),
    swirlHash: hash(col, row, 2),
    fadeHash: hash(col, row, 3),
    angleJitter: (hash(col, row, 4) - 0.5) * 0.5,
  }));
}

const ART_SCALE_1 = markArt(1);
const ART_SCALE_2 = markArt(2);
const CELLS_SCALE_1 = buildMarkCells(ART_SCALE_1);
const CELLS_SCALE_2 = buildMarkCells(ART_SCALE_2);

/** Non-uniform ease-out start timestamp for letter `index` (shrinking gaps across the wordmark). */
function wordLetterStart(index: number): number {
  const frac = index / Math.max(1, WORDMARK.length - 1);
  return WORD_START_MS + Math.round(WORD_STAGGER_MS * (1 - (1 - frac) ** 1.6));
}

interface Layout {
  art: readonly string[];
  markCells: readonly MarkCell[];
  scale: 1 | 2;
  artLeft: number;
  artTop: number;
  wordRow: number;
  taglineRow: number;
  hintRow: number;
}

function layout(w: number, h: number): Layout {
  const hintRow = h - 1;
  // Rows above the hint: the mark (the halo stays inside its rows), a gap, the
  // wordmark, hairline row, and the tagline.
  const usable = Math.max(0, hintRow - 1);
  let art: readonly string[] = [];
  let markCells: readonly MarkCell[] = [];
  let scale: 1 | 2 = 1;
  // The halo reaches a few cells past the letter on both sides, hence the margins.
  if (w >= ART_SCALE_2[0]!.length + 14 && usable >= ART_SCALE_2.length + 5) {
    art = ART_SCALE_2;
    markCells = CELLS_SCALE_2;
    scale = 2;
  } else if (w >= Math.max(MIN_ART_WIDTH, ART_SCALE_1[0]!.length + 10) && usable >= ART_SCALE_1.length + 4) {
    art = ART_SCALE_1;
    markCells = CELLS_SCALE_1;
  }
  const block = art.length > 0 ? art.length + 4 : 3;
  const top = Math.max(0, Math.floor((usable - block) / 2));
  const wordRow = art.length > 0 ? top + art.length + 1 : top;
  return {
    art,
    markCells,
    scale,
    artLeft: art.length > 0 ? Math.floor((w - art[0]!.length) / 2) : 0,
    artTop: top,
    wordRow,
    taglineRow: wordRow + 2,
    hintRow,
  };
}

/** The halo's ellipse, in cell coordinates where a row's centre is its index. */
export interface HaloShape {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** How far the right end rises above the left, halved. */
  tilt: number;
}

export function haloShape(artLeft: number, artTop: number, artWidth: number, artHeight: number, scale: 1 | 2): HaloShape {
  return {
    cx: artLeft + artWidth / 2 - 0.5,
    // A touch above the letter's middle, where the ring crosses it in the logo.
    cy: artTop + (artHeight - 1) * 0.48,
    rx: artWidth / 2 + 2.5 * scale,
    ry: 1.25 * scale,
    tilt: 1.8 * scale,
  };
}

/** A point on the halo at angle θ. θ = 0 is the right end, and sin θ > 0 is the near arc. */
function haloPoint(shape: HaloShape, theta: number): { x: number; y: number } {
  return {
    x: shape.cx + shape.rx * Math.cos(theta),
    y: shape.cy + shape.ry * Math.sin(theta) - shape.tilt * Math.cos(theta),
  };
}

/** One cell of the ring. */
interface HaloCell {
  x: number;
  y: number;
  theta: number;
  glyph: string;
  front: boolean;
}

function haloCellCoord(shape: HaloShape, theta: number): { column: number; half: number; row: number } {
  const { x, y } = haloPoint(shape, theta);
  const column = Math.round(x);
  const half = Math.round(y * 2);
  return { column, half, row: Math.floor(half / 2) };
}

/**
 * The ring as cells. It is traced at half-row resolution: a point in the upper half
 * of a cell draws `─`, one in the lower half draws `_`, so a slanted ring steps
 * smoothly instead of jumping a whole row at a time. The single outermost left and
 * right tip cells, where the ring turns, are `(` and `)`.
 */
export function haloCells(shape: HaloShape): HaloCell[] {
  const raw = Math.max(360, Math.ceil(TAU * shape.rx * 4));
  // Even sample count guarantees exact sampling at θ = 0 and θ = π.
  const samples = raw + (raw % 2);
  const cells = new Map<string, HaloCell>();
  for (let i = 0; i < samples; i++) {
    const theta = (i / samples) * TAU;
    const { column, half, row } = haloCellCoord(shape, theta);
    const glyph = half % 2 === 0 ? "─" : "_";
    const front = Math.sin(theta) > 0;
    const key = `${column},${row}`;
    const seen = cells.get(key);
    // Where the arcs meet in one cell, the near one wins: it is in front.
    if (seen && (seen.front || !front)) continue;
    cells.set(key, { x: column, y: row, theta, glyph, front });
  }
  const left = haloCellCoord(shape, Math.PI);
  const right = haloCellCoord(shape, 0);
  const leftCell = cells.get(`${left.column},${left.row}`);
  const rightCell = cells.get(`${right.column},${right.row}`);
  if (leftCell) leftCell.glyph = "(";
  if (rightCell) rightCell.glyph = ")";
  return [...cells.values()];
}

/** Where the drawing comet is at `elapsed`, as an angle, or null when it is not out. */
function lightAngle(elapsed: number): number | null {
  const p = (elapsed - HALO_START_MS) / HALO_DRAW_MS;
  if (p < 0 || p >= 1) return null;
  // Crisp launch, authoritative sweep across the front arc, firm arrival at closure.
  const eased = 0.8 * p + 0.2 * easeInOutSine(p);
  return Math.PI - TAU * eased;
}

function pulseProgressAt(elapsed: number): number | null {
  const since = elapsed - PULSE_START_MS;
  return since >= 0 && since <= PULSE_MS ? since / PULSE_MS : null;
}

/** Brightness of one ring cell, 0..1, and how far behind the drawing comet it is. */
function haloLight(cell: HaloCell, elapsed: number, pulse: number, glintAngle: number | null, glintFade: number): { level: number; behind: number | null } {
  if (elapsed < HALO_START_MS) return { level: 0, behind: null };
  // The resting ring: brightest on the right, by the green stroke, and on the near arc.
  const side = (Math.cos(cell.theta) + 1) / 2;
  const rest = 0.22 + 0.38 * side + (cell.front ? 0.14 : 0);
  const light = lightAngle(elapsed);
  if (light !== null) {
    // How far behind the comet this cell is, along its counter-clockwise path.
    const behind = wrap(cell.theta - light);
    const travelled = Math.PI - light;
    if (behind > travelled) return { level: 0, behind: null };
    const comet = Math.max(0, 1 - behind / TAIL) ** 2;
    return { level: Math.max(rest * 0.85, comet), behind };
  }
  let glint = 0;
  if (glintAngle !== null && glintFade > 0) {
    glint = 0.55 * glintFade * Math.max(0, 1 - wrap(cell.theta - glintAngle) / GLINT_TAIL) ** 2;
  }
  return { level: clamp01(rest + 0.45 * pulse + glint), behind: null };
}

/** One frame of the splash: exactly `height` rows, each exactly `width` columns wide. */
export function renderSplash(
  width: number,
  height: number,
  elapsedMs: number,
  mode: Mode = "truecolor",
  appearance: BrandAppearance = "dark",
): string[] {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const elapsed = Math.max(0, Math.min(SPLASH_MS, elapsedMs));
  const palette = brandPalette(appearance);
  const spillTint = mixOklch(palette.haloMid, palette.sheen, 0.52);

  const cells: string[][] = Array.from({ length: h }, () => new Array<string>(w).fill(" "));
  const put = (x: number, y: number, glyph: string, color: Color, bold = false): void => {
    if (y < 0 || y >= h || x < 0 || x >= w) return;
    const text = bold ? `${BOLD}${glyph}${BOLD_OFF}` : glyph;
    cells[y]![x] = `${foregroundAnsi(color, mode)}${text}`;
  };

  const { art, markCells, scale, artLeft, artTop, wordRow, taglineRow, hintRow } = layout(w, h);
  const artWidth = art.length > 0 ? art[0]!.length : 0;
  const artHeight = art.length;
  const stagger = GATHER_MS - FLIGHT_MS;

  const pulseProgress = pulseProgressAt(elapsed);
  const pulse = pulseProgress !== null ? Math.sin(pulseProgress * Math.PI) : 0;
  const glintFade = elapsed >= GLINT_START_MS ? clamp01((elapsed - GLINT_START_MS) / GLINT_FADE_MS) : 0;
  const glintAngle = elapsed >= GLINT_START_MS ? Math.PI - TAU * ((elapsed - GLINT_START_MS) / GLINT_LAP_MS) : null;

  const shape = art.length > 0 ? haloShape(artLeft, artTop, artWidth, artHeight, scale) : null;
  const ring = shape && elapsed >= HALO_START_MS ? haloCells(shape) : [];
  const lit = ring.map((cell) => ({ cell, ...haloLight(cell, elapsed, pulse, glintAngle, glintFade) })).filter((c) => c.level > 0.04);

  // Locate the comet head cell so it renders as a bright orb (`●`) leading the hot tail.
  let headCell: HaloCell | null = null;
  let nearest = Infinity;
  for (const { cell, behind } of lit) {
    if (behind !== null && behind < nearest) {
      nearest = behind;
      headCell = cell;
    }
  }

  const light = lightAngle(elapsed);
  const head = shape && light !== null ? haloPoint(shape, light) : null;
  const glintHead = shape && glintAngle !== null && glintFade > 0 ? haloPoint(shape, glintAngle) : null;

  const drawRing = (front: boolean): void => {
    for (const { cell, level, behind } of lit) {
      if (cell.front !== front) continue;
      if (cell === headCell) {
        put(cell.x, cell.y, "●", palette.haloCore, true);
        continue;
      }
      // Hot comet tail (and peak of closing pulse) elevates upper half-row to a bold stroke.
      const hotStroke = cell.glyph === "─" && level > 0.68 && (behind !== null || pulse > 0.35);
      const glyph = hotStroke ? "━" : cell.glyph;
      put(cell.x, cell.y, glyph, haloRampColor(level, palette), hotStroke);
    }
  };

  // 1. Far half of the tilted halo, behind the N.
  drawRing(false);

  // 2. Sculptural N mark with counter-clockwise orbital spiral convergence, landing
  // specular flash, real-time radial light spill, and pulse-synced diagonal metallic sheen.
  const centerX = artLeft + artWidth / 2 - 0.5;
  const centerY = artTop + (artHeight - 1) / 2;
  const maxRx = Math.max(4, Math.min(centerX - 1, w - 2 - centerX));
  const maxRy = Math.max(2, Math.min(centerY - 1, Math.max(1, hintRow - 2) - centerY));
  const ringTilt = Math.min(0.95 * scale, maxRy * 0.35);
  const safeMaxRy = Math.max(1, Math.sqrt(Math.max(1, maxRy * maxRy - ringTilt * ringTilt)));
  const sheenPos = pulseProgress !== null ? -0.18 + 1.36 * easeOutCubic(pulseProgress) : -1;

  const landed: (() => void)[] = [];
  for (const cell of markCells) {
    const homeX = artLeft + cell.col;
    const homeY = artTop + cell.row;
    // Non-uniform wave ordering from bottom-left to top-right (shrinking gaps at finish).
    const delay = (1 - (1 - cell.order) ** 1.25) * stagger;
    const t = clamp01((elapsed - delay) / FLIGHT_MS);

    if (t < 1) {
      const homeTheta = Math.atan2((homeY - centerY) * 2, homeX - centerX);
      const radiusMod = 0.68 + 0.54 * cell.radiusHash;
      const ringRx = Math.min(artWidth * 0.72 * radiusMod, maxRx);
      const ringRy = Math.min(artHeight * 0.62 * radiusMod, safeMaxRy);
      const swirl = 1.25 + 0.9 * cell.swirlHash;
      const preDrift = elapsed < delay ? ((delay - elapsed) / 1_000) * 0.55 : 0;

      const e = easeOutQuart(t);
      const rem = 1 - e;
      const orbitAngle = homeTheta + (swirl + cell.angleJitter) * rem + preDrift;
      const orbitX = centerX + ringRx * Math.cos(orbitAngle);
      const orbitY = centerY + ringRy * Math.sin(orbitAngle) - ringTilt * Math.cos(orbitAngle);

      const x = Math.round(homeX + (orbitX - homeX) * rem);
      const y = Math.round(homeY + (orbitY - homeY) * rem);

      const appear = clamp01(elapsed / DUST_FADE_MS) * (0.35 + 0.65 * cell.fadeHash);
      let color = mixOklch(palette.dustDim, palette.dustBright, Math.max(appear, e));
      if (t > 0.72) color = mixOklch(color, palette.sheen, ((t - 0.72) / 0.28) * 0.55);
      const glyph = t < 0.42 ? "·" : t < 0.78 ? "•" : "▒";
      put(x, y, glyph, color);
      continue;
    }

    const base = logoCellColor(cell.material, cell.col, cell.row, artWidth, artHeight, palette);
    if (!base) continue;

    // Specular flash on lock-in, cooling smoothly in OKLCH to the bevel-lit base colour.
    const sinceLand = elapsed - (delay + FLIGHT_MS);
    const flashRaw = clamp01(1 - sinceLand / FLASH_MS);
    const flash = flashRaw > 0 ? flashRaw ** 1.45 * 0.88 : 0;

    // Real-time radial emerald-white light spill from the orbiting comet (stronger in front).
    let spill = 0;
    if (head && light !== null) {
      const dist = Math.hypot(homeX - head.x, (homeY - head.y) * 2);
      const radial = clamp01(1 - dist / (SPILL_RADIUS * scale));
      const frontFactor = 0.28 + 0.42 * clamp01((Math.sin(light) + 0.25) / 0.5);
      spill = frontFactor * radial * radial;
    } else if (glintHead && glintAngle !== null) {
      const dist = Math.hypot(homeX - glintHead.x, (homeY - glintHead.y) * 2);
      const radial = clamp01(1 - dist / (SPILL_RADIUS * 0.85 * scale));
      const frontFactor = 0.08 + 0.14 * clamp01((Math.sin(glintAngle) + 0.25) / 0.5);
      spill = glintFade * frontFactor * radial * radial;
    }

    // Diagonal metallic sheen sweep across the N synced directly to the ring closing pulse.
    let sheen = 0;
    if (pulse > 0) {
      const band = Math.max(0, 1 - Math.abs(cell.order - sheenPos) / 0.22);
      const gain = cell.material === "S" ? 0.62 : cell.material === "g" ? 0.55 : 0.48;
      sheen = band * band * pulse * gain;
    }

    let color = base;
    if (spill > 0.005) color = mixOklch(color, spillTint, spill);
    const specular = Math.max(flash, sheen);
    if (specular > 0.005) color = mixOklch(color, palette.sheen, specular);
    landed.push(() => put(homeX, homeY, cell.glyph, color));
  }
  for (const draw of landed) draw();

  // 3. Near half of the halo, sweeping directly across the front of the N.
  drawRing(true);

  // 4. Wordmark "NusaCode": non-uniform ease-out crystallize (`·` -> `─` -> glowing
  // bold glyph) synced to the front-arc pass, kissed by a left-to-right shimmer on pulse.
  if (wordRow < hintRow) {
    const left = Math.floor((w - WORDMARK.length) / 2);
    const shimmerWave = pulseProgress !== null ? -0.25 + 1.5 * easeOutCubic(pulseProgress) : -1;
    for (let i = 0; i < WORDMARK.length; i++) {
      const start = wordLetterStart(i);
      if (elapsed < start) continue;
      const since = elapsed - start;
      if (since < 65) {
        const p = since / 65;
        put(left + i, wordRow, "·", mixOklch(palette.dustDim, palette.dustBright, easeOutCubic(p)));
        continue;
      }
      if (since < WORD_CRYSTALLIZE_MS) {
        const p = (since - 65) / (WORD_CRYSTALLIZE_MS - 65);
        put(left + i, wordRow, "─", mixOklch(palette.dustBright, palette.wordGlow, easeOutCubic(p)));
        continue;
      }
      const settledColor = i < WORD_NUSA.length ? palette.wordSilver : palette.wordEmerald;
      const cool = easeOutCubic(clamp01((since - WORD_CRYSTALLIZE_MS) / WORD_COOL_MS));
      let color = mixOklch(palette.wordGlow, settledColor, cool);
      if (pulse > 0) {
        const pos = i / Math.max(1, WORDMARK.length - 1);
        const band = Math.max(0, 1 - Math.abs(pos - shimmerWave) / 0.34);
        const shimmer = band * band * pulse * 0.55;
        if (shimmer > 0.005) color = mixOklch(color, palette.wordGlow, shimmer);
      }
      put(left + i, wordRow, WORDMARK[i]!, color, true);
    }
  }

  // 5. Center hairline rule (`─── · ───` / `───── · ─────`) expanding symmetrically
  // outward on the row between wordmark and tagline as the ring closes.
  const ruleRow = wordRow + 1;
  if (art.length > 0 && ruleRow < hintRow && taglineRow < hintRow && elapsed > RULE_START_MS) {
    const p = clamp01((elapsed - RULE_START_MS) / RULE_DURATION_MS);
    const expand = easeOutQuart(p);
    const arm = scale === 2 ? 5 : 3;
    const centerCol = Math.floor((w - 1) / 2);
    let dotColor = mixOklch(palette.dustDim, palette.haloMid, clamp01(p * 2.2));
    if (pulse > 0) dotColor = mixOklch(dotColor, palette.sheen, pulse * 0.45);
    put(centerCol, ruleRow, "·", dotColor);
    for (let k = 0; k < arm; k++) {
      const segProgress = clamp01(expand * arm - k);
      if (segProgress <= 0) continue;
      const taper = 1 - k / Math.max(1, arm);
      const settled = mixOklch(palette.haloDim, palette.haloMid, 0.15 + 0.42 * taper);
      let segColor = mixOklch(palette.dustDim, settled, easeOutCubic(segProgress));
      if (pulse > 0) segColor = mixOklch(segColor, palette.sheen, pulse * 0.35 * taper);
      put(centerCol - 2 - k, ruleRow, "─", segColor);
      put(centerCol + 2 + k, ruleRow, "─", segColor);
    }
  }

  // 6. Tagline fades smoothly up in OKLCH luminance as the ring closes.
  const tagline = t("tagline");
  if (taglineRow < hintRow && elapsed >= TAGLINE_START_MS && tagline.length + 2 <= w) {
    const fade = easeOutCubic(clamp01((elapsed - TAGLINE_START_MS) / TAGLINE_FADE_MS));
    const color = mixOklch(palette.taglineStart, palette.taglineEnd, fade);
    const left = Math.floor((w - tagline.length) / 2);
    for (let i = 0; i < tagline.length; i++) if (tagline[i] !== " ") put(left + i, taglineRow, tagline[i]!, color);
  }

  // 7. Skip hint fades in smoothly in OKLCH once the closing pulse finishes.
  if (elapsed >= HINT_START_MS && h > 1) {
    const full = t("hint");
    const hint = full.length <= w ? full : "enter";
    const fade = easeOutCubic(clamp01((elapsed - HINT_START_MS) / HINT_FADE_MS));
    const color = mixOklch(palette.hintStart, palette.hintEnd, fade);
    const left = Math.max(0, Math.floor((w - hint.length) / 2));
    for (let i = 0; i < hint.length; i++) if (hint[i] !== " ") put(left + i, hintRow, hint[i]!, color);
  }

  return cells.map((row) => {
    // Collapse repeated colour escapes: plain spaces carry none, so a row costs
    // one escape per change of colour rather than one per cell.
    let line = "";
    let last = "";
    for (const cell of row) {
      const match = /^(\x1b\[[0-9;]*m)(.*)$/s.exec(cell);
      if (!match) {
        line += cell;
        continue;
      }
      if (match[1] !== last) line += match[1];
      last = match[1];
      line += match[2];
    }
    return `${line}${RESET}`;
  });
}
