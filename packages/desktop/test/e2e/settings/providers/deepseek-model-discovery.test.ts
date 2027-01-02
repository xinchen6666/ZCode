import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Key } from "webdriverio";
import {
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_MODEL_PROVIDER_ADD_MODEL_BUTTON,
  TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON,
  TID_MODEL_PROVIDER_API_FORMAT_ITEM,
  TID_MODEL_PROVIDER_API_FORMAT_TRIGGER,
  TID_MODEL_PROVIDER_API_KEY_INPUT,
  TID_MODEL_PROVIDER_BASE_URL_INPUT,
  TID_MODEL_PROVIDER_NAV_ITEM,
  TID_MODEL_PROVIDER_TEMPLATE_ITEM,
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@zcode/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  clickTestIdByWebDriver,
  getE2EAppDataPaths,
  readModelProviders,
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
import { saveProviderModelMetadataDialog } from "#e2e/helpers/provider-model-metadata-dialog";
import {
  startE2ENetworkCaptureProxy,
  type E2ENetworkCaptureArtifact,
  type E2ENetworkCaptureProxy,
  type E2ENetworkCaptureResponseMock,
} from "#e2e/helpers/network-capture-proxy";

const button = () => $('[data-testid="provider-discover-models"]');
const dialog = () => $('[data-testid="provider-discovery-dialog"]');
const keyInput = () => $(`[data-testid="${TID_MODEL_PROVIDER_API_KEY_INPUT}"]`);
const modelRow = (id: string) => $(`[data-model-provider-model-id="${id}"]`);
const candidate = (id: string) => $(`[data-discovered-model="${id}"]`);

async function startCatalogProxy(name: string, responseMocks: E2ENetworkCaptureResponseMock[]) {
  const root = join(getE2EAppDataPaths().workspace, ".zcode-e2e", name);
  const artifacts = join(
    process.env.ZCODE_E2E_ARTIFACT_DIR || join(process.cwd(), ".e2e-artifacts"),
    name,
  );
  await mkdir(root, { recursive: true });
  await mkdir(artifacts, { recursive: true });
  return startE2ENetworkCaptureProxy({
    artifactPath: join(artifacts, "network.json"),
    caDir: join(root, "ca"),
    responseMocks,
    rejectUnmatched: true,
  });
}

// Host 有独立的 5 秒总截止；WebDriver 的默认 5 秒无法区分网络超时与 UI 尚未完成渲染。
// 只等这次点击的终态，不发第二次请求，也不把表单或异常原文带入报告。
async function waitForCatalog(proxy: E2ENetworkCaptureProxy, host: string, modelId: string) {
  let state = "opening";
  try {
    await browser.waitUntil(
      async () => {
        state = await browser.execute((expected) => {
          const root = document.querySelector('[data-testid="provider-discovery-dialog"]');
          if (!root) return "closed";
          const alert = root.querySelector('[role="alert"]');
          if (alert) {
            const text = alert.textContent ?? "";
            if (/timeout|timed out|超时/i.test(text)) return "timeout";
            if (/auth|API key|密钥/i.test(text)) return "auth-or-admission";
            return "request-error";
          }
          if (root.querySelector('[role="status"]')) return "loading-or-empty";
          return Array.from(root.querySelectorAll<HTMLElement>("[data-discovered-model]")).some(
            (row) => row.dataset.discoveredModel === expected,
          )
            ? "ready"
            : "missing-model";
        }, modelId);
        return !["opening", "closed", "loading-or-empty"].includes(state);
      },
      { timeout: 12_000, timeoutMsg: "No terminal state for catalog request" },
    );
  } catch {
    throw new Error(`Discovery UI stalled: ${state}; captured=${proxy.requestCount(host)}`);
  }
  if (state !== "ready" || proxy.requestCount(host) !== 1) {
    throw new Error(`Discovery failed: ${state}; captured=${proxy.requestCount(host)}`);
  }
  await candidate(modelId).waitForDisplayed();
}

async function configureProxy(proxy: E2ENetworkCaptureProxy) {
  await seedSettings({
    httpProxy: proxy.proxyUrl,
    httpProxyNoProxy: "localhost,127.0.0.1,::1",
    httpProxyCaCertPath: proxy.caCertPath,
  });
}

async function checkCatalogEvidence(
  proxy: E2ENetworkCaptureProxy,
  expected: { host: string; path: string }[],
  keys: string[],
) {
  // stop 已排空抓包写队列；校验脱敏证据时不要把请求记录或认证原文放进断言差异。
  const raw = await readFile(proxy.artifactPath, "utf8");
  expect(keys.some((key) => raw.includes(key))).toBe(false);
  const { records } = JSON.parse(raw) as E2ENetworkCaptureArtifact;
  const catalogs = records.filter(
    (record) =>
      expected.some((item) => item.host === record.host) || record.path.endsWith("/models"),
  );
  expect(catalogs.length).toBe(expected.length);
  for (const [index, { host, path }] of expected.entries()) {
    const record = catalogs[index];
    expect(record?.host === host && record.path === path).toBe(true);
    expect(record?.method).toBe("GET");
    expect(record?.protocol).toBe("https");
    expect(record?.statusCode).toBe(200);
    expect(record?.requestBodyBytes).toBe(0);
    expect(record?.requestHeaders.authorization === "[redacted]").toBe(true);
  }
}

async function openSettings() {
  await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON);
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "modelProvider"));
}

async function addResponsesProvider(host: string, key: string) {
  const before = new Set((await readModelProviders()).map((item) => item.id));
  await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON);
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_TEMPLATE_ITEM, "custom"));
  const created = async () => (await readModelProviders()).find((item) => !before.has(item.id));
  await browser.waitUntil(async () => Boolean(await created()), {
    timeout: 15_000,
    timeoutMsg: "未通过无模板入口创建个人供应商",
  });
  const provider = await created();
  if (!provider) throw new Error("缺少刚创建的供应商");
  await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${provider.id}`));
  const address = $(`[data-testid="${TID_MODEL_PROVIDER_BASE_URL_INPUT}"]`);
  await address.waitForDisplayed();
  await button().waitForDisplayed();
  expect(await address.getValue()).toBe("");
  expect((await keyInput().getValue()).length).toBe(0);
  expect(await button().isEnabled()).toBe(false);
  expect(await $(`[data-testid="${TID_MODEL_PROVIDER_ADD_MODEL_BUTTON}"]`).isEnabled()).toBe(true);
  expect(
    await browser.execute((manualId) => {
      const manual = document.querySelector(`[data-testid="${manualId}"]`);
      const header = manual?.parentElement;
      const discover = header?.querySelector('[data-testid="provider-discover-models"]');
      return Boolean(
        header &&
        manual &&
        discover &&
        discover.compareDocumentPosition(manual) & Node.DOCUMENT_POSITION_FOLLOWING &&
        getComputedStyle(header).marginBottom === "4px",
      );
    }, TID_MODEL_PROVIDER_ADD_MODEL_BUTTON),
  ).toBe(true);
  const baseURL = `https://${host}/v1`;
  await address.setValue(baseURL);
  // 地址失焦的保存可能关闭刚打开的菜单。等待地址落盘，再选协议；Key 不预先提交。
  await browser.keys("Tab");
  await browser.waitUntil(async () => (await created())?.endpoints.baseURL === baseURL, {
    timeout: 15_000,
    timeoutMsg: "新供应商未保存接口地址",
  });
  await clickTestIdByWebDriver(TID_MODEL_PROVIDER_API_FORMAT_TRIGGER);
  await clickTestIdByWebDriver(testId(TID_MODEL_PROVIDER_API_FORMAT_ITEM, "openai-responses"));
  await browser.waitUntil(async () => (await created())?.apiFormat === "openai-responses", {
    timeout: 15_000,
    timeoutMsg: "新供应商未选择 Responses",
  });
  expect(await button().isEnabled()).toBe(false);
  await keyInput().setValue(key);
  await button().waitForEnabled();
  return provider;
}

describe("R4: personal provider model discovery", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("does not reuse a gateway key, discovers with the draft key and keeps manual add available", async function () {
    this.timeout(150_000);
    const id = "personal-discovery-a";
    const paths = getE2EAppDataPaths();
    await prepareV4ConversationE2E({ skipProvider: true });
    const officialKey = "fixture-official";
    const catalog: E2ENetworkCaptureResponseMock = {
      host: "api.deepseek.com",
      method: "GET",
      path: "/models",
      expectedBearer: officialKey,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        data: [
          { id: "discovered-e2e-model", name: "Discovered E2E", context_window: 64000 },
          { id: "retained-custom", name: "Retained custom" },
        ],
      }),
    };
    const proxy = await startCatalogProxy("deepseek-discovery", [catalog]);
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
          await configureProxy(proxy);
        },
      });
      await openSettings();
      await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${id}`));
      await button().waitForDisplayed();
      // 网关本身允许发现；更换到官方地址时仍不能沿用原网关的 Key。
      expect(await button().isEnabled()).toBe(true);
      expect(await $(`[data-testid="${TID_MODEL_PROVIDER_ADD_MODEL_BUTTON}"]`).isEnabled()).toBe(
        true,
      );
      await $(`[data-testid="${TID_MODEL_PROVIDER_BASE_URL_INPUT}"]`).setValue(
        "https://api.deepseek.com/anthropic",
      );
      expect(await button().isEnabled()).toBe(false);
      // WDIO setValue 会先 clear 并失焦；用一次真实的选中替换，不能让中间空值先触发保存。
      await keyInput().click();
      await browser.keys([process.platform === "darwin" ? Key.Command : Key.Control, "a"]);
      await keyInput().addValue(officialKey);
      expect((await keyInput().getValue()) === officialKey).toBe(true);
      await button().waitForEnabled();
      expect(await dialog().isExisting()).toBe(false);
      expect(await modelRow("retained-custom").isExisting()).toBe(true);
      expect(proxy.requestCount("gateway.invalid")).toBe(0);
      expect(proxy.requestCount("api.deepseek.com")).toBe(0);
      await button().click();
      await dialog().waitForDisplayed();
      await waitForCatalog(proxy, "api.deepseek.com", "discovered-e2e-model");
      expect(await $('[data-discovered-model="retained-custom"]').isExisting()).toBe(true);
      expect(
        await $('[data-discovered-model="retained-custom"] [role="checkbox"]').isEnabled(),
      ).toBe(false);
      await $('[data-discovered-model="discovered-e2e-model"] [role="checkbox"]').click();
      await $('[data-testid="discovery-add"]').click();
      await dialog().waitForExist({ reverse: true });
      await modelRow("discovered-e2e-model").waitForExist();
      await clickTestIdByDom(TID_MODEL_PROVIDER_ADD_MODEL_BUTTON);
      const manual = $('[data-model-identity-row="true"] input');
      await manual.waitForDisplayed();
      await manual.setValue("manual-e2e-model");
      await saveProviderModelMetadataDialog("manual-e2e-model");
      await modelRow("manual-e2e-model").waitForExist();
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
      await modelRow("manual-e2e-model").waitForExist();
      // 重启后从对话工具栏选择实际个人成员，而不是只断言设置列表里的乐观状态。
      await restartIntoWorkspacePreservingProfile();
      await selectRegistryProviderModelById("discovered-e2e-model", {
        providerId: id,
        providerName: "Discovery fixture",
        includePlainModelFallback: false,
      });
      await waitForSelectedModel(id, "discovered-e2e-model");
      expect(proxy.requestCount("gateway.invalid")).toBe(0);
    } finally {
      await proxy.stop();
    }
    await checkCatalogEvidence(
      proxy,
      [{ host: "api.deepseek.com", path: "/models" }],
      ["fixture-gateway", officialKey],
    );
  });

  it("discovers and persists selected models on a new template-free Responses provider without sharing credentials", async function () {
    this.timeout(240_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    const firstHost = "first-catalog.invalid";
    const secondHost = "second-catalog.invalid";
    const firstKey = "synthetic-responses-first";
    const secondKey = "synthetic-responses-second";
    const plain = "model-a";
    const qualified = "vendor/model-b:free";
    const omitted = "not-selected";
    const path = "/v1/models";
    const proxy = await startCatalogProxy("responses-discovery", [
      {
        host: firstHost,
        method: "GET",
        path,
        expectedBearer: firstKey,
        body: JSON.stringify({
          object: "list",
          data: [{ id: plain }, { id: qualified }, { id: plain }, { id: omitted }],
        }),
      },
      {
        host: secondHost,
        method: "GET",
        path,
        expectedBearer: secondKey,
        body: JSON.stringify({ object: "list", data: [{ id: "second-only" }] }),
      },
    ]);
    try {
      // 不预置测试供应商或模型；只注入拦截代理，两个实例都从真实空白卡片创建。
      await restartIntoWorkspace({ afterElectronProcessExit: () => configureProxy(proxy) });
      await openSettings();
      const first = await addResponsesProvider(firstHost, firstKey);
      expect(proxy.requestCount(firstHost)).toBe(0);
      await button().click();
      await dialog().waitForDisplayed();
      await waitForCatalog(proxy, firstHost, qualified);
      expect(proxy.requestCount(firstHost)).toBe(1);
      expect((await dialog().getText()).includes(firstHost)).toBe(true);
      expect((await dialog().getText()).includes(first.name)).toBe(true);
      expect(await $$("[data-discovered-model]").length).toBe(3);
      await $('[data-testid="discovery-search"]').setValue("model-");
      await candidate(omitted).waitForExist({ reverse: true });
      await candidate(plain).$('[role="checkbox"]').click();
      const add = () => $('[data-testid="discovery-add"]');
      await add().waitForEnabled();
      await $('[data-testid="discovery-clear"]').click();
      expect(await add().isEnabled()).toBe(false);
      await $('[data-testid="discovery-select-all"]').click();
      for (const id of [plain, qualified]) {
        expect(await candidate(id).$('[role="checkbox"]').getAttribute("aria-checked")).toBe(
          "true",
        );
      }
      expect((await readModelProviders()).find((item) => item.id === first.id)?.models.length).toBe(
        0,
      );
      await add().click();
      await dialog().waitForExist({ reverse: true });
      for (const id of [plain, qualified]) await modelRow(id).waitForExist();
      expect(await modelRow(omitted).isExisting()).toBe(false);
      await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON);
      const select = async (id: string) => {
        await selectRegistryProviderModelById(id, {
          providerId: first.id,
          providerName: first.name,
          includePlainModelFallback: false,
        });
        await waitForSelectedModel(first.id, id);
        // 选中不代表合并菜单已经退出；子层可能先消费 Escape。下一次切换前等待真实关闭，
        // 否则再次点击触发器反而会收起仍展开的面板，导致所有候选同时消失。
        await browser.waitUntil(
          async () => {
            const trigger = $(`[data-testid="${TID_CHAT_MODEL_SELECT_TRIGGER}"]`);
            if ((await trigger.getAttribute("aria-expanded")) === "true") {
              await browser.keys("Escape");
              return false;
            }
            return !(await $('[data-testid="composer-model-panel"]').isExisting());
          },
          { timeout: 15_000, interval: 300, timeoutMsg: "连续切换前模型菜单未关闭" },
        );
        await waitForSelectedModel(first.id, id);
      };
      await select(qualified);
      await restartIntoWorkspacePreservingProfile();
      // 先切换到另一个已加模型，再切回含斜杠/冒号的完整 ID，排除仅靠 Recent 通过。
      await select(plain);
      await select(qualified);
      await openSettings();
      const second = await addResponsesProvider(secondHost, secondKey);
      expect(second.id).not.toBe(first.id);
      expect(proxy.requestCount(secondHost)).toBe(0);
      expect(await modelRow(plain).isExisting()).toBe(false);
      await button().click();
      await waitForCatalog(proxy, secondHost, "second-only");
      expect(await candidate(qualified).isExisting()).toBe(false);
      await candidate("second-only").$('[role="checkbox"]').click();
      await $('[data-testid="discovery-cancel"]').click();
      await dialog().waitForExist({ reverse: true });
      expect(await modelRow("second-only").isExisting()).toBe(false);
      await clickTestIdByDom(testId(TID_MODEL_PROVIDER_NAV_ITEM, `custom:${first.id}`));
      await modelRow(qualified).waitForExist();
      expect((await keyInput().getValue()) === firstKey).toBe(true);
      const saved = await readModelProviders();
      const savedFirst = saved.find((item) => item.id === first.id);
      const savedSecond = saved.find((item) => item.id === second.id);
      expect(savedFirst?.apiFormat).toBe("openai-responses");
      expect(savedFirst?.apiKey === firstKey && savedSecond?.apiKey === secondKey).toBe(true);
      expect(savedFirst?.models.map((model) => model.id)).toEqual([plain, qualified]);
      expect(savedSecond?.models.length).toBe(0);
      expect(proxy.requestCount("api.deepseek.com")).toBe(0);
    } finally {
      await proxy.stop();
    }
    await checkCatalogEvidence(
      proxy,
      [
        { host: firstHost, path },
        { host: secondHost, path },
      ],
      [firstKey, secondKey],
    );
  });
});
