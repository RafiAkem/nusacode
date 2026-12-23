/**
 * NusaCode startup screen.
 *
 * Replaces pi's header with a welcome box: the NusaGate N in ASCII with a halo
 * of light orbiting it, key tips, the wallet summary published by meter.ts, and
 * the recent sessions for this directory.
 *
 * The box is the top of the transcript, and pi-tui clears the whole screen when
 * a line above the viewport changes. So it stops updating at the first agent
 * turn (running cost lives in the footer and `/usage`), and the halo only moves
 * while the logo is on screen.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import type { Color, Component, TUI } from "@earendil-works/pi-tui";
import { foregroundAnsi, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { ContextUsage, ExtensionAPI, ExtensionContext, SessionInfo, Theme } from "@earendil-works/pi-coding-agent";
import { keyText, SessionManager } from "@earendil-works/pi-coding-agent";
import { SUMMARY_CHANNEL, type SummaryRow } from "./meter.ts";
import { messages } from "../lib/i18n.ts";
import { agentDir } from "../lib/home.ts";
import {
  LOGO,
  LOGO_GLYPHS,
  brandPalette,
  clamp01,
  contextGauge,
  haloRampColor,
  logoCellColor,
  mixOklch,
  themeAppearance,
  workingIndicatorFrames,
  type BrandAppearance,
  type BrandPalette,
} from "../lib/palette.ts";
import { availableUpdate, UPDATE_COMMAND } from "../lib/update-check.ts";

export { LOGO } from "../lib/palette.ts";

const t = messages(
  {
    greeting: "Welcome!",
    tips: "Tips",
    usage: "Usage",
    loading: "loading...",
    recentSessions: "Recent sessions",
    noRecentSessions: "No recent sessions",
    tipLabel: "Tip: ",
    updateLabel: "Update: ",
    updateText: "v{version} is out. Type {command}",
    tipUsage: "/usage shows session cost, tokens and balance.",
    tipTopup: "/topup shows your balance and a NusaGate top-up link.",
    tipResume: "/resume continues an earlier session.",
    tipTask: "Ask the agent to use the task tool to hand work to a subagent.",
    tipBang: "Start with !! to run bash without sending the output to the model.",
    justNow: "just now",
    minutesAgo: "{n}m ago",
    hoursAgo: "{n}h ago",
    daysAgo: "{n}d ago",
    untitled: "Untitled",
    noModel: "No model",
    reasoningLabel: "▸ reasoning ({key} to expand)",
    keyCommands: "for commands · ! for bash",
    keyModel: "to switch model",
    keyExpand: "show thinking · tool output",
    keyInterrupt: "to interrupt · exit",
    toolRead: "Reading",
    toolWrite: "Writing",
    toolEdit: "Editing",
    toolRun: "Running",
    toolSearch: "Searching for",
    toolFind: "Finding",
    toolList: "Listing",
    toolTask: "Delegating",
    toolFetch: "Fetching",
    toolOther: "Using {name}",
  },
  {
    greeting: "Selamat datang!",
    tips: "Tips",
    usage: "Pemakaian",
    loading: "memuat...",
    recentSessions: "Sesi terakhir",
    noRecentSessions: "Belum ada sesi",
    tipLabel: "Tips: ",
    updateLabel: "Update: ",
    updateText: "v{version} sudah rilis. Ketik {command}",
    tipUsage: "/usage menampilkan biaya sesi, token, dan saldo.",
    tipTopup: "/topup menampilkan saldo kamu dan link top up NusaGate.",
    tipResume: "/resume melanjutkan sesi sebelumnya.",
    tipTask: "Minta agent memakai tool task untuk menyerahkan pekerjaan ke subagent.",
    tipBang: "Awali dengan !! untuk menjalankan bash tanpa mengirim output ke model.",
    justNow: "baru saja",
    minutesAgo: "{n} mnt lalu",
    hoursAgo: "{n} jam lalu",
    daysAgo: "{n} hari lalu",
    untitled: "Tanpa judul",
    noModel: "Belum ada model",
    reasoningLabel: "▸ penalaran ({key} untuk membuka)",
    keyCommands: "untuk command · ! untuk bash",
    keyModel: "untuk ganti model",
    keyExpand: "lihat penalaran · output tool",
    keyInterrupt: "untuk hentikan · keluar",
    toolRead: "Membaca",
    toolWrite: "Menulis",
    toolEdit: "Mengedit",
    toolRun: "Menjalankan",
    toolSearch: "Mencari",
    toolFind: "Mencari file",
    toolList: "Melihat isi",
    toolTask: "Mendelegasikan",
    toolFetch: "Mengambil",
    toolOther: "Memakai {name}",
  },
);

type ColorMode = ReturnType<Theme["getColorMode"]>;

const TAU = 2 * Math.PI;
const RESET = "\x1b[0m";
const RESET_FG = "\x1b[39m";
const BOLD = "\x1b[1m";
const BOLD_OFF = "\x1b[22m";

const LOGO_WIDTH = LOGO[0]!.length;
const LOGO_HEIGHT = LOGO.length;

/** Halo ellipse, in cells. It rises to the right like the ring in the logo. */
const HALO = { centerX: 11.5, centerY: 5.75, radiusX: 11.5, radiusY: 1.25, tilt: 1.5 };
const HALO_SAMPLES = 720;
/** Fraction of the ring the comet's tail covers. */
const COMET_TAIL = 0.35;
const HALO_PERIOD_MS = 2_800;
const HALO_TICK_MS = 60;
/** Radial reach of the comet's emerald-white light spill onto nearby N cells, in columns. */
const SPILL_RADIUS = 5.5;
const CONTEXT_GAUGE_WIDTH = 6;

type HaloCell = { x: number; y: number; angle: number; glyph: string; front: boolean; turn: boolean };

/**
 * Cells on the tilted orbital halo, traced at half-row resolution (`─` upper half,
 * `_` lower half, `(` / `)` at the turns). Where both arcs share a cell, turns and
 * the near arc win so the front sweep passes cleanly in front of the N.
 */
const HALO_CELLS: HaloCell[] = (() => {
  const cells = new Map<string, HaloCell>();
  for (let i = 0; i < HALO_SAMPLES; i++) {
    const angle = (i / HALO_SAMPLES) * TAU;
    const x = Math.round(HALO.centerX + HALO.radiusX * Math.cos(angle));
    const y = HALO.centerY + HALO.radiusY * Math.sin(angle) - HALO.tilt * Math.cos(angle);
    const half = Math.round(y * 2);
    const row = Math.floor(half / 2);
    if (x < 0 || x >= LOGO_WIDTH || row < 0 || row >= LOGO_HEIGHT) continue;
    const cos = Math.cos(angle);
    const turn = Math.abs(cos) > 0.985;
    const glyph = turn ? (cos > 0 ? ")" : "(") : half % 2 === 0 ? "─" : "_";
    const front = Math.sin(angle) > 0 || turn;
    const key = `${x},${row}`;
    const seen = cells.get(key);
    if (seen) {
      if (seen.turn && (!turn || Math.abs(cos) <= Math.abs(Math.cos(seen.angle)))) continue;
      if (!turn && (seen.front || !front)) continue;
    }
    cells.set(key, { x, y: row, angle, glyph, front, turn });
  }
  return [...cells.values()];
})();

const MAX_BOX_WIDTH = 100;
const LEFT_COLUMN = 26;
const MIN_RIGHT_COLUMN = 20;
/** Fixed row counts, so async data arriving never changes the box height. */
const USAGE_SLOTS = 4;
const SESSION_SLOTS = 4;
/** Document row of the logo's first line: pi's spacer, top border, greeting and blanks. */
const LOGO_TOP_ROW = 5;
const MAX_ACTIVITY_WIDTH = 60;

/** A function, not a constant, so the tips follow the language in use. */
function tips(): string[] {
  return [t("tipUsage"), t("tipTopup"), t("tipResume"), t("tipTask"), t("tipBang")];
}

/** The NusaCode install this pack ships inside: pack/extensions → the package root. */
const INSTALL_DIR = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The version that was installed. That is the root package.json: the release
 * workflow bumps only that one, so pack/package.json always says the first version.
 * The pack's own file is the fallback for when it is loaded on its own.
 */
function readVersion(): string {
  for (const file of ["../../package.json", "../package.json"]) {
    try {
      const manifest = JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
      if (file === "../package.json" || manifest.name === "nusacode") return String(manifest.version);
    } catch {
      // Try the next one.
    }
  }
  return "0.0.0";
}

function haloCell(
  cell: HaloCell,
  headAngle: number | null,
  isHead: boolean,
  palette: BrandPalette,
): { glyph: string; color: Color; bold: boolean } {
  if (isHead) return { glyph: "●", color: palette.haloCore, bold: true };
  const side = (Math.cos(cell.angle) + 1) / 2;
  if (headAngle === null) {
    const rest = 0.24 + 0.36 * side + (cell.front ? 0.14 : 0);
    return { glyph: cell.glyph, color: haloRampColor(rest, palette), bold: false };
  }
  const behindHead = ((((cell.angle - headAngle) / TAU) % 1) + 1) % 1;
  const tail = Math.max(0, 1 - behindHead / COMET_TAIL) ** 2;
  const baseRest = 0.16 + 0.24 * side + (cell.front ? 0.1 : 0);
  const intensity = clamp01(Math.max(baseRest, 0.2 + 0.8 * tail));
  const hotStroke = cell.glyph === "─" && intensity > 0.68;
  return {
    glyph: hotStroke ? "━" : cell.glyph,
    color: haloRampColor(intensity, palette),
    bold: hotStroke,
  };
}

/** The sculptural N and orbital halo with the comet at `phase` in [0, 1), or the resting ring when null. */
export function logoFrame(
  mode: ColorMode,
  phase: number | null = null,
  appearance: BrandAppearance = "dark",
): string[] {
  const palette = brandPalette(appearance);
  const spillTint = mixOklch(palette.haloMid, palette.sheen, 0.52);
  const headAngle = phase === null ? null : Math.PI - (((phase % 1) + 1) % 1) * TAU;
  const headX = headAngle === null ? 0 : HALO.centerX + HALO.radiusX * Math.cos(headAngle);
  const headY =
    headAngle === null ? 0 : HALO.centerY + HALO.radiusY * Math.sin(headAngle) - HALO.tilt * Math.cos(headAngle);
  const frontFactor = headAngle === null ? 0 : 0.16 + 0.28 * clamp01((Math.sin(headAngle) + 0.25) / 0.5);

  const grid = LOGO.map((line, y) =>
    [...line].map((material, x) => {
      const glyph = LOGO_GLYPHS[material];
      const base = glyph ? logoCellColor(material, x, y, LOGO_WIDTH, LOGO_HEIGHT, palette) : null;
      if (!glyph || !base) return { glyph: " ", color: null as Color | null, bold: false };
      let color = base;
      if (headAngle !== null) {
        const dist = Math.hypot(x - headX, (y - headY) * 2);
        const radial = clamp01(1 - dist / SPILL_RADIUS);
        const spill = frontFactor * radial * radial;
        if (spill > 0.005) color = mixOklch(color, spillTint, spill);
      }
      return { glyph, color: color as Color | null, bold: false };
    }),
  );

  let headCell: HaloCell | null = null;
  if (headAngle !== null) {
    let nearest = 0.08;
    for (const cell of HALO_CELLS) {
      const behind = ((((cell.angle - headAngle) / TAU) % 1) + 1) % 1;
      if (behind < nearest) {
        nearest = behind;
        headCell = cell;
      }
    }
  }

  for (const cell of HALO_CELLS) {
    if (cell.front || grid[cell.y]![cell.x]!.glyph === " ") {
      grid[cell.y]![cell.x] = haloCell(cell, headAngle, cell === headCell, palette);
    }
  }

  return grid.map((row) => {
    let previous = "";
    const cells = row.map(({ glyph, color, bold }) => {
      if (!color) return glyph;
      const ansi = foregroundAnsi(color, mode);
      const prefix = ansi === previous ? "" : ansi;
      previous = ansi;
      return prefix + (bold ? `${BOLD}${glyph}${BOLD_OFF}` : glyph);
    });
    return cells.join("") + RESET;
  });
}

export function timeAgo(then: Date, now: Date): string {
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60_000);
  if (minutes < 1) return t("justNow");
  if (minutes < 60) return t("minutesAgo", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("hoursAgo", { n: hours });
  return t("daysAgo", { n: Math.floor(hours / 24) });
}

/** One line for a session: its name, else its first prompt. */
export function sessionLabel(session: Pick<SessionInfo, "name" | "firstMessage" | "messageCount">): string {
  if (session.name) return session.name;
  return session.messageCount > 0 ? session.firstMessage.replace(/\s+/g, " ").trim() : t("untitled");
}

export type WelcomeView = {
  version: string;
  /** A newer version on npm, once the background check finds one. */
  update?: string | null;
  model: string;
  provider: string;
  /** Key, then what it does. */
  tips: [string, string][];
  usage: SummaryRow[];
  sessions: { label: string; ago: string }[];
  tip: string;
};

function center(text: string, width: number): string {
  const left = Math.max(0, Math.floor((width - visibleWidth(text)) / 2));
  return " ".repeat(left) + text;
}

function rightColumn(view: WelcomeView, width: number, theme: Theme): string[] {
  const heading = (text: string) => ` ${theme.bold(theme.fg("accent", text))}`;
  const separator = ` ${theme.fg("borderMuted", "─".repeat(Math.max(0, width - 2)))}`;
  const slots = (lines: string[], count: number) => [...lines, ...Array<string>(count).fill("")].slice(0, count);

  const labelWidth = Math.max(0, ...view.usage.map((row) => visibleWidth(row.label))) + 2;
  const padLabel = (label: string) => label + " ".repeat(Math.max(0, labelWidth - visibleWidth(label)));
  const usage = view.usage.map(
    (row) => ` ${theme.fg("dim", padLabel(row.label))}${theme.fg(row.warn ? "warning" : "text", row.value)}`,
  );

  const sessions = view.sessions.map((session) => {
    const suffix = ` (${session.ago})`;
    const budget = Math.max(1, width - 4 - visibleWidth(suffix));
    return `${theme.fg("accent", " • ")}${theme.fg("text", truncateToWidth(session.label, budget, "…"))}${theme.fg("dim", suffix)}`;
  });

  return [
    heading(t("tips")),
    ...view.tips.map(([key, text]) => ` ${theme.fg("text", key)}${theme.fg("muted", ` ${text}`)}`),
    separator,
    heading(t("usage")),
    ...slots(usage.length > 0 ? usage : [` ${theme.fg("dim", t("loading"))}`], USAGE_SLOTS),
    separator,
    heading(t("recentSessions")),
    ...slots(sessions.length > 0 ? sessions : [` ${theme.fg("dim", t("noRecentSessions"))}`], SESSION_SLOTS),
  ];
}

/** The whole box plus the tip line beneath it. Below two-column width, only the left column shows. */
export function welcomeLines(view: WelcomeView, termWidth: number, theme: Theme, logo: string[]): string[] {
  const boxWidth = Math.min(MAX_BOX_WIDTH, termWidth - 2);
  if (boxWidth < 4) return [];
  const twoColumns = boxWidth - 3 - LEFT_COLUMN >= MIN_RIGHT_COLUMN;
  const leftWidth = twoColumns ? LEFT_COLUMN : boxWidth - 2;
  const rightWidth = twoColumns ? boxWidth - 3 - LEFT_COLUMN : 0;
  const border = (text: string) => theme.fg("border", text);
  const divider = (text: string) => theme.fg("borderMuted", text);
  const fit = (text: string, width: number) => truncateToWidth(text, width, "…", true);
  const mode = theme.getColorMode();
  const palette = brandPalette(themeAppearance(theme));

  const left = [
    "",
    center(theme.bold(theme.fg("text", fit(t("greeting"), leftWidth).trimEnd())), leftWidth),
    "",
    ...logo.map((line) => center(line, leftWidth)),
    "",
    center(theme.fg("text", fit(view.model, leftWidth - 2).trimEnd()), leftWidth),
    center(theme.fg("dim", fit(view.provider, leftWidth - 2).trimEnd()), leftWidth),
  ];
  const right = twoColumns ? rightColumn(view, rightWidth, theme) : [];

  const wordmark = theme.bold(
    `${foregroundAnsi(palette.wordSilver, mode)}Nusa${foregroundAnsi(palette.wordEmerald, mode)}Code${RESET_FG}`,
  );
  const version = view.update
    ? `${theme.fg("muted", ` v${view.version} → `)}${theme.bold(theme.fg("warning", `v${view.update}`))} `
    : theme.fg("muted", ` v${view.version} `);
  const title = `${border("───")} ${theme.fg("accent", "◆ ")}${wordmark}${version}`;
  const fittedTitle = truncateToWidth(title, boxWidth - 2, "…");
  const titleFill = Math.max(0, boxWidth - 2 - visibleWidth(fittedTitle));
  const lines = [`${border("╭")}${fittedTitle}${border(`${"─".repeat(titleFill)}╮`)}`];

  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const leftCell = fit(left[i] ?? "", leftWidth);
    const body = twoColumns ? leftCell + divider("│") + fit(right[i] ?? "", rightWidth) : leftCell;
    lines.push(border("│") + body + border("│"));
  }
  lines.push(
    twoColumns
      ? border(`╰${"─".repeat(leftWidth)}`) + divider("┴") + border(`${"─".repeat(rightWidth)}╯`)
      : border(`╰${"─".repeat(leftWidth)}╯`),
  );

  // The update notice takes the tip's line, so the header never changes height
  // when the check answers after the screen is drawn.
  if (view.update) {
    const label = theme.bold(theme.fg("warning", t("updateLabel")));
    const text = theme.fg("muted", t("updateText", { version: view.update, command: UPDATE_COMMAND }));
    lines.push(truncateToWidth(` ${label}${text}`, boxWidth, "…"));
  } else if (view.tip) {
    const label = theme.fg("customMessageLabel", t("tipLabel"));
    lines.push(truncateToWidth(` ${label}${theme.italic(theme.fg("muted", view.tip))}`, boxWidth, "…"));
  }
  return lines;
}

class WelcomeHeader implements Component {
  private animationStart: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private frozen = false;
  private cache: { width: number; lines: string[] } | null = null;
  private readonly tui: TUI;
  private readonly theme: Theme;
  private view: WelcomeView;

  constructor(tui: TUI, theme: Theme, view: WelcomeView) {
    this.tui = tui;
    this.theme = theme;
    this.view = view;
  }

  invalidate(): void {
    this.cache = null;
  }

  /** Applies async data until the first agent turn; later changes are dropped. */
  update(patch: Partial<WelcomeView>): void {
    if (this.frozen) return;
    this.view = { ...this.view, ...patch };
    this.cache = null;
    this.tui.requestRender();
  }

  freeze(): void {
    this.frozen = true;
    this.stopHalo();
  }

  /** Orbits the halo until the first agent turn, or until the logo scrolls off. */
  playHalo(): void {
    if (this.logoScrolledOff()) return;
    this.animationStart = performance.now();
    this.timer = setInterval(() => {
      if (this.logoScrolledOff()) this.stopHalo();
      else this.tui.requestRender();
    }, HALO_TICK_MS);
    this.timer.unref();
  }

  /**
   * A logo above the viewport would turn every frame into a full-screen clear.
   * Checked per frame because notices can push the box up after the halo starts.
   */
  private logoScrolledOff(): boolean {
    const { columns, rows } = this.tui.terminal;
    return this.tui.render(columns).length - rows > LOGO_TOP_ROW;
  }

  private stopHalo(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    this.animationStart = null;
    this.cache = null;
    this.tui.requestRender();
  }

  private lines(width: number): string[] {
    const phase =
      this.animationStart === null ? null : ((performance.now() - this.animationStart) / HALO_PERIOD_MS) % 1;
    return welcomeLines(
      this.view,
      width,
      this.theme,
      logoFrame(this.theme.getColorMode(), phase, themeAppearance(this.theme)),
    );
  }

  render(width: number): string[] {
    if (this.animationStart !== null) return this.lines(width);
    if (this.cache?.width !== width) this.cache = { width, lines: this.lines(width) };
    return this.cache.lines;
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export type StatusBarView = {
  model: string;
  /** Thinking level, for models that reason. */
  thinking?: string;
  folder: string;
  sessionName?: string;
  branch: string | null;
  context: ContextUsage | undefined;
  autoCompact: boolean;
  /** Extension statuses such as the rupiah meter. */
  statuses: string[];
};

function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function contextText(context: ContextUsage, theme: Theme): string {
  const percent = context.percent ?? 0;
  const text = `${context.percent === null ? "?" : `${percent.toFixed(1)}%`}/${compactTokens(context.contextWindow)}`;
  if (percent > 90) return theme.fg("error", text);
  return percent > 70 ? theme.fg("warning", text) : theme.fg("muted", text);
}

function styleStatus(text: string, theme: Theme): string {
  return text
    .split(" · ")
    .map((segment) => theme.fg("muted", segment))
    .join(theme.fg("dim", " · "));
}

/** One line: session on the left, statuses on the right. Drops the gauge before wrapping to two lines. */
export function statusBarLines(view: StatusBarView, width: number, theme: Theme): string[] {
  const sep = theme.fg("border", " · ");
  const buildLeft = (withGauge: boolean): string => {
    const model = view.thinking
      ? `${theme.bold(theme.fg("text", view.model))}${theme.fg("dim", " • ")}${theme.fg("accent", view.thinking)}`
      : theme.bold(theme.fg("text", view.model));
    const parts = [theme.fg("accent", "◆ ") + model, theme.fg("muted", view.folder)];
    if (view.sessionName) parts.push(theme.fg("muted", view.sessionName));
    if (view.branch) parts.push(theme.fg("success", view.branch));
    if (view.context) {
      const auto = view.autoCompact ? theme.fg("dim", " ⟲") : "";
      const usage = withGauge
        ? `${contextGauge(view.context.percent, CONTEXT_GAUGE_WIDTH, theme)} ${contextText(view.context, theme)}${auto}`
        : `${contextText(view.context, theme)}${auto}`;
      parts.push(usage);
    }
    return parts.join(sep);
  };

  const compactLeft = buildLeft(false);
  const fullLeft = view.context ? buildLeft(true) : compactLeft;
  const statuses = view.statuses.filter((text) => text.length > 0);
  const right = statuses.map((text) => styleStatus(text, theme)).join(" ");

  if (!right) {
    const chosen = view.context && visibleWidth(fullLeft) <= width ? fullLeft : compactLeft;
    return [truncateToWidth(chosen, width, "…")];
  }
  const fullGap = width - visibleWidth(fullLeft) - visibleWidth(right);
  if (fullGap >= 2) return [fullLeft + " ".repeat(fullGap) + right];
  if (view.context) {
    const compactGap = width - visibleWidth(compactLeft) - visibleWidth(right);
    if (compactGap >= 2) return [compactLeft + " ".repeat(compactGap) + right];
  }
  const wrappedLeft = view.context && visibleWidth(fullLeft) <= width ? fullLeft : compactLeft;
  return [truncateToWidth(wrappedLeft, width, "…"), truncateToWidth(right, width, "…")];
}

/** pi uses a placeholder model named "unknown" when no provider has a key. */
export function modelLabel(model: { id: string; name?: string } | undefined): string {
  return !model || model.id === "unknown" ? t("noModel") : (model.name ?? model.id);
}

function mountStatusBar(pi: ExtensionAPI, ctx: ExtensionContext): void {
  // getContextUsage scans the session and the footer renders every frame.
  // Every append moves the leaf, so it only changes with the leaf or the model.
  let cached: { key: string; usage: ContextUsage | undefined } | null = null;
  const contextUsage = () => {
    const key = `${ctx.sessionManager.getLeafId()}|${ctx.model?.provider}/${ctx.model?.id}`;
    if (cached?.key !== key) cached = { key, usage: ctx.getContextUsage() };
    return cached.usage;
  };
  ctx.ui.setFooter((_tui, theme, footerData) => ({
    render: (width) =>
      statusBarLines(
        {
          model: modelLabel(ctx.model),
          thinking: ctx.model?.reasoning ? pi.getThinkingLevel() : undefined,
          folder: basename(ctx.cwd),
          sessionName: ctx.sessionManager.getSessionName(),
          branch: footerData.getGitBranch(),
          context: contextUsage(),
          autoCompact: pi.getSettings().compaction?.enabled !== false,
          statuses: [...footerData.getExtensionStatuses().entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, text]) => text.replace(/\s+/g, " ").trim()),
        },
        width,
        theme,
      ),
    invalidate() {},
  }));
}

/** What the spinner says while a tool runs, e.g. "Reading README.md". */
export function describeTool(name: string, args: unknown): string {
  const input = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === "string" ? (input[key] as string).replace(/\s+/g, " ").trim() : "");
  const full = text("path") || text("command") || text("pattern") || text("url") || text("prompt");
  const target = full.length > MAX_ACTIVITY_WIDTH ? `${full.slice(0, MAX_ACTIVITY_WIDTH)}…` : full;
  const verbs: Record<string, string> = {
    read: t("toolRead"),
    write: t("toolWrite"),
    edit: t("toolEdit"),
    bash: t("toolRun"),
    powershell: t("toolRun"),
    grep: t("toolSearch"),
    find: t("toolFind"),
    ls: t("toolList"),
    task: t("toolTask"),
    web_fetch: t("toolFetch"),
  };
  // A verb followed by its object reads the same way round in both languages.
  const verb = verbs[name.toLowerCase()] ?? t("toolOther", { name });
  return target ? `${verb} ${target}` : verb;
}

function keyTips(): [string, string][] {
  return [
    ["/", t("keyCommands")],
    [keyText("app.model.select"), t("keyModel")],
    [`${keyText("app.thinking.toggle")} · ${keyText("app.tools.expand")}`, t("keyExpand")],
    [`${keyText("app.interrupt")} · ${keyText("app.exit")}`, t("keyInterrupt")],
  ];
}

async function recentSessions(ctx: ExtensionContext): Promise<WelcomeView["sessions"]> {
  const current = ctx.sessionManager.getSessionFile();
  const sessions = await SessionManager.list(ctx.cwd, ctx.sessionManager.getSessionDir());
  const now = new Date();
  return sessions
    .filter((session) => session.path !== current)
    .slice(0, SESSION_SLOTS)
    .map((session) => ({ label: sessionLabel(session), ago: timeAgo(session.modified, now) }));
}

export default function brand(pi: ExtensionAPI) {
  let header: WelcomeHeader | null = null;
  // meter.ts may publish before this extension's session_start handler runs.
  let usage: SummaryRow[] = [];

  pi.events.on(SUMMARY_CHANNEL, (data) => {
    usage = (data as { rows: SummaryRow[] }).rows;
    header?.update({ usage });
  });

  pi.on("session_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    mountStatusBar(pi, ctx);
    const uiTheme = ctx.ui.theme;
    ctx.ui.setWorkingIndicator?.({
      frames: workingIndicatorFrames(uiTheme?.getColorMode?.() ?? "truecolor", themeAppearance(uiTheme)),
      intervalMs: 80,
    });
    ctx.ui.setHiddenThinkingLabel(t("reasoningLabel", { key: keyText("app.thinking.toggle") }));
    const view: WelcomeView = {
      version: readVersion(),
      model: modelLabel(ctx.model),
      provider: ctx.model?.provider ?? "",
      tips: keyTips(),
      usage,
      sessions: [],
      tip: (() => {
        const all = tips();
        return all[Math.floor(Math.random() * all.length)];
      })(),
    };
    const fresh = !ctx.sessionManager.getEntries().some((entry) => entry.type === "message");
    let mounted: WelcomeHeader | null = null;
    ctx.ui.setHeader((tui, theme) => {
      mounted = new WelcomeHeader(tui, theme, view);
      if (event.reason === "startup" && fresh) mounted.playHalo();
      header = mounted;
      return mounted;
    });
    // Not awaited: session_start handlers block startup.
    void recentSessions(ctx).then(
      (sessions) => mounted?.update({ sessions }),
      () => {}, // The panel's "no sessions" line is an acceptable fallback.
    );
    if (event.reason === "startup") {
      void availableUpdate({ current: view.version, dir: agentDir(), installDir: INSTALL_DIR }).then(
        (update) => {
          view.update = update;
          if (update) mounted?.update({ update });
        },
        () => {},
      );
    }
  });

  pi.on("model_select", (event) => {
    header?.update({ model: event.model.name, provider: event.model.provider });
  });

  pi.on("agent_start", () => {
    header?.freeze();
  });

  let runningTools = 0;
  pi.on("tool_execution_start", (event, ctx) => {
    runningTools += 1;
    if (ctx.mode === "tui") ctx.ui.setWorkingMessage(describeTool(event.toolName, event.args));
  });
  pi.on("tool_execution_end", (_event, ctx) => {
    runningTools = Math.max(0, runningTools - 1);
    if (ctx.mode === "tui" && runningTools === 0) ctx.ui.setWorkingMessage();
  });
  pi.on("agent_end", (_event, ctx) => {
    runningTools = 0;
    if (ctx.mode === "tui") ctx.ui.setWorkingMessage();
  });
}
