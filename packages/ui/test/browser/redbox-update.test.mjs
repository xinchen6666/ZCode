import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/redbox-update.fixture.tsx";
const rowSelector = '[data-settings-search-id="settings.redboxUpdate"]';
const check = (page) => page.getByTestId("redbox-update-check");
const detail = (page) => page.getByTestId("redbox-update-details");
const row = (page) => page.locator(rowSelector);
const events = (page) =>
  page.evaluate(() => JSON.parse(document.documentElement.dataset.events || "[]"));
const checks = async (page) => (await events(page)).filter((e) => e.startsWith("check:"));
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
async function finish(page, event, result) {
  const id = event.split(":")[2];
  assert.match(id, /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i);
  await page.evaluate(
    ({ id, result }) => document.dispatchEvent(new CustomEvent(`finish:${id}`, { detail: result })),
    { id, result },
  );
  await settle(page);
  assert.ok((await events(page)).includes(event.replace(/^check:/, "finish:")));
}
async function complete(page, kind) {
  await check(page).click();
  await finish(page, (await checks(page)).at(-1), kind);
}
async function waitFocused(locator) {
  await locator
    .page()
    .waitForFunction(
      (id) => document.activeElement?.getAttribute("data-testid") === id,
      await locator.getAttribute("data-testid"),
      { timeout: 5_000 },
    );
}

async function serve(flavor) {
  const server = await createServer({
    root,
    configFile: false,
    define: {
      __ZCODE_ENV__: JSON.stringify("production"),
      __ZCODE_PRODUCT_FLAVOR__: JSON.stringify(flavor),
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "redbox-update-fixture",
        enforce: "pre",
        // 真实 SettingsRow 与 SettingsGroupCard 还同文件导出代码主题预览；这里不装载其独立图表依赖树。
        resolveId(id) {
          if (
            id === "virtual:unused-code-preview" ||
            id === "@/components/ai-elements/code-block.js"
          )
            return "\0unused-code-preview";
        },
        load(id) {
          if (id === "\0unused-code-preview")
            return 'export function CodeBlock(){throw new Error("Unexpected code preview")}';
        },
        configureServer(vite) {
          vite.middlewares.use(async (req, res, next) => {
            if (!req.url?.startsWith("/fixture?")) return next();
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
      alias: {
        "@/components/ai-elements/code-block.js": "virtual:unused-code-preview",
        "@": fileURLToPath(new URL("../../src", import.meta.url)).replaceAll("\\", "/"),
      },
    },
    optimizeDeps: {
      entries: [entry.slice(1)],
      include: [
        "react",
        "react-dom/client",
        "react/jsx-runtime",
        "class-variance-authority",
        "clsx",
        "lucide-react",
        "radix-ui",
        "tailwind-merge",
        "zod",
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false },
  });
  await server.listen();
  return server;
}

for (const flavor of ["production", "preview", "redbox"]) {
  test(`B01–06: Redbox update simulation, ${flavor}`, { timeout: 180000 }, async (t) => {
    const server = await serve(flavor);
    let browser;
    try {
      browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE_PATH });
      const origin = server.resolvedUrls.local[0];
      async function run(name, query, exercise) {
        await t.test(name, async () => {
          const zh = query.includes("zh-CN");
          const page = await browser.newPage({
            viewport: { width: zh ? 1200 : 360, height: 720 },
            colorScheme: zh ? "light" : "dark",
          });
          const errors = [];
          page.on("pageerror", (error) => errors.push(error.name));
          await page.route("**/*", (route) => {
            const request = route.request();
            if (request.url().startsWith(origin) && request.method() === "GET")
              return route.continue();
            errors.push("unexpected network");
            return route.abort();
          });
          try {
            await page.goto(`${origin}fixture?locale=${query}`);
            await page.getByTestId("fixture").waitFor();
            await settle(page);
            await exercise(page, zh);
            assert.ok(!(await events(page)).includes("forbidden"));
            assert.deepEqual(errors, []);
            assert.doesNotMatch(
              await page.locator("body").innerText(),
              /private-|settings\.redboxUpdate/,
            );
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            );
          } finally {
            await page.close();
          }
        });
      }
      const hidden = async (page) => {
        assert.equal(await page.getByTestId("fixture").getAttribute("data-visible"), "false");
        assert.equal(await row(page).count(), 0);
        assert.deepEqual(await events(page), []);
      };
      if (flavor !== "redbox") {
        await run("hidden even with a Windows bridge", "zh-CN", hidden);
        return;
      }
      await run("not a Windows desktop", "en-US&other", hidden);
      await run("legacy platform", "en-US&legacy", hidden);
      for (const locale of ["zh-CN", "en-US", "ja-JP"]) {
        await run(`keyboard, details, no install, ${locale}`, locale, async (page, zh) => {
          const button = check(page);
          const dialog = page.getByRole("dialog");
          assert.equal(await page.getByTestId("fixture").getAttribute("data-visible"), "true");
          await row(page)
            .getByText(/1\.0\.1/)
            .first()
            .waitFor();
          assert.match(await row(page).innerText(), /GitHub Releases/);
          assert.match(await row(page).innerText(), zh ? /模拟/ : /simulat/i);
          assert.match(await row(page).innerText(), zh ? /未检查/ : /not checked/i);
          assert.equal((await button.innerText()).trim(), zh ? "检查更新" : "Check for updates");
          assert.deepEqual(await events(page), ["read:A"]);
          await button.focus();
          await page.keyboard.press("Enter");
          await page.getByTestId("redbox-update-cancel").waitFor();
          assert.ok(await button.isDisabled());
          assert.equal((await checks(page)).length, 1);
          await finish(page, (await checks(page))[0], "available");
          await dialog.waitFor();
          const copy = await dialog.innerText();
          for (const match of [
            /1\.0\.1/,
            /1\.10\.0/,
            /GitHub Releases/,
            /Windows x64/,
            /254\s*MiB/,
            zh ? /模拟/ : /simulat/i,
            zh ? /清单签名/ : /manifest signature/i,
            zh ? /示例/ : /example/i,
            zh ? /仅供演示/ : /demo only/i,
          ])
            assert.match(copy, match);
          assert.doesNotMatch(copy, /settings\.redboxUpdate|https?:\/\//);
          assert.equal(await dialog.locator("a").count(), 0);
          assert.ok(await dialog.getByTestId("redbox-update-download").isDisabled());
          assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await waitFocused(button);
          assert.equal(
            await row(page).locator("time").getAttribute("datetime"),
            "2027-01-02T12:34:00.000Z",
          );
          await detail(page).press("Space");
          await dialog.waitFor();
          await dialog.getByTestId("redbox-update-later").click();
          await dialog.waitFor({ state: "hidden" });
          await waitFocused(detail(page));
          assert.equal((await checks(page)).length, 1);
          await page.getByTestId("toggle").click();
          await row(page).waitFor({ state: "detached" });
          await page.getByTestId("toggle").click();
          await detail(page).waitFor();
          assert.equal(await dialog.count(), 0);
          assert.equal((await checks(page)).length, 1);
        });
      }
      for (const locale of ["zh-CN", "en-US"]) {
        await run(`terminal states and safe retry, ${locale}`, locale, async (page, zh) => {
          for (const [kind, cn, en] of [
            ["no-release", /尚未发布/, /no releases/i],
            ["not-stable", /正式版/, /stable release/i],
            ["older", /更早/, /older/i],
            ["current", /最新/, /up to date/i],
          ]) {
            await complete(page, kind);
            assert.match(await row(page).innerText(), zh ? cn : en);
            assert.equal(await detail(page).count(), 0);
            assert.equal(await page.getByRole("dialog").count(), 0);
          }
          for (const [kind, cn, en] of [
            ["offline", /离线/, /offline/i],
            ["timeout", /超时/, /timed out/i],
            ["rate", /频繁/, /too many/i],
            ["verification", /验证失败/, /verification failed/i],
            ["busy", /正在进行/, /in progress/i],
            ["unavailable", /暂不可用/, /unavailable/i],
            ["throw", /暂不可用/, /unavailable/i],
          ]) {
            await complete(page, kind);
            const alert = await row(page).getByRole("alert").innerText();
            assert.match(alert, zh ? cn : en);
            assert.doesNotMatch(alert, /private-|最新|up to date|settings\./i);
            assert.match(await check(page).innerText(), zh ? /重试/ : /retry/i);
          }
          await complete(page, "current");
          assert.equal(await row(page).getByRole("alert").count(), 0);
          assert.equal(new Set(await checks(page)).size, 12);
        });
      }
      await run(
        "busy and a Main-side cancellation are not completed checks",
        "en-US&previous",
        async (page) => {
          await detail(page).waitFor();
          const previous = await row(page).locator("time").getAttribute("datetime");
          await complete(page, "busy");
          assert.match(await row(page).getByRole("alert").innerText(), /in progress/i);
          assert.equal(await row(page).locator("time").getAttribute("datetime"), previous);
          await complete(page, "cancelled");
          await detail(page).waitFor();
          assert.match(await row(page).innerText(), /cancelled/i);
          assert.equal(await row(page).locator("time").getAttribute("datetime"), previous);
          assert.equal(await page.getByRole("dialog").count(), 0);
          assert.equal((await checks(page)).length, 2);
        },
      );
      await run("read failure is not a manual check", "zh-CN&readError", async (page) => {
        assert.match(await row(page).getByRole("alert").innerText(), /暂不可用/);
        assert.deepEqual(await events(page), ["read:A"]);
        await complete(page, "current");
        assert.match(await row(page).innerText(), /最新/);
      });
      await run(
        "cancel preserves the previous snapshot and fences late results",
        "en-US&previous",
        async (page) => {
          await detail(page).waitFor();
          const previous = await row(page).locator("time").getAttribute("datetime");
          await check(page).evaluate((button) => {
            button.click();
            button.click();
          });
          await page.getByTestId("redbox-update-cancel").waitFor();
          const ids = await checks(page);
          assert.equal(ids.length, 1);
          await page.getByTestId("redbox-update-cancel").press("Enter");
          await detail(page).waitFor();
          assert.equal(await row(page).locator("time").getAttribute("datetime"), previous);
          assert.ok((await events(page)).includes(ids[0].replace("check:", "cancel:")));
          await complete(page, "current");
          await finish(page, ids[0], "available");
          assert.match(await row(page).innerText(), /up to date/i);
          assert.equal(
            await row(page).locator("time").getAttribute("datetime"),
            "2027-01-02T12:35:00.000Z",
          );
          assert.equal(await page.getByRole("dialog").count(), 0);
        },
      );
      await run(
        "unmount and platform changes cancel only the old request",
        "en-US",
        async (page) => {
          await check(page).click();
          const [old] = await checks(page);
          await page.getByTestId("switch").click();
          await row(page)
            .getByText(/1\.0\.9/)
            .waitFor();
          assert.ok((await events(page)).includes(old.replace("check:", "cancel:")));
          await finish(page, old, "available");
          assert.doesNotMatch(await row(page).innerText(), /1\.0\.1/);
          await check(page).click();
          const latest = (await checks(page)).at(-1);
          assert.match(latest, /^check:B:/);
          await page.getByTestId("toggle").click();
          await row(page).waitFor({ state: "detached" });
          assert.ok((await events(page)).includes(latest.replace("check:", "cancel:")));
          await finish(page, latest, "available");
          await page.getByTestId("toggle").click();
          await row(page)
            .getByText(/1\.0\.9/)
            .waitFor();
          assert.equal(await detail(page).count(), 0);
          assert.equal(await page.getByRole("dialog").count(), 0);
        },
      );
      await run(
        "an old platform's read cannot populate a new one",
        "en-US&holdRead",
        async (page) => {
          await page.getByTestId("switch").click();
          await row(page)
            .getByText(/1\.0\.9/)
            .waitFor();
          await page.evaluate(() => document.dispatchEvent(new Event("finish-read")));
          await settle(page);
          assert.deepEqual(await events(page), ["read:A", "read:B", "late-read:A"]);
          assert.doesNotMatch(await row(page).innerText(), /1\.0\.1/);
          assert.equal(await detail(page).count(), 0);
        },
      );
    } finally {
      await browser?.close();
      await server.close();
    }
  });
}
