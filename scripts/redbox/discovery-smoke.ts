import assert from "node:assert/strict";
import { createModelDiscovery } from "../../packages/services/src/model-provider/discovery/index.js";
import type { DiscoveryRequest } from "../../packages/services/src/model-provider/discovery/contract.js";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Use a disposable CI runner only");
const baseUrl = "https://api.deepseek.com/anthropic";
const instance = {
  providerId: "personal-a",
  templateId: "deepseek",
  effectiveConfig: {
    group: "standard-personal" as const,
    api: { type: "anthropic-messages" as const, baseUrl, headers: { "X-Private": "never-send" } },
    access: { type: "api-key" as const, apiKey: "fixture-saved" },
  },
};
const request = (patch: Partial<DiscoveryRequest> = {}): DiscoveryRequest => ({
  providerId: instance.providerId,
  apiFormat: "anthropic-messages",
  apiKey: "fixture-draft",
  baseUrl,
  requestId: crypto.randomUUID(),
  ...patch,
});
const json = (data: unknown) => Response.json({ data });
let calls = 0;
let reply: (signal: AbortSignal, auth: string) => Response | Promise<Response> = () => json([]);
let provider = instance;
const catalog = createModelDiscovery({
  readProvider: async (id) => (id === provider.providerId ? provider : undefined),
  fetch: async (url, init) => {
    calls++;
    assert.equal(url, "https://api.deepseek.com/models");
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.cache, "no-store");
    const headers = new Headers(init?.headers);
    assert.deepEqual([...headers.keys()].sort(), ["accept", "authorization"]);
    const auth = headers.get("authorization") ?? "";
    assert.ok(["Bearer fixture-draft", "Bearer fixture-other"].includes(auth));
    assert.ok(init?.signal);
    return reply(init.signal, auth);
  },
});
const discover = (patch: Partial<DiscoveryRequest> = {}) => catalog.discoverModels(request(patch));
const error = (code: string) => ({ ok: false, code });
for (const url of [
  "http://api.deepseek.com/anthropic",
  "https://gateway.invalid/anthropic",
  baseUrl + "?p=1",
  baseUrl + "#info",
  "https://api.deepseek.com:444/anthropic",
  "https://name@api.deepseek.com/anthropic",
  "https://api.deepseek.com.example.org/anthropic",
]) {
  assert.deepEqual(await discover({ baseUrl: url }), error("unsupported"));
}
assert.deepEqual(await discover({ apiFormat: "openai-responses" }), error("unsupported"));
assert.deepEqual(await discover({ providerId: "missing" }), error("unsupported"));
assert.deepEqual(await discover({ apiKey: "x" + String.fromCharCode(13, 10) + "y" }), error("key"));
provider = { ...instance, templateId: "different" };
assert.deepEqual(await discover(), error("unsupported"));
provider = {
  ...instance,
  effectiveConfig: {
    ...instance.effectiveConfig,
    api: { ...instance.effectiveConfig.api, baseUrl: "https://gateway.invalid/anthropic" },
  },
};
assert.deepEqual(await discover({ apiKey: "fixture-saved" }), error("unsupported"));
assert.deepEqual(await discover({ apiKey: "   " }), error("key"));
// 换源时即使草稿 Key 不同，原网关的隐藏凭据也不应被静默复用。
assert.deepEqual(await discover(), error("unsupported"));
assert.equal(calls, 0);
provider = instance;
assert.deepEqual(await discover(), { ok: true, entries: [] });
reply = () =>
  json([
    {
      id: "valid",
      name: "Model",
      context_window: 65000,
      max_output_tokens: 8000,
      input_modalities: ["text", "image"],
      output_modalities: ["text"],
      effort: { supported_levels: ["low", "low", "high", "fixture-draft"], default_level: "high" },
      api_capabilities: {
        anthropic_messages: { system_prompt_update: "in-history", tool_update: "addition-only" },
      },
    },
    { id: "valid" },
    { id: "only-id" },
    { id: "no-messages", api_capabilities: { anthropic_messages: false } },
    { id: "inconsistent", context_window: 1024, max_output_tokens: 8000, name: "fixture-draft" },
    { id: "bad", context_window: -1, max_output_tokens: 3.5 },
    { id: "constructor" },
    { id: "__proto__" },
    { id: "fixture-draft" },
    { id: "<invalid>" },
    null,
  ]);
const result = await discover({ baseUrl: baseUrl + "/" });
assert.ok(result.ok);
assert.deepEqual(
  result.entries.map((m) => m.id),
  ["valid", "only-id", "no-messages", "inconsistent", "bad"],
);
assert.equal(result.entries[0].compatibility, "supported");
assert.equal(result.entries[0].imageInput, true);
assert.equal(result.entries[0].maxOutputTokens, 8000);
assert.deepEqual(result.entries[0].effort, ["low", "high"]);
assert.equal(result.entries[1].compatibility, "unknown");
assert.equal(result.entries[2].compatibility, "unsupported");
assert.equal(result.entries[3].maxOutputTokens, undefined);
assert.equal(result.entries[4].contextWindow, undefined);
assert.ok(!JSON.stringify(result).includes("fixture-draft"));
for (const [status, code] of [
  [401, "auth"],
  [403, "auth"],
  [404, "missing"],
  [429, "rate"],
  [500, "server"],
  [503, "server"],
  [302, "network"],
] as const) {
  reply = () => new Response("fixture-draft", { status });
  assert.deepEqual(await discover(), error(code));
}
for (const body of [
  "{",
  "{}",
  '{"data":[null]}',
  JSON.stringify({ data: Array(513).fill({ id: "one" }) }),
  " ".repeat(1048577),
]) {
  reply = () => new Response(body);
  assert.deepEqual(await discover(), error("invalid"));
}
reply = () => {
  throw new Error("fixture-draft");
};
assert.deepEqual(await discover(), error("network"));
reply = () => Response.json({ object: "error", data: [{ id: "unexpected" }] });
assert.deepEqual(await discover(), error("invalid"));
reply = () => new Response(new Uint8Array([0xff, 0xfe]));
assert.deepEqual(await discover(), error("invalid"));
reply = () => new Response("{}", { headers: { "Content-Length": "1048577" } });
assert.deepEqual(await discover(), error("invalid"));
reply = () =>
  json([
    { id: "unknown-input", input_modalities: ["other"] },
    { id: "image-only", input_modalities: ["image"] },
  ]);
const formats = await discover();
assert.ok(formats.ok);
assert.equal(formats.entries[0].compatibility, "unknown");
assert.equal(formats.entries[0].imageInput, undefined);
assert.equal(formats.entries[1].compatibility, "unsupported");

// 容量按 Host 与订阅分别计算。挂起配置读取，保证检查不依赖网络或定时器调度。
const bounded = createModelDiscovery({
  readProvider: () => new Promise(() => {}),
  fetch: async () => json([]),
});
const shared = Array.from({ length: 8 }, () => bounded.discoverModels(request()));
assert.deepEqual(await bounded.discoverModels(request()), error("busy"));
const others = [1, 2, 3].map((n) => bounded.discoverModels(request({ providerId: `other-${n}` })));
assert.deepEqual(await bounded.discoverModels(request({ providerId: "too-many" })), error("busy"));
bounded.dispose();
for (const value of await Promise.all([...shared, ...others]))
  assert.deepEqual(value, error("cancelled"));
const before = calls;
const started = Promise.withResolvers<AbortSignal>();
const pending = Promise.withResolvers<Response>();
reply = (signal, auth) => {
  if (auth === "Bearer fixture-other") return json([{ id: "separate" }]);
  started.resolve(signal);
  return pending.promise;
};
const original = request();
const a = catalog.discoverModels(original);
const b = discover();
const signal = await started.promise;
assert.deepEqual(await catalog.discoverModels(original), error("busy"));
assert.deepEqual(await discover({ apiKey: "fixture-other" }), {
  ok: true,
  entries: [{ id: "separate", compatibility: "unknown" }],
});
await catalog.cancelModelDiscovery(original.requestId);
assert.deepEqual(await a, error("cancelled"));
assert.equal(signal.aborted, false);
pending.resolve(json([{ id: "still-subscribed" }]));
assert.ok((await b).ok);
assert.equal(calls, before + 2);
const last = request();
const waiting = Promise.withResolvers<AbortSignal>();
reply = (signal) => {
  waiting.resolve(signal);
  return new Promise(() => {});
};
const c = catalog.discoverModels(last);
const lastSignal = await waiting.promise;
await catalog.cancelModelDiscovery(last.requestId);
assert.equal(lastSignal.aborted, true);
assert.deepEqual(await c, error("cancelled"));
assert.deepEqual(await discover(), error("timeout"));
const streamStarted = Promise.withResolvers<void>();
let streamAborted = false;
reply = () =>
  new Response(
    new ReadableStream<Uint8Array>(
      {
        pull() {
          streamStarted.resolve();
        },
        cancel() {
          streamAborted = true;
        },
      },
      { highWaterMark: 0 },
    ),
  );
const streamRequest = request();
const streaming = catalog.discoverModels(streamRequest);
await streamStarted.promise;
await catalog.cancelModelDiscovery(streamRequest.requestId);
assert.deepEqual(await streaming, error("cancelled"));
assert.ok(streamAborted, "cancellation must release the response stream");
const atShutdown = discover();
catalog.dispose();
assert.deepEqual(await atShutdown, error("cancelled"));
assert.deepEqual(await discover(), error("unavailable"));
console.info("DeepSeek transport and lifecycle passed (synthetic data only)");
