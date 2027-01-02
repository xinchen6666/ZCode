import assert from "node:assert/strict";
import { Agent } from "undici";
import { createHostApiNetworkTransport } from "../../packages/services/src/providers/api/nodeApiNetwork.js";
import { createModelDiscovery } from "../../packages/services/src/model-provider/discovery/index.js";
import type { DiscoveryRequest } from "../../packages/services/src/model-provider/discovery/contract.js";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Use a disposable CI runner only");
const baseUrl = "https://api.deepseek.com/anthropic";
const gateway = "https://gateway.invalid";
const v1 = `${gateway}/v1`;

// 注入模拟 dispatcher 和 fetch，不建立连接、不读取证书、不对任何上游做 DNS 查询。
const routes: string[] = [];
let routed = 0;
const network = createHostApiNetworkTransport(
  async () => ({
    httpProxy: "http://proxy.invalid:8080",
    noProxy: "gateway.invalid",
    caCertPath: "synthetic-ca",
  }),
  {
    createDispatcher: async (route, ca, publicOnly) => {
      assert.equal(ca, "synthetic-ca");
      routes.push(`${route.kind}:${publicOnly}`);
      return new Agent();
    },
    fetchWithDispatcher: async () => {
      routed++;
      return Response.json({ data: [] });
    },
  },
);
try {
  assert.ok(network.fetchDiscovery);
  await network.fetch(`${v1}/models`);
  await network.fetchDiscovery(`${v1}/models`);
  await network.fetchDiscovery(`${v1}/models`);
  await network.fetchDiscovery("https://another.invalid/v1/models");
  await assert.rejects(network.fetchDiscovery("https://127.0.0.1/v1/models"));
  await assert.rejects(network.fetchDiscovery("http://another.invalid/v1/models"));
  assert.deepEqual(routes, ["direct:false", "direct:true", "proxy:false"]);
  assert.equal(routed, 4);
} finally {
  await network.disposeAndWait();
}

const draft = "draft-token";
const saved = "stored-token";
const other = "other-token";
const messages = "anthropic-messages";
const responses = "openai-responses";
const chat = "openai-chat-completions";
const connection = {
  group: "standard-personal" as const,
  api: { type: responses, baseUrl: v1 } as const,
  access: { type: "api-key" as const, apiKey: saved },
};
const custom = { providerId: "new-provider", effectiveConfig: connection };
const privateHeaders = { "X-Private": "never-send" };
const instance = {
  providerId: "personal-a",
  templateId: "deepseek",
  effectiveConfig: {
    ...connection,
    api: { type: messages, baseUrl, headers: privateHeaders } as const,
  },
};
const gatewayInstance = {
  ...instance,
  providerId: "personal-gateway",
  effectiveConfig: {
    ...connection,
    api: { type: messages, baseUrl: `${gateway}/anthropic` } as const,
  },
};
const providers = [
  instance,
  custom,
  gatewayInstance,
  { ...custom, providerId: "second-personal" },
  {
    ...gatewayInstance,
    providerId: "gateway-with-headers",
    effectiveConfig: {
      ...connection,
      api: { ...gatewayInstance.effectiveConfig.api, headers: privateHeaders },
    },
  },
  { providerId: "family", effectiveConfig: { ...connection, group: "zai-family" as const } },
  {
    providerId: "account",
    effectiveConfig: {
      ...connection,
      group: "bigmodel-family" as const,
      access: {
        type: "zhipu-account",
        accountType: "bigmodel",
        mode: "start-plan",
        entitled: true,
      } as const,
    },
  },
];
const readProvider = async (id: string) => providers.find((provider) => provider.providerId === id);
const request = (patch: Partial<DiscoveryRequest> = {}): DiscoveryRequest => ({
  providerId: instance.providerId,
  apiFormat: messages,
  apiKey: draft,
  baseUrl,
  requestId: crypto.randomUUID(),
  ...patch,
});
const current = { providerId: custom.providerId, baseUrl: v1, apiFormat: responses };
const json = (data: unknown) => Response.json({ data });
const error = (code: string) => ({ ok: false, code });
let calls = 0;
let reply: (signal: AbortSignal, auth: string) => Response | Promise<Response> = () => json([]);
let expectedTarget = "https://api.deepseek.com/models";
let anthropicAuth = false;
const catalog = createModelDiscovery({
  readProvider,
  fetch: async (url, init) => {
    calls++;
    assert.equal(url, expectedTarget);
    assert.equal(init?.method, "GET");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.credentials, "omit");
    assert.equal(init?.cache, "no-store");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("accept"), "application/json");
    const auth = headers.get("authorization") ?? "";
    if (anthropicAuth) {
      assert.deepEqual([...headers.keys()].sort(), ["accept", "anthropic-version", "x-api-key"]);
      assert.equal(headers.get("anthropic-version"), "2023-06-01");
      assert.ok(headers.get("x-api-key") === draft);
    } else {
      assert.deepEqual([...headers.keys()].sort(), ["accept", "authorization"]);
      assert.ok(auth === `Bearer ${draft}` || auth === `Bearer ${other}`);
    }
    assert.ok(init?.signal);
    return reply(init.signal, auth);
  },
});
const discover = (patch: Partial<DiscoveryRequest> = {}) => catalog.discoverModels(request(patch));

// 提供与非法目标完全一致的草稿绑定，避免因缺 scope 而误把 URL 校验当作已覆盖。
for (const url of [
  "http://gateway.invalid/v1",
  "https://name@gateway.invalid/v1",
  v1 + "?p=1",
  v1 + "#info",
  `${gateway}/a/../v1`,
  `${gateway}/a/%2e%2e/v1`,
  `${gateway}/a%2fb/v1`,
  `${gateway}/a\\b/v1`,
  "https://localhost/v1",
  "https://127.0.0.1/v1",
  "https://[::1]/v1",
  "https://[::ffff:127.0.0.1]/v1",
  "https://[fd00::1]/v1",
  "https://127.1/v1",
  "https://gateway.local/v1",
  "https://100.64.0.1/v1",
  "https://172.16.0.1/v1",
  "https://192.168.1.2/v1",
  "https://169.254.169.254/v1",
]) {
  assert.deepEqual(
    await discover({ ...current, baseUrl: url, keyScope: url }),
    error("unsupported"),
  );
}
for (const providerId of ["missing", "family", "account"]) {
  assert.deepEqual(await discover({ ...current, providerId }), error("unsupported"));
}
for (const apiFormat of ["google-interactions", "google-generative-ai", "arbitrary"]) {
  assert.deepEqual(await discover({ ...current, apiFormat }), error("unsupported"));
}
assert.deepEqual(await discover({ apiKey: "x" + String.fromCharCode(13, 10) + "y" }), error("key"));
assert.deepEqual(await discover({ apiKey: "   " }), error("key"));
for (const url of [`${gateway}/tenant-b/v1`, "https://other.invalid/v1"]) {
  const changed = { ...current, baseUrl: url };
  assert.deepEqual(await discover(changed), error("unsupported"));
  assert.deepEqual(await discover({ ...changed, keyScope: v1 }), error("unsupported"));
  assert.deepEqual(
    await discover({ ...changed, keyScope: url, apiKey: saved }),
    error("unsupported"),
  );
}
// 即使声明了正确的新目标，老网关凭据和隐藏认证头都不能随换根发送。
assert.deepEqual(
  await discover({ providerId: gatewayInstance.providerId, keyScope: baseUrl, apiKey: saved }),
  error("unsupported"),
);
for (const url of [baseUrl, `${gateway}/another`]) {
  assert.deepEqual(
    await discover({ providerId: "gateway-with-headers", baseUrl: url, keyScope: url }),
    error("unsupported"),
  );
}
assert.equal(calls, 0);

// 模板、协议和真实目标分别影响端点与鉴权，绝不能凭域名片段或模板名改投官方。
for (const [providerId, apiFormat, root, target, useAnthropic] of [
  [custom.providerId, responses, v1, `${v1}/models`, false],
  [custom.providerId, responses, `${v1}/`, `${v1}/models`, false],
  [custom.providerId, responses, `${v1}/responses`, `${v1}/models`, false],
  [custom.providerId, chat, `${v1}/chat/completions/`, `${v1}/models`, false],
  [custom.providerId, chat, `${gateway}/api/v1/models`, `${gateway}/api/v1/models`, false],
  [custom.providerId, chat, gateway, `${gateway}/models`, false],
  [
    custom.providerId,
    responses,
    `${gateway}/gateway/openai/v1`,
    `${gateway}/gateway/openai/v1/models`,
    false,
  ],
  [custom.providerId, responses, `${gateway}/custom`, `${gateway}/custom/models`, false],
  [custom.providerId, messages, gateway, `${v1}/models`, true],
  [custom.providerId, messages, `${v1}/messages`, `${v1}/models`, true],
  [
    custom.providerId,
    messages,
    `${gateway}/api/anthropic`,
    `${gateway}/api/anthropic/v1/models`,
    true,
  ],
  [custom.providerId, messages, baseUrl, `${baseUrl}/v1/models`, true],
  [
    gatewayInstance.providerId,
    messages,
    `${gateway}/anthropic`,
    `${gateway}/anthropic/v1/models`,
    true,
  ],
  [
    gatewayInstance.providerId,
    messages,
    "https://api.deepseek.com.gateway.invalid/anthropic",
    "https://api.deepseek.com.gateway.invalid/anthropic/v1/models",
    true,
  ],
  [gatewayInstance.providerId, responses, v1, `${v1}/models`, false],
  [instance.providerId, messages, baseUrl, "https://api.deepseek.com/models", false],
] as const) {
  expectedTarget = target;
  anthropicAuth = useAnthropic;
  const before = calls;
  assert.deepEqual(
    await discover({ providerId, apiFormat, baseUrl: root, keyScope: root.replace(/\/+$/, "") }),
    { ok: true, entries: [] },
  );
  assert.equal(calls, before + 1);
}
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
      effort: { supported_levels: ["low", "low", "high", draft], default_level: "high" },
      api_capabilities: {
        anthropic_messages: { system_prompt_update: "in-history", tool_update: "addition-only" },
      },
    },
    { id: "valid" },
    { id: "only-id" },
    { id: "no-messages", api_capabilities: { anthropic_messages: false } },
    { id: "inconsistent", context_window: 1024, max_output_tokens: 8000, name: draft },
    { id: "bad", context_window: -1, max_output_tokens: 3.5 },
    { id: "constructor" },
    { id: "__proto__" },
    { id: draft },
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
assert.ok(!JSON.stringify(result).includes(draft));
expectedTarget = `${v1}/models`;
const generic = await discover(current);
assert.ok(generic.ok);
assert.equal(generic.entries[0].compatibility, "unknown");
assert.equal(generic.entries[0].systemPromptUpdate, undefined);
assert.equal(generic.entries[0].toolUpdate, undefined);
assert.equal(generic.entries[2].compatibility, "unknown");
reply = () =>
  Response.json({
    object: "list",
    data: [
      { id: "model-a" },
      { id: "vendor/model:free", display_name: "Shared model" },
      { id: "vendor/model:free", name: "duplicate" },
      { id: "vendor/Model:free" },
      { id: "no-responses", api_capabilities: { openai_responses: { supported: false } } },
      { id: "no-chat", api_capabilities: { chat_completions: false, responses: true } },
      { id: "bad-limits", context_window: 1000, max_output_tokens: 1000, name: `name-${draft}` },
      { id: "bad-name", name: "hidden\u202ecode" },
      { id: "not-text", output_modalities: ["image"] },
      ...[
        "/empty",
        "vendor/",
        "a//b",
        "a/../b",
        "a/constructor",
        "a/__proto__",
        "a%2Fb",
        "a\\b",
        "a$variant",
        `a/${draft}`,
      ].map((id) => ({ id })),
    ],
  });
for (const apiFormat of [responses, chat]) {
  const listed = await discover({ ...current, apiFormat });
  assert.ok(listed.ok);
  assert.ok(!JSON.stringify(listed).includes(draft));
  assert.deepEqual(
    listed.entries.map((m) => m.id),
    [
      "model-a",
      "vendor/model:free",
      "vendor/Model:free",
      "no-responses",
      "no-chat",
      "bad-limits",
      "bad-name",
      "not-text",
    ],
  );
  assert.deepEqual(listed.entries[0], { id: "model-a", compatibility: "unknown" });
  assert.equal(listed.entries[1].name, "Shared model");
  assert.equal(listed.entries[3].compatibility, apiFormat === chat ? "unknown" : "unsupported");
  assert.equal(listed.entries[4].compatibility, apiFormat === chat ? "unsupported" : "supported");
  assert.equal(listed.entries[5].maxOutputTokens, undefined);
  assert.equal(listed.entries[6].name, undefined);
  assert.equal(listed.entries[7].compatibility, "unsupported");
}
for (const [status, code] of [
  [401, "auth"],
  [403, "auth"],
  [404, "missing"],
  [429, "rate"],
  [500, "server"],
  [503, "server"],
  [302, "network"],
] as const) {
  const before = calls;
  reply = () =>
    new Response(draft, { status, headers: { Location: "https://elsewhere.invalid/" } });
  assert.deepEqual(await discover(current), error(code));
  assert.equal(calls, before + 1, "no redirect or alternate-target retry");
}
expectedTarget = "https://api.deepseek.com/models";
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
  throw new Error(draft);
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

// 同实例同 Key，切换协议或 API 根不能误加入旧请求；同路径尾斜线仍共享。
const scopedCalls: string[] = [];
const held = Promise.withResolvers<Response>();
const admitted = Promise.withResolvers<void>();
const scoped = createModelDiscovery({
  readProvider,
  fetch: async (url) => {
    scopedCalls.push(String(url));
    if (scopedCalls.length === 1) {
      admitted.resolve();
      return held.promise;
    }
    return json([{ id: "separate" }]);
  },
});
const newRoot = `${gateway}/other/v1`;
const boundDraft = { ...current, baseUrl: newRoot, keyScope: newRoot };
const first = scoped.discoverModels(request(boundDraft));
await admitted.promise;
const same = scoped.discoverModels(request({ ...boundDraft, baseUrl: `${newRoot}/` }));
// 只有正确绑定的订阅者可以获取已在途的结果，不能借用首位订阅者的授权。
assert.deepEqual(
  await scoped.discoverModels(request({ ...current, baseUrl: newRoot })),
  error("unsupported"),
);
for (const patch of [
  { ...boundDraft, apiFormat: chat },
  current,
  { ...boundDraft, providerId: "second-personal" },
]) {
  assert.deepEqual(await scoped.discoverModels(request(patch)), {
    ok: true,
    entries: [{ id: "separate", compatibility: "unknown" }],
  });
}
held.resolve(json([{ id: "shared" }]));
for (const entry of await Promise.all([first, same])) {
  assert.deepEqual(entry, { ok: true, entries: [{ id: "shared", compatibility: "unknown" }] });
}
assert.deepEqual(scopedCalls, [
  `${newRoot}/models`,
  `${newRoot}/models`,
  `${v1}/models`,
  `${newRoot}/models`,
]);
scoped.dispose();
const before = calls;
const started = Promise.withResolvers<AbortSignal>();
const pending = Promise.withResolvers<Response>();
reply = (signal, auth) => {
  if (auth === `Bearer ${other}`) return json([{ id: "separate" }]);
  started.resolve(signal);
  return pending.promise;
};
const original = request();
const a = catalog.discoverModels(original);
const b = discover();
const signal = await started.promise;
assert.deepEqual(await catalog.discoverModels(original), error("busy"));
assert.deepEqual(await discover({ apiKey: other }), {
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
console.info(
  "Personal model discovery transport, admission and lifecycle passed (synthetic data only)",
);
