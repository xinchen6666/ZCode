// Isolated integration scenario for the actual Host facade, registry and config repository.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createProviderConfigRuntime } from "../../packages/services/src/model-provider/providerConfigRuntime.js";
import { createProviderRuntimeFromConfigRuntime } from "../../packages/services/src/model-provider/providerRuntime.js";
import type { DiscoveryRequest } from "../../packages/services/src/model-provider/discovery/contract.js";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Run in a disposable CI runner only");
const dir = await mkdtemp(join(tmpdir(), "zcode-model-discovery-"));
const personalFilePath = join(dir, "provider_config.json");
const modelId = "deepseek-discovery-fixture";
const retained = "deepseek-existing-manual";
const discoveredOnly = "deepseek-not-added";
const baseUrl = "https://api.deepseek.com/anthropic";
const gatewayUrl = "https://gateway.invalid/anthropic";
const savedKey = "synthetic-saved";
const draftKey = "synthetic-edit";
const gatewayKey = "synthetic-gateway";
const customUrl = "https://first.invalid/openai/v1";
const secondUrl = "https://second.invalid/v1";
const customSaved = crypto.randomUUID();
const customDraft = crypto.randomUUID();
const secondKey = crypto.randomUUID();
const customId = "vendor/Model-01:free";
const plainId = "model-a";
const manualId = "user/retained";
const skippedId = "vendor/not-selected";
let offline = false;
let calls = 0;
function open() {
  return createProviderRuntimeFromConfigRuntime({
    configRuntime: createProviderConfigRuntime({
      personalFilePath,
      zcodeBuiltinFilePath: resolve("config/provider/zcode-builtin.json"),
      zcodeBuiltinActiveFilePath: join(dir, "active.json"),
      personalPollingIntervalMs: false,
      watch: false,
    }),
    discoveryFetch: async (url, init) => {
      calls++;
      assert.equal(init?.method, "GET");
      const headers = new Headers(init?.headers);
      assert.deepEqual([...headers.keys()].sort(), ["accept", "authorization"]);
      const auth = headers.get("authorization");
      if (url === `${customUrl}/models`) {
        assert.ok(auth === `Bearer ${customDraft}`);
        if (offline) return new Response(customDraft, { status: 503 });
        return Response.json({
          object: "list",
          data: [
            { id: plainId },
            { id: customId },
            { id: customId },
            { id: manualId, context_window: 4096, max_output_tokens: 256 },
            { id: skippedId },
          ],
        });
      }
      if (url === `${secondUrl}/models`) {
        assert.ok(auth === `Bearer ${secondKey}`);
        return Response.json({ data: [{ id: customId }, { id: "second-only" }] });
      }
      assert.equal(url, "https://api.deepseek.com/models");
      assert.ok(auth === `Bearer ${draftKey}`);
      return Response.json({
        data: [{ id: modelId }, { id: retained }, { id: discoveredOnly }, { id: modelId }],
      });
    },
  });
}
let runtime = open();

// 通过设置门面验证没有隐式保存或广播，不能只检查界面暂存的模型列表。
async function discoverReadOnly(input: Omit<DiscoveryRequest, "requestId">) {
  const service = runtime.providerSettings;
  const { revision } = await service.getView();
  const before = await readFile(personalFilePath, "utf8");
  let events = 0;
  const subscription = service.onDidChange(() => {
    events++;
  });
  try {
    const result = await service.discoverModels!({ ...input, requestId: crypto.randomUUID() });
    assert.equal((await service.getView()).revision, revision);
    assert.ok(
      (await readFile(personalFilePath, "utf8")) === before,
      "discovery changed personal config",
    );
    assert.equal(events, 0);
    return result;
  } finally {
    subscription.dispose();
  }
}

try {
  const service = runtime.providerSettings;
  const { providerId } = await service.createPersonalProvider({
    templateId: "deepseek",
    providerName: "Offline test",
    initialConfig: { access: { type: "api-key", apiKey: savedKey } },
  });
  const retainedConfig = {
    properties: {
      contextWindow: 246800,
      supportsToolCall: false,
      inputFormat: { supportsText: true, supportsImage: false },
    },
    optionSpecs: { maxOutputTokens: { max: 12000 } },
  };
  await service.addPersonalModel(providerId, retained, retainedConfig, true);
  const result = await discoverReadOnly({
    providerId,
    baseUrl,
    apiFormat: "anthropic-messages",
    apiKey: draftKey,
  });
  assert.ok(result.ok);
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    [modelId, retained, discoveredOnly],
  );
  assert.equal(calls, 1);
  const addedConfig = {
    properties: { contextWindow: 64000, inputFormat: { supportsImage: true } },
    optionSpecs: { maxOutputTokens: { max: 8000 } },
  };
  const added = await service.addPersonalModel(providerId, modelId, addedConfig, true);
  assert.ok(
    added.providers
      .find((item) => item.providerId === providerId)
      ?.models.some((item) => item.modelId === modelId && item.selectable),
  );
  await assert.rejects(service.addPersonalModel(providerId, retained, {}, true));
  // 保存的网关配置仍绑定原地址；把同一个 Key 指向官方端点时 Host 必须拒绝，且不能发请求。
  const { providerId: gatewayId } = await service.createPersonalProvider({
    templateId: "deepseek",
    providerName: "Offline gateway",
    initialConfig: {
      api: { type: "anthropic-messages", baseUrl: gatewayUrl },
      access: { type: "api-key", apiKey: gatewayKey },
    },
  });
  const callsBeforeBlocked = calls;
  const blocked = await discoverReadOnly({
    providerId: gatewayId,
    baseUrl,
    keyScope: baseUrl,
    apiFormat: "anthropic-messages",
    apiKey: gatewayKey,
  });
  assert.deepEqual(blocked, { ok: false, code: "unsupported" });
  assert.equal(
    calls,
    callsBeforeBlocked,
    "saved gateway key must not be reused for the official endpoint",
  );
  // 真实“新供应商”：先只创建个人实例，地址、格式和 Key 尚未进入设置。
  const created = await service.createPersonalProvider({ providerName: "Offline first" });
  const firstId = created.providerId;
  const empty = created.view.providers.find((item) => item.providerId === firstId);
  assert.ok(empty && !empty.templateId && !empty.executable && !empty.models.length);
  assert.equal(empty.effectiveConfig.group, "standard-personal");
  assert.equal(empty.effectiveConfig.access?.type, "api-key");
  const draft = {
    providerId: firstId,
    baseUrl: customUrl,
    apiFormat: "openai-responses",
    apiKey: customDraft,
  };
  assert.deepEqual(await discoverReadOnly(draft), { ok: false, code: "unsupported" });
  assert.equal(calls, 1);
  const firstList = await discoverReadOnly({ ...draft, keyScope: customUrl });
  assert.ok(firstList.ok);
  assert.deepEqual(
    firstList.entries.map((item) => item.id),
    [plainId, customId, manualId, skippedId],
  );
  assert.equal(calls, 2);
  assert.ok(
    !(await runtime.modelSelection.getView()).providers.some((item) => item.providerId === firstId),
  );

  // 连接保存、手动覆盖和添加成员是独立命令，模拟目录不能靠暗中保存草稿获得准入。
  await service.savePersonalProviderOverlay(firstId, {
    api: { type: "openai-responses", baseUrl: customUrl },
    access: { type: "api-key", apiKey: customSaved },
  });
  const manual = {
    properties: {
      contextWindow: 246800,
      supportsJsonSchemaOutput: false,
      supportsNativeWebSearch: false,
      supportsMidConversationSystem: true,
      inputFormat: { supportsImage: true, supportsVideo: false, supportsPdf: false },
    },
    optionSpecs: {
      reasoningLevel: { values: ["disabled", "enabled"], map: "{}" },
      maxOutputTokens: { max: 12000 },
    },
  };
  await service.addPersonalModel(firstId, manualId, manual, false);
  const refresh = await discoverReadOnly(draft);
  assert.deepEqual(refresh, firstList);
  assert.equal(calls, 3);
  await assert.rejects(service.addPersonalModel(firstId, manualId, {}, true));
  for (const id of [customId, plainId]) {
    const entry = firstList.entries.find((candidate) => candidate.id === id);
    assert.ok(entry && entry.compatibility === "unknown");
    const updated = await service.addPersonalModel(firstId, entry.id, {}, true);
    const added = updated.providers
      .find((item) => item.providerId === firstId)
      ?.models.find((item) => item.modelId === id);
    assert.ok(added?.selectable && added.useRecommendedConfig);
    assert.deepEqual(added.personalExactConfig, { enabled: true });
    assert.ok(added.effectiveConfig.properties?.contextWindow);
  }
  await assert.rejects(service.addPersonalModel(firstId, customId, {}, true));

  // 第二实例同名成员只在自己的地址使用自己的 Key；未选中的列表行不得出现在重启配置里。
  const { providerId: secondId } = await service.createPersonalProvider({
    providerName: "Offline second",
    initialConfig: {
      api: { type: "openai-chat-completions", baseUrl: secondUrl },
      access: { type: "api-key", apiKey: secondKey },
    },
  });
  const second = await discoverReadOnly({
    providerId: secondId,
    baseUrl: secondUrl,
    apiFormat: "openai-chat-completions",
    apiKey: secondKey,
  });
  assert.ok(second.ok);
  assert.deepEqual(
    second.entries.map((entry) => entry.id),
    [customId, "second-only"],
  );
  await service.addPersonalModel(secondId, customId, addedConfig, true);
  assert.equal(calls, 4);
  offline = true;
  assert.deepEqual(await discoverReadOnly(draft), { ok: false, code: "server" });
  assert.equal(calls, 5);
  const beforeRestart = await runtime.modelSelection.getView();
  assert.deepEqual(
    beforeRestart.providers
      .find((item) => item.providerId === firstId)
      ?.models.map((item) => item.modelId),
    [manualId, customId, plainId],
  );
  runtime.dispose();
  runtime = open();
  const after = await runtime.providerSettings.getView();
  const reopened = after.providers.find((item) => item.providerId === providerId);
  assert.ok(reopened);
  assert.equal(reopened.effectiveConfig.api?.baseUrl, baseUrl);
  assert.equal(reopened.effectiveConfig.api?.type, "anthropic-messages");
  const retainedModel = reopened.models.find((item) => item.modelId === retained);
  assert.ok(retainedModel?.selectable);
  assert.deepEqual(retainedModel?.personalExactConfig?.properties, retainedConfig.properties);
  assert.deepEqual(retainedModel?.personalExactConfig?.optionSpecs, retainedConfig.optionSpecs);
  const addedModel = reopened.models.find((item) => item.modelId === modelId);
  assert.ok(addedModel?.selectable);
  assert.deepEqual(addedModel?.personalExactConfig?.properties, addedConfig.properties);
  assert.deepEqual(addedModel?.personalExactConfig?.optionSpecs, addedConfig.optionSpecs);
  assert.ok(
    !reopened.models.some((item) => item.modelId === discoveredOnly),
    "unselected candidates must not be persisted",
  );
  const persisted = await readFile(personalFilePath, "utf8");
  assert.ok(
    ![draftKey, customDraft, skippedId, "second-only"].some((value) => persisted.includes(value)),
  );
  const first = after.providers.find((item) => item.providerId === firstId);
  assert.ok(first && !first.templateId);
  assert.equal(first.effectiveConfig.api?.baseUrl, customUrl);
  assert.equal(first.effectiveConfig.api?.type, "openai-responses");
  assert.ok(
    first.effectiveConfig.access?.type === "api-key" &&
      first.effectiveConfig.access.apiKey === customSaved,
  );
  assert.deepEqual(
    first.models.map((item) => item.modelId),
    [manualId, customId, plainId],
  );
  const existing = first.models.find((item) => item.modelId === manualId);
  assert.equal(existing?.useRecommendedConfig, false);
  assert.deepEqual(existing?.personalExactConfig, { ...manual, enabled: true });
  assert.deepEqual(first.models.find((item) => item.modelId === customId)?.personalExactConfig, {
    enabled: true,
  });
  const peer = after.providers.find((item) => item.providerId === secondId);
  assert.ok(
    peer?.effectiveConfig.access?.type === "api-key" &&
      peer.effectiveConfig.access.apiKey === secondKey,
  );
  assert.equal(peer.effectiveConfig.api?.baseUrl, secondUrl);
  assert.deepEqual(
    peer.models.map((item) => item.modelId),
    [customId],
  );
  assert.deepEqual(peer.models[0].personalExactConfig?.properties, addedConfig.properties);
  const selection = await runtime.modelSelection.getView();
  for (const id of [firstId, secondId]) {
    const selectedIds = selection.providers
      .find((item) => item.providerId === id)
      ?.models.map((item) => item.modelId);
    assert.deepEqual(selectedIds, id === firstId ? [manualId, customId, plainId] : [customId]);
  }
  const selected = selection.providers.find((item) => item.providerId === providerId)?.models;
  assert.equal(selected?.filter((item) => item.modelId === modelId).length, 1);
  assert.equal(selected?.filter((item) => item.modelId === retained).length, 1);
  assert.equal(calls, 5, "reopening must not query the provider");
  console.info(
    "Discovery: explicit add, duplicate rejection, manual config retention and restart selection passed",
  );
} finally {
  runtime.dispose();
}
