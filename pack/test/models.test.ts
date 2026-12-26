import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CATALOG_CHANNEL } from "../extensions/meter.ts";
import models, { limitPictures, parseCatalog, withoutReasoningEffort } from "../extensions/models.ts";

type Registered = {
  models: { id: string; name: string; contextWindow: number; maxTokens: number }[];
  baseUrl: string;
  oauth?: { name: string };
};

/** Loads the extension against a temp home; returns its registrations and the catalog event. */
function load(t: { after(fn: () => void): void }, cache?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "nusacode-models-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  if (cache !== undefined) writeFileSync(join(dir, "nusagate-models.json"), JSON.stringify(cache));
  const registered: Registered[] = [];
  /** Registrations with no models: only the /login entry, models.json keeps the models. */
  const loginOnly: Registered[] = [];
  let publish: (rows: unknown) => void = () => {};
  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
  const levels: string[] = [];
  const settings: { defaultThinkingLevel?: string; modelThinkingLevels?: Record<string, string> } = {};
  models({
    getSettings: () => settings,
    setThinkingLevel: (level: string) => levels.push(level),
    on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => {
      handlers[name] = fn;
    },
    registerProvider: (name: string, config: Registered) => {
      assert.equal(name, "nusagate");
      (config.models ? registered : loginOnly).push(config);
    },
    events: {
      on: (channel: string, fn: (rows: unknown) => void) => {
        if (channel === CATALOG_CHANNEL) publish = fn;
      },
    },
  } as unknown as ExtensionAPI);
  return { dir, registered, loginOnly, publish, handlers, levels, settings };
}

const row = (id: string, displayName = id, contextLength = 1000) => ({ id, displayName, contextLength, pricing: {} });

test("catalog rows become models, and bad rows are dropped", () => {
  assert.deepEqual(parseCatalog([row("kimi-k3", "Kimi K3", 256_000), { id: "bare" }, { displayName: "no id" }, null, "x"]), [
    { id: "kimi-k3", name: "Kimi K3", contextWindow: 256_000 },
    { id: "bare", name: "bare", contextWindow: 128_000 },
  ]);
  assert.deepEqual(parseCatalog("not rows"), []);
});

test("with no cache, models.json stays in charge until the catalog arrives", (t) => {
  const { registered, loginOnly } = load(t);
  assert.equal(registered.length, 0);
  // …but /login can already offer "Sign in with NusaGate".
  assert.equal(loginOnly.length, 1);
  assert.equal(loginOnly[0].oauth?.name, "NusaGate");
});

test("the cache is registered while loading, so a saved model resolves at startup", (t) => {
  const { registered, loginOnly } = load(t, { models: [row("kimi-k3", "Kimi K3")] });
  assert.deepEqual(registered[0].models.map((m) => m.id), ["kimi-k3"]);
  assert.equal(registered[0].baseUrl, "https://api.nusagate.com/v1");
  assert.equal(registered[0].oauth?.name, "NusaGate");
  assert.equal(loginOnly.length, 0);
});

test("a new catalog is registered and cached for the next startup", (t) => {
  const { dir, registered, publish } = load(t);
  publish([row("a", "Model A", 2000), row("b")]);
  assert.deepEqual(registered[0].models.map((m) => [m.id, m.name, m.contextWindow, m.maxTokens]), [
    // These windows are smaller than the default output limit, which is cut down to fit.
    ["a", "Model A", 2000, 2000],
    ["b", "b", 1000, 1000],
  ]);
  const cached = JSON.parse(readFileSync(join(dir, "nusagate-models.json"), "utf8"));
  assert.deepEqual(parseCatalog(cached.models).map((m) => m.id), ["a", "b"]);
});

test("an unchanged or empty catalog does not touch the session's models", (t) => {
  const { registered, publish } = load(t, { models: [row("a")] });
  assert.equal(registered.length, 1);
  publish([row("a")]);
  publish([]);
  assert.equal(registered.length, 1);
});

test("a corrupt cache falls back quietly", (t) => {
  const { registered } = load(t, { models: "nope" });
  assert.equal(registered.length, 0);
});

test("DeepSeek models get pi's thinking switch, never reasoning_effort, and the rest reason without one", (t) => {
  const { registered } = load(t, { models: [row("deepseek-v4.1-flash"), { ...row("deepseek-v9-chat"), reasoning: false }, { ...row("kimi-k3"), reasoning: true }] });
  const byId = Object.fromEntries(registered[0].models.map((model) => [model.id, model as Record<string, unknown>]));
  assert.equal(byId["deepseek-v4.1-flash"].reasoning, true);
  assert.deepEqual(byId["deepseek-v4.1-flash"].compat, { thinkingFormat: "deepseek", supportsReasoningEffort: false });
  assert.equal(byId["deepseek-v9-chat"].reasoning, false, "the catalog saying it doesn't reason wins");
  assert.equal(byId["kimi-k3"].reasoning, false, "reasons at the gateway by default; a thinking level would change nothing");
});

test("GPT models get levels sent as reasoning_effort, without an off", (t) => {
  const { registered, handlers } = load(t, { models: [{ ...row("gpt-6.3-astra"), reasoning: true }, { ...row("gpt-9-chat"), reasoning: false }] });
  const byId = Object.fromEntries(registered[0].models.map((model) => [model.id, model as Record<string, unknown>]));
  assert.equal(byId["gpt-6.3-astra"].reasoning, true);
  assert.deepEqual(byId["gpt-6.3-astra"].compat, { thinkingFormat: "openai", supportsReasoningEffort: true });
  assert.deepEqual(byId["gpt-6.3-astra"].thinkingLevelMap, { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  assert.equal(byId["gpt-9-chat"].reasoning, false, "the catalog saying it doesn't reason wins");
  const send = (id: string) =>
    handlers.before_provider_request({ type: "before_provider_request", payload: { model: id, reasoning_effort: "high" } }, { model: { provider: "nusagate", ...byId[id] } });
  assert.equal(send("gpt-6.3-astra"), undefined, "the level reaches the gateway");
  assert.deepEqual(send("gpt-9-chat"), { model: "gpt-9-chat" });
});

test("a GPT model picked after one without levels starts at the default, not at the lowest level", (t) => {
  const { handlers, levels, settings } = load(t);
  const gpt = { provider: "nusagate", id: "gpt-6-luna", reasoning: true };
  const select = (model: object, previousModel?: object) => handlers.model_select({ type: "model_select", model, previousModel }, {});
  select(gpt, { provider: "nusagate", id: "glm-5.4", reasoning: false });
  assert.deepEqual(levels.splice(0), ["medium"]);
  settings.defaultThinkingLevel = "high";
  select(gpt, { provider: "nusagate", id: "glm-5.4", reasoning: false });
  assert.deepEqual(levels.splice(0), ["high"], "the user's own default wins");
  select(gpt, { provider: "nusagate", id: "deepseek-v4.1-flash", reasoning: true });
  select({ provider: "nusagate", id: "deepseek-v4.1-flash", reasoning: true }, { ...gpt, reasoning: false });
  select({ provider: "openai", id: "gpt-6-luna", reasoning: true }, { reasoning: false });
  assert.deepEqual(levels, [], "a level the last model had carries over, and other models are left alone");
  const open = (model: object, ...saved: string[]) =>
    handlers.session_start({ type: "session_start" }, { model, sessionManager: { getBranch: () => saved.map((thinkingLevel) => ({ type: "thinking_level_change", thinkingLevel })) } });
  open(gpt, "off");
  assert.deepEqual(levels.splice(0), ["high"], "a chat saved before GPT had levels");
  open(gpt, "off", "low");
  open(gpt);
  open({ provider: "nusagate", id: "deepseek-v4.1-flash", reasoning: true }, "off");
  assert.deepEqual(levels, [], "a level that was chosen stays");
});

test("the catalog's reasoning flag is read and cached", (t) => {
  assert.deepEqual(parseCatalog([{ id: "a", reasoning: true }, { id: "b", reasoning: false }, { id: "c", reasoning: "yes" }]).map((m) => [m.id, m.reasoning]), [
    ["a", true],
    ["b", false],
    ["c", undefined],
  ]);
  const { dir, publish } = load(t);
  publish([{ ...row("a"), reasoning: true, input_modalities: ["text", "image"] }]);
  const cached = parseCatalog(JSON.parse(readFileSync(join(dir, "nusagate-models.json"), "utf8")).models);
  assert.deepEqual(cached, [{ id: "a", name: "a", contextWindow: 1000, vision: true, reasoning: true }]);
});

test("reasoning_effort is taken out of requests to NusaGate's other models, even when an old models.json asks for it", (t) => {
  const { handlers } = load(t);
  const send = (provider: string, payload: { model: string } & Record<string, unknown>) =>
    handlers.before_provider_request({ type: "before_provider_request", payload }, { model: { provider, id: payload.model } });
  assert.deepEqual(send("nusagate", { model: "deepseek-v4.1-flash", reasoning_effort: "high", thinking: { type: "enabled" } }), {
    model: "deepseek-v4.1-flash",
    thinking: { type: "enabled" },
  });
  assert.equal(send("nusagate", { model: "kimi-k3" }), undefined, "nothing to take out: the payload is left alone");
  assert.equal(send("openai", { model: "gpt", reasoning_effort: "high" }), undefined, "other providers are not NusaGate's rules");
  assert.equal(withoutReasoningEffort(null), null);
  assert.equal(withoutReasoningEffort("text"), null);
});

test("the shipped models.json doesn't ask for reasoning_effort either", () => {
  const shipped = readFileSync(join(import.meta.dirname, "..", "..", "config", "models.json"), "utf8");
  assert.ok(!shipped.includes('"supportsReasoningEffort": true'));
});

test("the user's capabilities file sets vision and output limits, and /model marks vision models", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nusacode-models-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "model-capabilities.json"),
    JSON.stringify({ "kimi-*": { vision: true, maxOutput: 8192 }, "kimi-k3.1-pro": { maxOutput: 32_768 } }),
  );
  writeFileSync(join(dir, "nusagate-models.json"), JSON.stringify({ models: [row("kimi-k3", "Kimi K3", 1_000_000), row("kimi-k3.1-pro", "Kimi K3.1 Pro", 1_000_000), row("glm-5.3", "GLM 5.3", 1_000_000)] }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  const registered: { models: Record<string, unknown>[] }[] = [];
  models({
    registerProvider: (_name: string, config: { models: Record<string, unknown>[] }) => registered.push(config),
    on: () => {},
    events: { on: () => {} },
  } as unknown as ExtensionAPI);
  const byId = Object.fromEntries(registered[0].models.map((model) => [model.id, model]));
  assert.equal(byId["kimi-k3"].name, "Kimi K3 (vision)");
  assert.deepEqual(byId["kimi-k3"].input, ["text", "image"]);
  assert.equal(byId["kimi-k3"].maxTokens, 8192);
  assert.equal(byId["kimi-k3.1-pro"].maxTokens, 32_768);
  assert.equal(byId["glm-5.3"].name, "GLM 5.3");
  assert.deepEqual(byId["glm-5.3"].input, ["text"]);
  assert.equal(byId["glm-5.3"].maxTokens, 16_384);
});

test("a vision flag in the catalog is read, whatever shape it comes in", () => {
  const rows = [
    { id: "a", vision: true },
    { id: "b", input_modalities: ["text", "image"] },
    { id: "c", modalities: { input: ["text"] } },
    { id: "d", architecture: { input_modalities: ["image", "text"] } },
    { id: "e" },
  ];
  assert.deepEqual(parseCatalog(rows).map((m) => [m.id, m.vision]), [
    ["a", true],
    ["b", true],
    ["c", false],
    ["d", true],
    ["e", undefined],
  ]);
});

test("the oldest pictures are left out once they no longer fit in a request", () => {
  const shot = (name: string) => ({ role: "toolResult", content: [{ type: "text", text: name }, { type: "image", data: name.repeat(40) }] });
  const names = (messages: { content: { data?: string }[] }[]) => messages.flatMap((m) => m.content.flatMap((part) => part.data?.[0] ?? []));
  const chat = [shot("a"), shot("b"), shot("c")];
  assert.equal(limitPictures(chat, 120), null, "everything fits");
  const less = limitPictures([...chat, shot("d")], 120);
  assert.deepEqual(names(less ?? []), ["d"], "makes room down to half, newest kept");
  assert.equal(less?.[0].content[0].text, "a", "the text around a picture stays");
  assert.match(less?.[0].content[1].text ?? "", /left out/);
  assert.deepEqual(names(limitPictures([...chat, shot("d"), shot("e"), shot("f")], 120) ?? []), ["d", "e", "f"], "and the next ones fit without another cut");
  const together = { role: "user", content: [..."xyz"].map((name) => ({ type: "image", data: name.repeat(40) })) };
  assert.deepEqual(names(limitPictures([...chat, together], 120) ?? []), ["x", "y", "z"], "pictures sent together stay together");
  assert.deepEqual(names(limitPictures([shot("a".repeat(9))], 120) ?? []), [], "one that can never fit goes too");
});
