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
    optimizeDeps: { entries: [entry.slice(1)] },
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
      await page.goto(`${origin}discovery?locale=ja-JP&late`);
      const key = page.getByLabel("Synthetic key");
      const trigger = page.getByTestId("provider-discover-models");
      const dialog = page.getByTestId("provider-discovery-dialog");
      await key.fill("synthetic-current");
      assert.equal((await trigger.innerText()).trim(), "Get models");
      await trigger.press("Enter");
      await dialog.getByText(/No models were returned/).waitFor();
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
          },
          { id: "id-only", compatibility: "unknown" },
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
        assert.ok((await dialog.innerText()).includes("<b>Plain text</b>"));
        assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
        await page.getByTestId("discovery-select-all").click();
        await page.getByTestId("discovery-refresh").click();
        await dialog.getByRole("alert").waitFor();
        assert.ok(await add.isDisabled());
        assert.ok(await box("new").isVisible());
        assert.equal(await box("late").count(), 0);
        assert.equal(saves.length, 0);
        await page.getByTestId("discovery-refresh").click();
        await dialog.getByRole("alert").waitFor({ state: "hidden" });
        await page.getByTestId("discovery-select-all").click();
        await add.click();
        await dialog.getByRole("alert").waitFor();
        assert.ok(!(await dialog.innerText()).includes("synthetic-private-error"));
        assert.ok(await box("new").isDisabled());
        assert.equal(await box("id-only").getAttribute("aria-checked"), "true");
        await add.click();
        await dialog.waitFor({ state: "hidden" });
        assert.deepEqual(
          saves.map(({ id }) => id),
          ["new", "id-only", "id-only"],
        );
        assert.deepEqual(saves[0].config, {
          properties: { contextWindow: 64000, inputFormat: { supportsImage: true } },
          optionSpecs: { maxOutputTokens: { max: 8000 } },
        });
        assert.deepEqual(saves[2].config, {});
        assert.equal(await page.getByTestId("saved").innerText(), "preexisting,new,id-only");
      } finally {
        delayed.resolve();
        await page.close();
      }
    },
  );
}
