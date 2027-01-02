import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/deepseek-discovery.fixture.tsx";
let server;
let browser;
before(async () => {
  server = await createServer({
    root,
    configFile: false,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "deepseek-model-discovery-fixture",
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/discovery?")) return next();
            res.setHeader("Content-Type", "text/html");
            res.end(
              await vite.transformIndexHtml(
                req.url,
                `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
              ),
            );
          });
        },
      },
    ],
    resolve: {
      alias: { "@": fileURLToPath(new URL("../../src", import.meta.url)).replaceAll("\\", "/") },
    },
    optimizeDeps: {
      entries: [entry.slice(1)],
      // 公共 provider 包和输入控件引入的依赖在首屏加载前完成优化，防止冷启动重载。
      include: ["zod", "class-variance-authority", "clsx", "tailwind-merge"],
    },
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE_PATH });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

test(
  "keyboard, English fallback and invalidation when the credential changes",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    const origin = server.resolvedUrls.local[0];
    let reads = 0;
    let writes = 0;
    const late = Promise.withResolvers();
    const started = Promise.withResolvers();
    try {
      await page.route("**/*", async (route) => {
        const url = route.request().url();
        if (!url.startsWith(origin)) return route.abort();
        if (url.endsWith("/fake/save")) {
          writes++;
          return route.abort();
        }
        if (url.endsWith("/fake/cancel")) return route.fulfill({ json: {} });
        if (!url.endsWith("/fake/list")) return route.continue();
        const number = ++reads;
        if (number === 3) {
          started.resolve();
          await late.promise;
        }
        const entries =
          number === 1
            ? []
            : [
                {
                  id: number === 3 ? "late-account" : "previous-account",
                  compatibility: "unknown",
                },
              ];
        return route.fulfill({ json: { ok: true, entries } });
      });
      await page.goto(`${origin}discovery?locale=ja-JP&late&official`);
      const key = page.getByLabel("Synthetic key");
      const trigger = page.getByTestId("provider-discover-models");
      const dialog = page.getByTestId("provider-discovery-dialog");
      await key.fill("synthetic-current");
      assert.equal((await trigger.innerText()).trim(), "Get models");
      await trigger.press("Enter");
      await dialog.getByText(/No models were returned/).waitFor();
      assert.match(await dialog.innerText(), /api\.deepseek\.com/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await trigger.press("Enter");
      await dialog.getByRole("checkbox", { name: "previous-account" }).waitFor();
      await page.getByTestId("discovery-refresh").click();
      await started.promise;
      // 模拟弹窗未关闭时外部配置更新。不要依赖点击被 aria-hidden 的背景输入框。
      await key.evaluate((input) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
          input,
          "synthetic-replaced",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await dialog.waitFor({ state: "hidden" });
      late.resolve();
      await page.locator('html[data-last-reply="late-account"]').waitFor({ state: "attached" });
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      assert.equal(await dialog.count(), 0);
      assert.equal(reads, 3);
      assert.equal(writes, 0);
      assert.equal(await page.getByTestId("saved").innerText(), "preexisting");
    } finally {
      late.resolve();
      await page.close();
    }
  },
);

for (const [locale, width] of [
  ["zh-CN", 390],
  ["en-US", 1190],
]) {
  test(
    `discovery scope, cancellation, stale results and partial save ${locale}`,
    { timeout: 90000 },
    async () => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const origin = server.resolvedUrls.local[0];
      const saves = [];
      const listRequestIds = [];
      const cancelRequestIds = [];
      const abortedRequestIds = [];
      let reads = 0;
      const delayed = Promise.withResolvers();
      const started = Promise.withResolvers();
      const cancelled = Promise.withResolvers();
      const aborted = Promise.withResolvers();
      const listing = {
        ok: true,
        entries: [
          { id: "preexisting", compatibility: "supported" },
          { id: "incompatible", compatibility: "unsupported" },
          {
            id: "new",
            name: "<b>Plain text</b>",
            compatibility: "supported",
            contextWindow: 64000,
            maxOutputTokens: 8000,
            imageInput: true,
            textInput: true,
            textOutput: true,
            effort: ["medium", "high"],
          },
          { id: "id-only", compatibility: "unknown" },
          {
            id: "vendor/name:free",
            name: "Long".repeat(28),
            compatibility: "unknown",
            contextWindow: 32000,
          },
        ],
      };
      try {
        await page.route("**/*", async (route) => {
          const url = route.request().url();
          if (!url.startsWith(origin)) return route.abort();
          const path = new URL(url).pathname;
          if (path === "/fake/cancel") {
            cancelRequestIds.push(route.request().postDataJSON().requestId);
            cancelled.resolve();
            return route.fulfill({ json: {} });
          }
          if (path === "/fake/aborted") {
            abortedRequestIds.push(route.request().postDataJSON().requestId);
            aborted.resolve();
            return route.fulfill({ json: {} });
          }
          if (path === "/fake/save") {
            saves.push(route.request().postDataJSON());
            return route.fulfill({ status: saves.length === 2 ? 409 : 200, json: {} });
          }
          if (path !== "/fake/list") return route.continue();
          reads++;
          listRequestIds.push(route.request().headers()["x-request-id"]);
          if (reads === 1) {
            started.resolve();
            await delayed.promise;
            try {
              return await route.fulfill({
                json: { ok: true, entries: [{ id: "late", compatibility: "unknown" }] },
              });
            } catch {
              // 取消后首个请求已中止，迟到响应不能再被兑现。
              return;
            }
          }
          return route.fulfill({ json: reads === 3 ? { ok: false, code: "rate" } : listing });
        });
        await page.goto(`${origin}discovery?locale=${locale}`);
        const trigger = page.getByTestId("provider-discover-models");
        const dialog = page.getByTestId("provider-discovery-dialog");
        const add = page.getByTestId("discovery-add");
        await trigger.waitFor();
        assert.equal(
          (await trigger.innerText()).trim(),
          locale === "zh-CN" ? "获取模型" : "Get models",
        );
        assert.ok(await trigger.isDisabled());
        await page.getByLabel("Synthetic key").fill("synthetic-current");
        assert.ok(await trigger.isEnabled());
        assert.match(await page.locator("body").innerText(), /catalog\.invalid/);
        assert.equal(reads, 0);
        await trigger.click();
        await started.promise;
        await page.getByTestId("discovery-cancel").click();
        await cancelled.promise;
        await aborted.promise;
        // 取消必须真正中止在途请求，并且取消/中止针对的是同一个 requestId。
        assert.equal(listRequestIds[0], cancelRequestIds[0]);
        assert.equal(abortedRequestIds[0], cancelRequestIds[0]);
        await trigger.click();
        await page.getByRole("checkbox", { name: "new", exact: true }).waitFor();
        delayed.resolve();
        const box = (name) => dialog.getByRole("checkbox", { name, exact: true });
        assert.ok(await box("preexisting").isDisabled());
        assert.ok(await box("incompatible").isDisabled());
        const content = await dialog.innerText();
        assert.match(content, /Test catalog/);
        assert.match(content, locale === "zh-CN" ? /共 5 个模型/ : /5 models/);
        assert.match(content, /catalog\.invalid/);
        assert.match(content, /Responses/);
        assert.doesNotMatch(content, /synthetic-current|settings\.discovery|DeepSeek|Messages/);
        assert.ok(content.includes("<b>Plain text</b>"));
        assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
        const search = dialog.getByTestId("discovery-search");
        const selectAll = dialog.getByTestId("discovery-select-all");
        await search.fill("PLAIN text");
        assert.equal(await dialog.getByRole("checkbox").count(), 1);
        await box("new").press("Space");
        await search.fill("VENDOR/");
        await selectAll.click();
        assert.match(await add.innerText(), /2/);
        await search.fill("no-match");
        assert.equal(await dialog.getByRole("checkbox").count(), 0);
        assert.ok(await selectAll.isDisabled());
        await dialog.getByTestId("discovery-clear").click();
        assert.ok(await add.isDisabled());
        await search.fill("");
        assert.equal(await box("new").getAttribute("aria-checked"), "false");
        assert.equal(await box("vendor/name:free").getAttribute("aria-checked"), "false");
        await selectAll.click();
        assert.match(await add.innerText(), /3/);
        await page.getByTestId("discovery-refresh").click();
        await dialog.getByRole("alert").waitFor();
        assert.ok(await add.isDisabled());
        assert.ok(await box("new").isVisible());
        assert.ok(await box("new").isDisabled());
        assert.match(
          await dialog.getByRole("alert").innerText(),
          locale === "zh-CN" ? /频繁/ : /rate limit/i,
        );
        assert.equal(await box("late").count(), 0);
        assert.equal(saves.length, 0);
        await page.getByTestId("discovery-refresh").click();
        await dialog.getByRole("alert").waitFor({ state: "hidden" });
        await dialog
          .locator('[data-discovered-model="new"] [aria-checked="false"]:enabled')
          .waitFor();
        assert.ok(await add.isDisabled());
        await selectAll.click();
        // 筛选不能丢失隐藏选择，失败后要重新看到该模型和逐项重试提示。
        await search.fill("vendor/");
        await add.click();
        await dialog.getByRole("alert").waitFor();
        assert.ok(!(await dialog.innerText()).includes("synthetic-private-error"));
        assert.ok(await box("new").isDisabled());
        assert.ok(await box("vendor/name:free").isDisabled());
        assert.match(
          await dialog.locator('[data-discovered-model="id-only"]').innerText(),
          locale === "zh-CN" ? /失败/ : /failed/i,
        );
        assert.match(await add.innerText(), locale === "zh-CN" ? /重试/ : /retry/i);
        assert.equal(await box("id-only").getAttribute("aria-checked"), "true");
        await add.click();
        await dialog.waitFor({ state: "hidden" });
        assert.deepEqual(
          saves.map(({ id }) => id),
          ["new", "id-only", "vendor/name:free", "id-only"],
        );
        assert.deepEqual(saves[0].config, {
          properties: {
            contextWindow: 64000,
            inputFormat: { supportsImage: true, supportsText: true },
            outputFormat: { supportsText: true },
          },
          optionSpecs: { maxOutputTokens: { max: 8000 } },
        });
        assert.deepEqual(saves[1].config, {});
        assert.deepEqual(saves[2].config, { properties: { contextWindow: 32000 } });
        assert.deepEqual(saves[3].config, {});
        assert.equal(
          await page.getByTestId("saved").innerText(),
          "preexisting,new,vendor/name:free,id-only",
        );
      } finally {
        delayed.resolve();
        await page.close();
      }
    },
  );
}

test(
  "invalid drafts, missing endpoints and older Hosts preserve manual fallback",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const origin = server.resolvedUrls.local[0];
    let reads = 0;
    try {
      await page.route("**/*", (route) => {
        const url = route.request().url();
        if (!url.startsWith(origin)) return route.abort();
        if (url.endsWith("/fake/list")) {
          reads++;
          return route.fulfill({ json: { ok: false, code: "missing" } });
        }
        return route.continue();
      });
      const trigger = page.getByTestId("provider-discover-models");
      const dialog = page.getByTestId("provider-discovery-dialog");
      const key = page.getByLabel("Synthetic key");
      const base = page.getByLabel("Synthetic base");
      const format = page.getByLabel("Synthetic format");
      await page.goto(`${origin}discovery?locale=zh-CN`);
      await key.fill("synthetic-current");
      const previous = await base.inputValue();
      for (const invalid of ["", "http://catalog.invalid", "https://catalog.invalid/?key=unsafe"]) {
        await base.fill(invalid);
        assert.ok(await trigger.isDisabled());
        assert.doesNotMatch(await page.locator("body").innerText(), /unsafe|synthetic-current/);
      }
      await base.fill(previous);
      await format.fill("google-interactions");
      assert.ok(await trigger.isDisabled());
      await format.fill("openai-chat-completions");
      assert.ok(await trigger.isEnabled());
      await format.fill("anthropic-messages");
      assert.ok(await trigger.isEnabled());
      await format.fill("openai-responses");
      assert.equal(reads, 0);
      await trigger.click();
      await dialog.getByRole("alert").waitFor();
      assert.match(await dialog.getByRole("alert").innerText(), /\/v1/);
      await page.getByTestId("discovery-cancel").click();
      await page.goto(`${origin}discovery?locale=zh-CN&legacy`);
      await key.fill("synthetic-current");
      await trigger.click();
      await dialog.getByRole("alert").waitFor();
      assert.match(await dialog.getByRole("alert").innerText(), /手动添加/);
      assert.equal(reads, 1);
    } finally {
      await page.close();
    }
  },
);

test(
  "changing protocol discards selection; changing path during save stops remaining writes",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage();
    const origin = server.resolvedUrls.local[0];
    const writes = [];
    const firstWrite = Promise.withResolvers();
    const release = Promise.withResolvers();
    try {
      await page.route("**/*", async (route) => {
        const url = route.request().url();
        if (!url.startsWith(origin)) return route.abort();
        if (url.endsWith("/fake/list"))
          return route.fulfill({
            json: {
              ok: true,
              entries: ["first", "second"].map((id) => ({ id, compatibility: "unknown" })),
            },
          });
        if (url.endsWith("/fake/save")) {
          writes.push(route.request().postDataJSON().id);
          firstWrite.resolve();
          await release.promise;
          return route.fulfill({ json: {} });
        }
        return route.continue();
      });
      const update = (field, value) =>
        page.getByLabel(field).evaluate((input, next) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
            input,
            next,
          );
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, value);
      await page.goto(`${origin}discovery?locale=en-US`);
      await page.getByLabel("Synthetic key").fill("synthetic-current");
      const trigger = page.getByTestId("provider-discover-models");
      const dialog = page.getByTestId("provider-discovery-dialog");
      const add = dialog.getByTestId("discovery-add");
      await trigger.click();
      await dialog.getByTestId("discovery-select-all").click();
      await update("Synthetic format", "openai-chat-completions");
      await dialog.waitFor({ state: "hidden" });
      await page.getByLabel("Synthetic format").fill("openai-responses");
      await trigger.click();
      await dialog.getByRole("checkbox", { name: "first" }).waitFor();
      assert.ok(await add.isDisabled());
      await dialog.getByTestId("discovery-select-all").click();
      await add.click();
      await firstWrite.promise;
      assert.ok(await add.isDisabled());
      await update("Synthetic base", "https://catalog.invalid/other/v1/");
      await dialog.waitFor({ state: "hidden" });
      release.resolve();
      await page.getByText("preexisting,first", { exact: true }).waitFor();
      assert.deepEqual(writes, ["first"]);
    } finally {
      release.resolve();
      await page.close();
    }
  },
);
