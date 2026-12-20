import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import toolsView, { callTarget, cardLines, changeDiff, diffRows, diffStats, diffSummary, formatDuration, outcome, summaryText, type Card } from "../extensions/tools-view.ts";
import { formatPathTarget } from "../lib/palette.ts";

const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text, bg: (color: string, text: string) => `<${color}>${text}` };
const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "");
const result = (text: string) => ({ content: [{ type: "text", text }] });
const card = (over: Partial<Card> = {}): Card => ({
  name: "read",
  target: "src/app.ts",
  state: "done",
  summary: "42 lines · 0.3s",
  open: false,
  body: [],
  ...over,
});

test("formatDuration picks ms, seconds or minutes", () => {
  assert.equal(formatDuration(120), "120ms");
  assert.equal(formatDuration(1400), "1.4s");
  assert.equal(formatDuration(65_000), "1m 5s");
});

test("outcome counts lines for read, shells and listers", () => {
  assert.equal(outcome("read", result("a\nb\nc")), "3 lines");
  assert.equal(outcome("read", result("a")), "1 line");
  assert.equal(outcome("bash", result("")), "no output");
  assert.equal(outcome("powershell", result("x\ny")), "2 lines of output");
  assert.equal(outcome("grep", result("")), "no matches");
  assert.equal(outcome("ls", result("a\nb")), "2 entries");
  assert.equal(outcome("edit", result("ok")), undefined);
});

test("summaryText joins the outcome and the time", () => {
  assert.equal(summaryText("read", result("a\nb"), 300), "2 lines · 300ms");
  assert.equal(summaryText("edit", result("ok"), 2000), "2.0s");
  assert.equal(summaryText("edit", result("ok"), undefined), "");
});

test("callTarget picks the path, command or pattern on one line", () => {
  assert.equal(callTarget({ path: "a/b.ts" }), "a/b.ts");
  assert.equal(callTarget({ command: "npm  test\n -- x" }), "npm test -- x");
  assert.equal(callTarget({ pattern: "window_end" }), "window_end");
  assert.equal(callTarget(undefined), "");
});

test("a collapsed card is three rows of equal width with the summary on the right", () => {
  const lines = cardLines(card(), 60, theme);
  assert.equal(lines.length, 3);
  assert.deepEqual([...new Set(lines.map((line) => [...line].length))], [59]);
  assert.ok(lines[0].includes("╭") && lines[2].includes("╰"));
  assert.match(lines[1], /^ │ ✓ read src\/app\.ts +42 lines · 0.3s ▸ │$/);
});

test("an expanded card shows a divider, its body and a down arrow at equal width", () => {
  const lines = cardLines(card({ open: true, body: ["line one", "line two"] }), 50, theme);
  assert.equal(lines.length, 6);
  assert.deepEqual([...new Set(lines.map((line) => [...plain(line)].length))], [49]);
  assert.ok(lines[1].includes("▾"));
  assert.match(lines[2], /^ ├─+┤$/);
  assert.ok(lines[3].includes("line one") && lines[4].includes("line two"));
  assert.ok(lines[5].includes("╰"));
});

test("an error card shows a divider and its body even when collapsed", () => {
  const lines = cardLines(card({ state: "error", summary: "1.5s", body: ["boom"] }), 50, theme);
  assert.equal(lines.length, 5);
  assert.deepEqual([...new Set(lines.map((line) => [...plain(line)].length))], [49]);
  assert.ok(lines[1].startsWith(" │ ✗ read"));
  assert.match(lines[2], /^ ├─+┤$/);
  assert.ok(lines[3].includes("boom"));
});

test("a pending card renders a custom spinner frame with accent border and icon", () => {
  const calls: Array<[string, string]> = [];
  const spy = {
    fg: (color: string, text: string) => {
      calls.push([color, text]);
      return text;
    },
    bold: (text: string) => text,
    bg: (_color: string, text: string) => text,
  };
  const lines = cardLines(card({ state: "pending", summary: "0.4s", spinner: "⠙" }), 50, spy);
  assert.equal(lines.length, 3);
  assert.deepEqual([...new Set(lines.map((line) => visibleWidth(line)))], [49]);
  assert.ok(lines[1].startsWith(" │ ⠙ read"));
  assert.ok(calls.some(([color, text]) => color === "accent" && text === "⠙"));
  assert.ok(calls.some(([color, text]) => color === "accent" && text.startsWith("╭")));
  assert.ok(calls.some(([color, text]) => color === "accent" && text === "│"));
  assert.ok(calls.some(([color, text]) => color === "accent" && text.startsWith("╰")));

  // Pre-colored ANSI spinner frames keep their own styling and exact card width.
  calls.length = 0;
  const ansiSpinner = "\x1b[38;2;90;232;167m⠹\x1b[39m";
  const ansiLines = cardLines(card({ state: "pending", summary: "0.5s", spinner: ansiSpinner }), 50, spy);
  assert.deepEqual([...new Set(ansiLines.map((line) => visibleWidth(line)))], [49]);
  assert.ok(ansiLines[1].includes(ansiSpinner));
  assert.ok(!calls.some(([, text]) => text === ansiSpinner));
});

test("a long target is cut so the summary stays visible", () => {
  const lines = cardLines(card({ target: "x".repeat(200) }), 50, theme);
  assert.ok(lines[1].includes("…") && lines[1].includes("42 lines") && [...plain(lines[1])].length === 49);
});

test("a very narrow terminal falls back to one plain line", () => {
  assert.equal(cardLines(card(), 10, theme).length, 1);
});

test("a write is shown as every line added", () => {
  assert.equal(changeDiff("write", { content: "a\nb\n" }, undefined), "+1 a\n+2 b");
  assert.equal(changeDiff("write", {}, undefined), undefined);
  assert.equal(changeDiff("read", { content: "a" }, undefined), undefined);
});

test("an edit uses the diff pi recorded", () => {
  assert.equal(changeDiff("edit", {}, { details: { diff: "-1 a\n+1 b" } }), "-1 a\n+1 b");
  assert.equal(changeDiff("edit", {}, { details: {} }), undefined);
});

test("a long diff line wraps under the code instead of being cut", () => {
  const rows = diffRows("+12 " + "word ".repeat(12), 30, theme);
  assert.ok(rows.length > 1);
  assert.ok(rows[0].includes("12") && rows[1].startsWith("<toolSuccessBg>       "));
  assert.ok(rows.every((row) => [...row.replace(/^<[a-zA-Z]+>/, "")].length === 30));
});

test("diffSummary counts added and removed lines", () => {
  assert.equal(diffSummary("+1 a\n+2 b\n 3 c"), "Added 2 lines");
  assert.equal(diffSummary("-1 a\n+1 b"), "Added 1 line, removed 1 line");
});

test("diffRows paints added and removed rows and leaves context plain", () => {
  const rows = diffRows("-3 old\n+3 new\n 4 same", 20, theme);
  assert.ok(rows[0].startsWith("<toolErrorBg>") && rows[0].includes("- old"));
  assert.ok(rows[1].startsWith("<toolSuccessBg>") && rows[1].includes("+ new"));
  assert.ok(!rows[2].startsWith("<") && rows[2].includes("same"));
  assert.ok(rows.every((row) => [...row.replace(/^<[a-zA-Z]+>/, "")].length === 20));
});

test("diffRows re-applies background ANSI after SGR resets so diff rows stay solid edge-to-edge", () => {
  const bgCodes: Record<string, string> = {
    toolSuccessBg: "\x1b[48;2;16;48;32m",
    toolErrorBg: "\x1b[48;2;64;20;24m",
  };
  const ansiTheme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    bg: (color: string, text: string) => `${bgCodes[color] ?? ""}${text}\x1b[49m`,
    getBgAnsi: (color: string) => bgCodes[color] ?? "",
  };
  const highlight = (code: string) => `\x1b[36m${code}\x1b[0m`;
  const rows = diffRows("-1 oldToken\n+1 newToken\n 2 keep", 24, ansiTheme, highlight);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => visibleWidth(row) === 24));
  assert.ok(rows[0].includes(`\x1b[0m${bgCodes.toolErrorBg}`), "removed row should restore error bg after reset");
  assert.ok(rows[1].includes(`\x1b[0m${bgCodes.toolSuccessBg}`), "added row should restore success bg after reset");
  assert.ok(!rows[2].includes("\x1b[48;2;"), "context row should stay unshaded");
});

test("diffStats formats added and removed counts, added-only, and removed-only", () => {
  const tagged = {
    fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
    bold: (text: string) => `<b>${text}</b>`,
  };
  assert.equal(
    diffStats("+1 a\n+2 b\n-3 c\n 4 d", tagged),
    "<toolDiffAdded><b>+2</b></toolDiffAdded> <toolDiffRemoved><b>-1</b></toolDiffRemoved>",
  );
  assert.equal(diffStats("+1 a\n+2 b\n 3 c", tagged), "<toolDiffAdded><b>+2</b></toolDiffAdded>");
  assert.equal(diffStats("-1 a\n 2 b", tagged), "<toolDiffRemoved><b>-1</b></toolDiffRemoved>");
  assert.equal(diffStats(" 1 a", tagged), "");
});

test("formatPathTarget dims parent directories and spotlights the filename", () => {
  const tagged = { fg: (color: string, text: string) => `<${color}>${text}</${color}>` };
  assert.equal(formatPathTarget("src/routes/settings.tsx", tagged), "<dim>src/routes/</dim><text>settings.tsx</text>");
  assert.equal(formatPathTarget("pack\\extensions\\tools-view.ts", tagged), "<dim>pack\\extensions\\</dim><text>tools-view.ts</text>");
  assert.equal(formatPathTarget("README.md", tagged), "<text>README.md</text>");
  assert.equal(formatPathTarget("npm test -- --watch", tagged), "<muted>npm test -- --watch</muted>");
  assert.equal(formatPathTarget("", tagged), "");
});

test("toolsView initializes startedAt while pending and clears it and stops timers on completion or error", async () => {
  const handlers = new Map<string, (event: any) => void>();
  let resolver: ((toolName: string, next: () => any) => any) | undefined;
  toolsView({
    on: (event: string, fn: (e: any) => void) => handlers.set(event, fn),
    registerToolRenderer: (fn: typeof resolver) => (resolver = fn),
  } as never);
  const renderer = resolver!("read", () => ({ renderCall: () => ({ render: () => [], invalidate() {} }), renderResult: () => ({ render: () => [], invalidate() {} }) }));

  // Normal completion lifecycle
  const okState: { startedAt?: number; tick?: number; view?: unknown } = {};
  let okInvalidates = 0;
  const okCtx = { toolCallId: "call-1", state: okState, isPartial: true, isError: false, durationMs: undefined, outputPad: 1, invalidate: () => (okInvalidates += 1) };
  renderer.renderCall({ path: "src/app.ts" }, theme, okCtx);
  assert.equal(typeof okState.startedAt, "number");
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.ok(okInvalidates >= 1, "pending spinner timer should invalidate while running");

  renderer.renderResult({ content: [{ type: "text", text: "ok" }] }, { expanded: false, isPartial: false }, theme, { ...okCtx, isPartial: false, durationMs: 120 });
  assert.equal(okState.startedAt, undefined, "startedAt should be cleared on completion");
  const afterComplete = okInvalidates;
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(okInvalidates, afterComplete, "timer should stop cleanly after completion");

  // Error lifecycle
  const errState: { startedAt?: number; tick?: number; view?: unknown } = {};
  let errInvalidates = 0;
  const errCtx = { toolCallId: "call-2", state: errState, isPartial: true, isError: false, durationMs: undefined, outputPad: 1, invalidate: () => (errInvalidates += 1) };
  renderer.renderCall({ path: "src/bad.ts" }, theme, errCtx);
  assert.equal(typeof errState.startedAt, "number");
  renderer.renderResult({ content: [{ type: "text", text: "boom" }] }, { expanded: false, isPartial: false }, theme, { ...errCtx, isPartial: false, isError: true, durationMs: 50 });
  assert.equal(errState.startedAt, undefined, "startedAt should be cleared on error");
  const afterError = errInvalidates;
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(errInvalidates, afterError, "timer should stop cleanly after error");
  handlers.get("session_shutdown")?.({});
});
