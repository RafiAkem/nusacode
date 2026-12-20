/**
 * The `/setup` wizard: one full-screen overlay that plays the splash, dissolves
 * into a run of step screens, and closes when the last one is done.
 *
 * Every step screen shares the same frame: the wordmark and a step counter on top,
 * a step indicator under it, the step's title and subtitle, its body, and the keys
 * at the bottom. Steps only draw their body and handle keys; the wizard owns the
 * frame, the order, the transitions and the timer. Steps are created when they are
 * reached, so a later step can read what an earlier one decided.
 *
 * Rendering is plain code over (size, state, elapsed), so it is testable without a
 * terminal: see pack/test/setup-wizard.test.ts.
 */
import type { Component } from "@earendil-works/pi-tui";
import { foregroundAnsi, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { messages } from "./i18n.ts";
import { brandPalette, clamp01, styleHints, themeAppearance } from "./palette.ts";
import { renderSplash, SPLASH_MS } from "./splash.ts";

const m = messages(
  { setup: "setup", step: "step {n} of {total}", exit: "ctrl+c exit setup" },
  { setup: "setup", step: "langkah {n} dari {total}", exit: "ctrl+c keluar" },
);

export const WIZARD_TICK_MS = 40;
/** Splash into the first step, and one step into the next. */
export const SPLASH_DISSOLVE_MS = 340;
export const STEP_DISSOLVE_MS = 180;

/** The step column never gets wider than this, so long lines stay readable. */
const MAX_CONTENT_WIDTH = 84;
const MIN_MARGIN = 2;
/** Rows anchored above and below the step content during step-to-step transitions. */
const CHROME_TOP_ROWS = 5;
const CHROME_BOTTOM_ROWS = 2;

const RESET = "\x1b[0m";

export type WizardTheme = Pick<Theme, "fg" | "bold" | "getColorMode"> & Partial<Pick<Theme, "bg" | "getBgAnsi" | "appearance">>;
export type StepResult = "done" | "skipped";
export type WizardOutcome = "completed" | "cancelled";

/** What a step can ask of the wizard. */
export interface StepHost {
  readonly theme: WizardTheme;
  requestRender(): void;
  /** Move on to the next step. */
  finish(result: StepResult): void;
  now(): number;
}

/** A mounted step: it draws the body of the frame and handles keys while it is current. */
export interface SetupStep {
  readonly title: string;
  readonly subtitle?: string;
  /** Body rows, at most `maxLines` of them, each at most `width` columns. */
  render(width: number, maxLines: number): string[];
  handleInput(data: string): void;
  /** The key help shown at the bottom of the frame. */
  hints(): string;
  /** Called every tick while the step is current, for spinners and timed hand-offs. */
  tick?(): void;
  /** True while the body changes on its own, so the wizard keeps repainting. */
  animating?(): boolean;
  dispose?(): void;
}

/** A step as the wizard knows it before it is reached. */
export interface StepDefinition {
  readonly id: string;
  /** Short name in the step indicator. */
  readonly label: string;
  /** Asked when the step is reached; true passes over it and marks it skipped. */
  skip?(): boolean;
  create(host: StepHost): SetupStep;
}

export type StepState = "todo" | "current" | "done" | "skipped";

export interface WizardOptions {
  /** Play the splash first. On by default. */
  readonly splash?: boolean;
  readonly splashMs?: number;
  readonly tickMs?: number;
  /** Clock override for deterministic timing tests. */
  readonly now?: () => number;
}

/** The bits of the TUI the wizard needs, so tests can hand it a stand-in. */
export interface WizardTui {
  readonly terminal: { readonly rows: number; readonly columns?: number };
  requestRender(): void;
}

function pad(line: string, width: number): string {
  const fitted = truncateToWidth(line, width, "");
  return fitted + " ".repeat(Math.max(0, width - visibleWidth(fitted)));
}

/** The column steps draw into: centred, at most MAX_CONTENT_WIDTH wide. */
export function contentColumn(width: number): { left: number; width: number } {
  const inner = Math.max(1, Math.min(MAX_CONTENT_WIDTH, width - MIN_MARGIN * 2));
  return { left: Math.max(0, Math.floor((width - inner) / 2)), width: inner };
}

/**
 * Connected progress stepper: `✓ API key ━━ ● Model ── – Import ── ○ Ready`.
 * Completed steps fill their outgoing track in emerald; when the rail does not
 * fit, it shrinks to the current step's name.
 */
export function stepIndicator(labels: readonly string[], states: readonly StepState[], theme: WizardTheme, width: number): string {
  const mark = (state: StepState): string => ({ done: "✓", current: "●", skipped: "–", todo: "○" })[state];
  const segments: string[] = [];
  for (let i = 0; i < labels.length; i++) {
    const state = states[i] ?? "todo";
    const text = `${mark(state)} ${labels[i]}`;
    if (state === "current") segments.push(theme.bold(theme.fg("accent", text)));
    else if (state === "done") segments.push(theme.fg("success", text));
    else segments.push(theme.fg("dim", text));
    if (i < labels.length - 1) {
      segments.push(state === "done" ? theme.fg("success", " ━━ ") : theme.fg("borderMuted", " ── "));
    }
  }
  const full = segments.join("");
  if (visibleWidth(full) <= width) return full;
  const current = Math.max(0, states.indexOf("current"));
  return theme.bold(theme.fg("accent", `● ${labels[current] ?? ""}`));
}

export interface FrameInput {
  width: number;
  height: number;
  theme: WizardTheme;
  labels: readonly string[];
  states: readonly StepState[];
  title: string;
  subtitle?: string;
  hints: string;
  /** Draws the body into the room that is left. */
  body: (width: number, maxLines: number) => string[];
}

/** One step screen: exactly `height` rows of exactly `width` columns. */
export function renderFrame(input: FrameInput): string[] {
  const { width: w, height: h, theme } = input;
  const column = contentColumn(w);
  const indent = " ".repeat(column.left);
  const line = (text = ""): string => pad(indent + truncateToWidth(text, column.width, "…"), w);
  const mode = theme.getColorMode();
  const palette = brandPalette(themeAppearance(theme));

  const current = Math.max(0, input.states.indexOf("current"));
  const wordmark = theme.bold(
    `${foregroundAnsi(palette.wordSilver, mode)}Nusa${foregroundAnsi(palette.wordEmerald, mode)}Code${RESET}`,
  );
  const brand = `${theme.fg("accent", "◆ ")}${wordmark} ${theme.fg("muted", m("setup"))}`;
  const counter = theme.fg("dim", m("step", { n: current + 1, total: input.labels.length }));
  const gap = column.width - visibleWidth(brand) - visibleWidth(counter);
  const top = gap >= 2 ? `${brand}${" ".repeat(gap)}${counter}` : brand;

  const header = [
    line(),
    line(top),
    line(theme.fg("border", "─".repeat(column.width))),
    line(stepIndicator(input.labels, input.states, theme, column.width)),
    line(),
    line(theme.bold(input.title)),
  ];
  if (input.subtitle) {
    for (const row of wrapTextWithAnsi(theme.fg("muted", input.subtitle), column.width)) header.push(line(row));
  }
  header.push(line());

  const footer = [
    line(theme.fg("borderMuted", "─".repeat(column.width))),
    line(styleHints(input.hints, theme)),
  ];
  const room = Math.max(0, h - header.length - footer.length);
  const body = input.body(column.width, room).slice(0, room).map((row) => line(row));
  const rows = [...header, ...body];
  while (rows.length < h - footer.length) rows.push(line());
  rows.push(...footer);
  // A short terminal keeps the top of the frame and the keys, and loses the middle.
  if (rows.length > h) return h >= 2 ? [...rows.slice(0, h - 1), rows[rows.length - 1]!] : rows.slice(0, h);
  return rows;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

/** Soft glowing emerald leading scan-line across the content column for the splash curtain wipe. */
function scanLine(width: number, theme: WizardTheme): string {
  const column = contentColumn(width);
  const indent = " ".repeat(column.left);
  const edge = column.width >= 12 ? Math.min(4, Math.floor(column.width / 6)) : 0;
  const core = column.width - edge * 2;
  const bar =
    edge > 0
      ? `${theme.fg("border", "─".repeat(edge))}${theme.fg("accent", "─".repeat(core))}${theme.fg("border", "─".repeat(edge))}`
      : theme.fg("accent", "─".repeat(column.width));
  return pad(indent + bar, width);
}

/**
 * Luminous curtain wipe: rows sweep cleanly top-to-bottom from `from` to `to`
 * along a cubic ease-in-out curve, optionally drawing `accentLine` at the frontier.
 */
export function dissolve(
  from: readonly string[],
  to: readonly string[],
  progress: number,
  height: number,
  accentLine?: string,
): string[] {
  const t = clamp01(progress);
  const out: string[] = [];
  if (t <= 0) {
    for (let y = 0; y < height; y++) out.push(from[y] ?? to[y] ?? "");
    return out;
  }
  if (t >= 1) {
    for (let y = 0; y < height; y++) out.push(to[y] ?? from[y] ?? "");
    return out;
  }
  const cut = Math.min(height - 1, Math.floor(easeInOutCubic(t) * height));
  for (let y = 0; y < height; y++) {
    if (accentLine !== undefined && y === cut) {
      out.push(accentLine);
    } else {
      out.push((y < cut ? to[y] : from[y]) ?? to[y] ?? "");
    }
  }
  return out;
}

/**
 * Transitions only the step content band `[bodyStart, bodyEnd)` from `from` to `to`
 * while keeping the persistent header (`< bodyStart`) and footer (`>= bodyEnd`)
 * anchored to `to`.
 */
export function transitionBody(
  from: readonly string[],
  to: readonly string[],
  progress: number,
  bodyStart: number,
  bodyEnd: number,
): string[] {
  const height = to.length;
  const start = Math.max(0, Math.min(height, bodyStart));
  const end = Math.max(start, Math.min(height, bodyEnd));
  const t = clamp01(progress);
  const span = end - start;
  const out: string[] = [];
  if (t <= 0) {
    for (let y = 0; y < height; y++) {
      out.push((y >= start && y < end ? from[y] : to[y]) ?? to[y] ?? "");
    }
    return out;
  }
  if (t >= 1 || span === 0) {
    for (let y = 0; y < height; y++) out.push(to[y] ?? from[y] ?? "");
    return out;
  }
  const cut = start + Math.floor(easeInOutCubic(t) * span);
  for (let y = 0; y < height; y++) {
    if (y < start || y >= end) {
      out.push(to[y] ?? "");
    } else {
      out.push((y < cut ? to[y] : from[y]) ?? to[y] ?? "");
    }
  }
  return out;
}

type Phase = "splash" | "dissolve" | "step" | "done";
type DissolveMode = "splash" | "step";

export class SetupWizard implements Component {
  private readonly tui: WizardTui;
  private readonly theme: WizardTheme;
  private readonly definitions: readonly StepDefinition[];
  private readonly finish: (outcome: WizardOutcome) => void;
  private readonly splashMs: number;
  private readonly now: () => number;
  private readonly states: StepState[];
  private phase: Phase;
  private phaseStartedAt: number;
  private index = -1;
  private step: SetupStep | null = null;
  /** The frame to transition away from, how it transitions, and how long it takes. */
  private from: string[] = [];
  private dissolveMode: DissolveMode = "splash";
  private dissolveMs = SPLASH_DISSOLVE_MS;
  private lastFrame: string[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    tui: WizardTui,
    theme: WizardTheme,
    definitions: readonly StepDefinition[],
    finish: (outcome: WizardOutcome) => void,
    options: WizardOptions = {},
  ) {
    this.tui = tui;
    this.theme = theme;
    this.definitions = definitions;
    this.finish = finish;
    this.splashMs = options.splashMs ?? SPLASH_MS;
    this.now = options.now ?? (() => performance.now());
    this.phaseStartedAt = this.now();
    this.states = definitions.map(() => "todo");
    this.phase = options.splash === false ? "step" : "splash";
    if (this.phase === "step") this.advanceTo(0, false);
    this.timer = setInterval(() => this.tick(), options.tickMs ?? WIZARD_TICK_MS);
    this.timer.unref?.();
  }

  /** Index of the current step, -1 during the splash. For tests. */
  get currentStep(): number {
    return this.index;
  }

  get stepStates(): readonly StepState[] {
    return this.states;
  }

  private elapsed(): number {
    return this.now() - this.phaseStartedAt;
  }

  private tick(): void {
    if (this.phase === "done") return;
    if (this.phase === "splash") {
      if (this.elapsed() >= this.splashMs) this.leaveSplash();
      else this.tui.requestRender();
      return;
    }
    if (this.phase === "dissolve") {
      if (this.elapsed() >= this.dissolveMs) this.phase = "step";
      this.tui.requestRender();
      return;
    }
    this.step?.tick?.();
    if (this.step?.animating?.()) this.tui.requestRender();
  }

  private leaveSplash(): void {
    if (this.phase !== "splash") return;
    this.from = this.lastFrame;
    this.advanceTo(0, true, "splash");
  }

  /** Mount the first step at or after `start` that does not skip itself. */
  private advanceTo(start: number, animate: boolean, mode: DissolveMode = "step"): void {
    this.step?.dispose?.();
    this.step = null;
    let next = start;
    while (next < this.definitions.length && this.definitions[next]!.skip?.()) {
      this.states[next] = "skipped";
      next++;
    }
    if (next >= this.definitions.length) return this.close("completed");
    this.index = next;
    this.states[next] = "current";
    const definition = this.definitions[next]!;
    let settled = false;
    const host: StepHost = {
      theme: this.theme,
      requestRender: () => this.tui.requestRender(),
      now: () => this.now(),
      finish: (result) => {
        // A step finishes once; a late timer or a double keypress must not skip ahead.
        if (settled || this.index !== next || this.phase === "done") return;
        settled = true;
        this.states[next] = result === "skipped" ? "skipped" : "done";
        this.from = this.lastFrame;
        this.advanceTo(next + 1, true, "step");
      },
    };
    this.step = definition.create(host);
    if (animate && this.from.length > 0) {
      this.phase = "dissolve";
      this.dissolveMode = mode;
      this.dissolveMs = mode === "splash" ? SPLASH_DISSOLVE_MS : STEP_DISSOLVE_MS;
    } else {
      this.phase = "step";
    }
    this.phaseStartedAt = this.now();
    this.tui.requestRender();
  }

  render(width: number): string[] {
    // The overlay can be handed a box one cell short of the screen; every cell it
    // leaves uncovered shows the transcript underneath.
    const w = Math.max(1, width, this.tui.terminal.columns ?? 0);
    const h = Math.max(1, this.tui.terminal.rows);
    let frame: string[];
    if (this.phase === "splash") {
      frame = renderSplash(w, h, this.elapsed(), this.theme.getColorMode(), themeAppearance(this.theme));
    } else if (this.phase === "done" || !this.step) {
      frame = this.lastFrame.length === h ? this.lastFrame : new Array<string>(h).fill(" ".repeat(w));
    } else {
      const step = this.step;
      const target = renderFrame({
        width: w,
        height: h,
        theme: this.theme,
        labels: this.definitions.map((d) => d.label),
        states: this.states,
        title: step.title,
        subtitle: step.subtitle,
        hints: `${step.hints()} · ${m("exit")}`,
        body: (bodyWidth, maxLines) => step.render(bodyWidth, maxLines),
      });
      // A resize mid-dissolve leaves the old frame the wrong shape; just cut to the new one.
      const shapeMatches = this.from.length === h && visibleWidth(this.from[0] ?? "") === w;
      if (this.phase === "dissolve" && shapeMatches) {
        const progress = this.elapsed() / this.dissolveMs;
        if (this.dissolveMode === "splash") {
          frame = dissolve(this.from, target, progress, h, scanLine(w, this.theme));
        } else {
          const bodyStart = Math.min(CHROME_TOP_ROWS, h);
          const bodyEnd = Math.max(bodyStart, h - CHROME_BOTTOM_ROWS);
          frame = transitionBody(this.from, target, progress, bodyStart, bodyEnd);
        }
      } else {
        frame = target;
      }
      if (this.phase === "dissolve") {
        // Keep the target, not the blend, as the frame the next dissolve starts from.
        this.lastFrame = target;
        return frame;
      }
    }
    this.lastFrame = frame;
    return frame;
  }

  handleInput(data: string): void {
    if (this.phase === "done") return;
    if (matchesKey(data, "ctrl+c")) return this.close("cancelled");
    if (this.phase === "splash") {
      if (matchesKey(data, "enter") || matchesKey(data, "escape") || matchesKey(data, "space")) this.leaveSplash();
      return;
    }
    // Keys pressed while the frames are blending belong to the step that is arriving.
    this.step?.handleInput(data);
    this.tui.requestRender();
  }

  invalidate(): void {}

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.step?.dispose?.();
    this.step = null;
  }

  private close(outcome: WizardOutcome): void {
    if (this.phase === "done") return;
    this.phase = "done";
    this.dispose();
    this.finish(outcome);
  }
}

/** Runs the wizard in TUI mode. Resolves with how it ended, or null when there is no TUI. */
export async function runSetupWizard(
  ctx: ExtensionContext,
  definitions: readonly StepDefinition[],
  options: WizardOptions = {},
): Promise<WizardOutcome | null> {
  if (!ctx.hasUI || ctx.mode !== "tui" || definitions.length === 0) return null;
  // Overlay, not inline: an inline component is laid out in the transcript, so a
  // full-height frame would overflow the viewport on every tick and scroll.
  return ctx.ui.custom<WizardOutcome>(
    (tui, theme, _keybindings, done) => new SetupWizard(tui, theme, definitions, done, options),
    {
      overlay: true,
      overlayOptions: { width: "100%", maxHeight: "100%", margin: 0, anchor: "center" },
    },
  );
}
