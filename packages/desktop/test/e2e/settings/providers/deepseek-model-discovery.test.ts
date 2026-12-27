import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_MODEL_PROVIDER_ADD_MODEL_BUTTON,
  TID_MODEL_PROVIDER_API_KEY_INPUT,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import {
  restartIntoWorkspace,
  restartIntoWorkspacePreservingProfile,
  waitForSelectedModel,
} from "#e2e/helpers/model-provider-restart";
import { selectRegistryProviderModelById } from "#e2e/helpers/upstream-provider";
import { seedPersonalProviderConfig } from "#e2e/helpers/model-provider-restart-config";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import {
  DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY,
  startE2ENetworkCaptureProxy,
  type E2ENetworkCaptureResponseMock,
} from "#e2e/helpers/network-capture-proxy";

describe("R4: DeepSeek model discovery admission", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("does not reuse a gateway key, discovers with the draft key and keeps manual add available", async function () {
    this.timeout(150_000);
    const id = "personal-discovery-a";
    const paths = getE2EAppDataPaths();
    await prepareV4ConversationE2E({ skipProvider: true });
    const root = join(paths.workspace, ".zcode-e2e", "deepseek-discovery");
    await mkdir(root, { recursive: true });
    // afterSession 会清理隔离工作区，验收证据必须写到报告目录。
    const artifacts = join(
      process.env.ZCODE_E2E_ARTIFACT_DIR || join(process.cwd(), ".e2e-artifacts"),
      "deepseek-discovery",
    );
    await mkdir(artifacts, { recursive: true });
    const catalog: E2ENetworkCaptureResponseMock = {
      host: "api.deepseek.com",
      method: "GET",
      path: "/models",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: [
          { id: "discovered-e2e-model", name: "Discovered E2E", context_window: 64000 },
          { id: "retained-custom", name: "Retained custom" },
        ],
      }),
    };
    const proxy = await startE2ENetworkCaptureProxy({
      artifactPath: join(artifacts, "network.json"),
      caDir: join(root, "ca"),
      responseMocks: [catalog],
      rejectUnmatched: true,
    });
    try {
      await restartIntoWorkspace({
        afterElectronProcessExit: async () => {
          await seedPersonalProviderConfig(paths.configFile, {
            id,
            label: "Discovery fixture",
            templateId: "deepseek",
            apiFormat: "anthropic-messages",
            apiKey: "fixture-gateway",
            baseURL: "https://gateway.invalid/anthropic",
            models: [{ id: "retained-custom" }],
          });
          await seedPersonalProviderConfig(paths.configFile, {
            id: "personal-discovery-empty",
            label: "Empty credential",
            templateId: "deepseek",
            apiFormat: "anthropic-messages",
            apiKey: "",
            baseURL: "https://api.deepseek.com/anthropic",
            models: [],
          });
          await seedSettings({
            httpProxy: proxy.proxyUrl,
            httpProxyNoProxy: DEFAULT_E2E_NETWORK_CAPTURE_NO_PROXY,
            httpProxyCaCertPath: proxy.caCertPath,
          });
        },
      });
      await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"));
      await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${id}`));
      const button = () => $('[data-testid="provider-discover-models"]');
      await button().waitForDisplayed();
      expect(await button().isEnabled()).toBe(false);
      expect(await $(`[data-testid="${TID_MODEL_PROVIDER_ADD_MODEL_BUTTON}"]`).isEnabled()).toBe(
        true,
      );
      await $(`[data-testid="${TID_MODEL_PROVIDER_BASE_URL_INPUT}"]`).setValue(
        "https://api.deepseek.com/anthropic",
      );
      expect(await button().isEnabled()).toBe(false);
      await $(`[data-testid="${TID_MODEL_PROVIDER_API_KEY_INPUT}"]`).setValue("fixture-official");
      await button().waitForEnabled();
      expect(await $('[data-testid="provider-discovery-dialog"]').isExisting()).toBe(false);
      expect(await $('[data-model-provider-model-id="retained-custom"]').isExisting()).toBe(true);
      // 只有用户点击后才请求；Host 用当前草稿的新 Key 访问官方目录，经代理拦截，不会访问网关。
      await button().click();
      const dialog = $('[data-testid="provider-discovery-dialog"]');
      await dialog.waitForDisplayed();
      await $('[data-discovered-model="discovered-e2e-model"]').waitForDisplayed();
      expect(await $('[data-discovered-model="retained-custom"]').isExisting()).toBe(true);
      expect(
        await $('[data-discovered-model="retained-custom"] [role="checkbox"]').isEnabled(),
      ).toBe(false);
      await $('[data-discovered-model="discovered-e2e-model"] [role="checkbox"]').click();
      await $('[data-testid="discovery-add"]').click();
      await dialog.waitForExist({ reverse: true });
      await $('[data-model-provider-model-id="discovered-e2e-model"]').waitForExist();
      await clickTestIdByDom(
        testId(TID_MODEL_PROVIDER_NAV_ITEM, "custom:personal-discovery-empty"),
      );
      const input = $(`[data-testid="${TID_MODEL_PROVIDER_API_KEY_INPUT}"]`);
      await input.waitForDisplayed();
      expect((await input.getValue()).length).toBe(0);
      expect(await button().isEnabled()).toBe(false);
      await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${id}`));
      await button().waitForEnabled();
      await $('[data-model-provider-model-id="discovered-e2e-model"]').waitForExist();
      let artifact: { records: Array<Record<string, unknown>> } = { records: [] };
      await browser.waitUntil(
        async () => {
          try {
            artifact = JSON.parse(await readFile(join(artifacts, "network.json"), "utf8"));
            return artifact.records.some(
              (record) => record.host === "api.deepseek.com" && record.path === "/models",
            );
          } catch {
            return false;
          }
        },
        { timeout: 15_000, timeoutMsg: "discovery request was not captured by the proxy" },
      );
      const discoveryRecords = artifact.records.filter(
        (record) => record.host === "api.deepseek.com" && record.path === "/models",
      );
      expect(discoveryRecords).toHaveLength(1);
      expect(discoveryRecords[0]?.method).toBe("GET");
      expect(discoveryRecords[0]?.statusCode).toBe(200);
      // 代理会脱敏 Authorization，但仍能证明请求携带了认证头而不是匿名访问。
      expect(
        (discoveryRecords[0]?.requestHeaders as Record<string, string> | undefined)?.authorization,
      ).toBe("[redacted]");
      expect(artifact.records.some((record) => record.host === "gateway.invalid")).toBe(false);
      // 避免断言失败时直接输出网络记录或认证值。
      expect(/fixture-(gateway|official)/.test(JSON.stringify(artifact))).toBe(false);
      // 重启后从对话工具栏选择实际个人成员，而不是只断言设置列表里的乐观状态。
      await restartIntoWorkspacePreservingProfile();
      await selectRegistryProviderModelById("discovered-e2e-model", {
        providerId: id,
        providerName: "Discovery fixture",
        includePlainModelFallback: false,
      });
      await waitForSelectedModel(id, "discovered-e2e-model");
    } finally {
      await proxy.stop();
    }
  });
});
