// Isolated integration scenario for the actual Host facade, registry and config repository.
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createProviderConfigRuntime } from "../../packages/services/src/model-provider/providerConfigRuntime.js";
import { createProviderRuntimeFromConfigRuntime } from "../../packages/services/src/model-provider/providerRuntime.js";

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
      assert.equal(url, "https://api.deepseek.com/models");
      assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${draftKey}`);
      return Response.json({
        data: [{ id: modelId }, { id: retained }, { id: discoveredOnly }, { id: modelId }],
      });
    },
  });
}
let runtime = open();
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
  const before = await readFile(personalFilePath, "utf8");
  const request = {
    providerId,
    baseUrl,
    apiFormat: "anthropic-messages",
    apiKey: draftKey,
    requestId: crypto.randomUUID(),
  };
  const result = await service.discoverModels!(request);
  assert.ok(result.ok);
  assert.deepEqual(
    result.entries.map((entry) => entry.id),
    [modelId, retained, discoveredOnly],
  );
  assert.equal(
    await readFile(personalFilePath, "utf8"),
    before,
    "read-only discovery wrote config",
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
  const blocked = await service.discoverModels!({
    providerId: gatewayId,
    baseUrl,
    apiFormat: "anthropic-messages",
    apiKey: gatewayKey,
    requestId: crypto.randomUUID(),
  });
  assert.deepEqual(blocked, { ok: false, code: "unsupported" });
  assert.equal(
    calls,
    callsBeforeBlocked,
    "saved gateway key must not be reused for the official endpoint",
  );
  runtime.dispose();
  runtime = open();
  const reopened = (await runtime.providerSettings.getView()).providers.find(
    (item) => item.providerId === providerId,
  );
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
  assert.ok(!(await readFile(personalFilePath, "utf8")).includes(request.apiKey));
  const selection = await runtime.modelSelection.getView();
  const selected = selection.providers.find((item) => item.providerId === providerId)?.models;
  assert.equal(selected?.filter((item) => item.modelId === modelId).length, 1);
  assert.equal(selected?.filter((item) => item.modelId === retained).length, 1);
  assert.equal(calls, 1, "reopening must not query the provider");
  console.info(
    "Discovery: explicit add, duplicate rejection, manual config retention and restart selection passed",
  );
} finally {
  runtime.dispose();
}
