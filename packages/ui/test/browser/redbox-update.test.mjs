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
  assert.ok((await events(page)).includes(event.replace(/^(check|download):/, "finish:")));
}
async function complete(page, kind) {
  await check(page).click();
  await finish(page, (await checks(page)).at(-1), kind);
}
const downloads = async (page) => (await events(page)).filter((e) => e.startsWith("download:"));
const download = (page) => page.getByTestId("redbox-update-download");
const modal = (page) => page.getByTestId("redbox-update-dialog");
async function startDownload(page) {
  const before = (await downloads(page)).length;
  await download(page).press("Enter");
  const list = await downloads(page);
  assert.equal(list.length, before + 1);
  assert.equal(new Set(list).size, list.length);
  return list.at(-1);
}
async function dispatch(page, name) {
  await page.evaluate((event) => document.dispatchEvent(new Event(event)), name);
  await settle(page);
}
async function waitForEvent(page, value) {
  await page.waitForFunction(
    (event) => JSON.parse(document.documentElement.dataset.events || "[]").includes(event),
    value,
    { timeout: 5000 },
  );
}
async function closeDetails(page) {
  await page.keyboard.press("Escape");
  await modal(page).waitFor({ state: "hidden" });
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
            if (query.includes("holdPoll")) await page.clock.install();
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
      // C05: All async responses are test-controlled. Only the fixture origin may load modules.
      for (const flags of ["mixed", "github&noOffer", "github&noDownload"]) {
        await run(
          `no download without all three capabilities: ${flags}`,
          `en-US&${flags}`,
          async (page) => {
            await complete(page, "available");
            await modal(page).waitFor();
            assert.ok(await download(page).isDisabled());
            assert.equal((await downloads(page)).length, 0);
          },
        );
      }
      await run(
        "the source is not guessed on read failure",
        "en-US&github&readError",
        async (page) => {
          assert.doesNotMatch(await row(page).innerText(), /simulation|GitHub Releases/i);
          await complete(page, "no-release");
          assert.match(await row(page).innerText(), /GitHub Releases/);
          assert.doesNotMatch(await row(page).innerText(), /simulat/i);
        },
      );
      for (const locale of ["zh-CN", "en-US"]) {
        await run(
          `C05: signed offer, plain notes, cancel and retry in ${locale}`,
          `${locale}&github&holdCancel`,
          async (page, zh) => {
            assert.deepEqual(await events(page), ["read:A"]);
            assert.match(await row(page).innerText(), /GitHub Releases/);
            assert.doesNotMatch(await row(page).innerText(), /模拟|simulat/i);
            await complete(page, "untrusted");
            const error = await row(page).getByRole("alert").innerText();
            assert.match(error, zh ? /公钥/ : /public key/i);
            assert.doesNotMatch(error, /最新|up to date/i);
            assert.equal(await detail(page).count(), 0);
            await complete(page, "available");
            const panel = modal(page);
            await panel.waitFor();
            assert.equal(
              await panel.locator("time").getAttribute("datetime"),
              "2027-01-01T22:30:00.000Z",
            );
            assert.equal(await panel.locator("a,img").count(), 0);
            assert.match(await panel.innerText(), /<img src=/);
            assert.match(await panel.innerText(), zh ? /未签名/ : /unsigned/i);
            assert.doesNotMatch(await panel.innerText(), /模拟|simulat|settings\.redboxUpdate/i);
            assert.ok(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth));
            assert.equal((await downloads(page)).length, 0);
            const task = await startDownload(page);
            const id = task.split(":")[2];
            const progress = panel.getByRole("progressbar");
            await waitForEvent(page, `progress:A:${id}`);
            await panel.getByText(/50%/).first().waitFor();
            assert.equal(await progress.getAttribute("aria-valuenow"), "50");
            for (const expected of [/127 MiB/, /254 MiB/, /2 MiB\/s/, zh ? /剩余/ : /remaining/i])
              assert.match(await panel.innerText(), expected);
            await closeDetails(page);
            await waitFocused(detail(page));
            assert.ok(await row(page).getByRole("progressbar").isVisible());
            assert.ok(await check(page).isDisabled());
            const cancel = page.getByTestId("redbox-update-cancel");
            await cancel.press("Space");
            await waitForEvent(page, `cancel:A:${id}`);
            assert.ok(await cancel.isDisabled());
            assert.ok(await check(page).isDisabled());
            assert.match(await row(page).innerText(), zh ? /正在取消/ : /cancelling/i);
            await dispatch(page, `cleanup:${id}`);
            await waitForEvent(page, `clean:A:${id}`);
            await row(page)
              .getByText(zh ? /已取消下载/ : /download cancelled/i)
              .waitFor();
            await detail(page).click();
            assert.match(await download(page).innerText(), zh ? /重试/ : /retry/i);
            const retry = await startDownload(page);
            await finish(page, task, "downloaded");
            assert.ok(await panel.getByRole("progressbar").isVisible());
            await finish(page, retry, "storage");
            assert.match(
              await panel.getByRole("alert").innerText(),
              zh ? /存储|空间/ : /storage|space/i,
            );
            const final = await startDownload(page);
            await finish(page, final, "downloaded");
            assert.match(await panel.innerText(), zh ? /已下载并校验/ : /downloaded and verified/i);
            assert.ok(await download(page).isDisabled());
            await closeDetails(page);
            assert.match(
              await row(page).innerText(),
              zh ? /已下载并校验/ : /downloaded and verified/i,
            );
            assert.ok(await check(page).isEnabled());
            assert.equal((await downloads(page)).length, 3);
            assert.equal((await checks(page)).length, 2);
          },
        );
      }
      await run(
        "terminal download beats late, non-overlapping progress reads",
        "en-US&github&holdPoll",
        async (page) => {
          await complete(page, "available");
          const task = await startDownload(page);
          await waitForEvent(page, task.replace(/^download:/, "progress:"));
          // 将测试时钟推进多个读取周期；被阻塞的 read 完成前不准并发发起另一次读取。
          await page.clock.fastForward(1600);
          assert.equal((await events(page)).filter((e) => e.startsWith("progress:")).length, 1);
          await finish(page, task, "downloaded");
          await dispatch(page, "release-poll");
          await waitForEvent(page, "late-poll:A");
          assert.equal(await modal(page).getByRole("progressbar").count(), 0);
          assert.ok(await download(page).isDisabled());
          assert.equal((await events(page)).filter((e) => e.startsWith("progress:")).length, 1);
        },
      );
      await run(
        "busy, interrupted and expired offers never grant installation",
        "en-US&github",
        async (page) => {
          for (const state of ["stale", "expired"]) {
            await complete(page, "available");
            for (const [kind, text] of [
              ["busy", /progress|busy/i],
              ["throw", /unavailable/i],
              ["verification", /verification failed/i],
              ["private-unexpected-code", /unavailable/i],
            ]) {
              const task = await startDownload(page);
              await finish(page, task, kind);
              const alert = await modal(page).getByRole("alert").innerText();
              assert.match(alert, text);
              assert.doesNotMatch(alert, /private-/);
              assert.ok(await download(page).isEnabled());
            }
            const task = await startDownload(page);
            await finish(page, task, state);
            await modal(page).waitFor({ state: "hidden" });
            assert.equal(await detail(page).count(), 0);
            assert.match(await row(page).getByRole("alert").innerText(), /check again/i);
            assert.ok(await check(page).isEnabled());
          }
        },
      );
      for (const action of ["switch", "toggle"]) {
        await run(`fence lingering downloads on ${action}`, "en-US&github", async (page) => {
          await complete(page, "available");
          const task = await startDownload(page);
          await closeDetails(page);
          await page.getByTestId(action).click();
          await waitForEvent(page, task.replace(/^download:/, "cancel:"));
          await finish(page, task, "downloaded");
          if (action === "toggle") await page.getByTestId(action).click();
          await row(page)
            .getByText(action === "toggle" ? /1\.0\.1/ : /1\.0\.9/)
            .waitFor();
          assert.doesNotMatch(await row(page).innerText(), /downloaded and verified/i);
          assert.equal(await modal(page).count(), 0);
          assert.equal((await downloads(page)).length, 1);
        });
      }
      await run(
        "reopening an active window snapshot does not restart the download",
        "en-US&github&resume",
        async (page) => {
          await row(page).getByRole("progressbar").waitFor();
          assert.equal((await downloads(page)).length, 0);
          await page.getByTestId("redbox-update-cancel").click();
          await row(page)
            .getByText(/download cancelled/i)
            .waitFor();
          assert.equal((await downloads(page)).length, 0);
        },
      );
      await run(
        "cancelled recheck does not restore an obsolete GitHub offer",
        "en-US&github&previous",
        async (page) => {
          await detail(page).waitFor();
          const last = await row(page).locator("time").getAttribute("datetime");
          await check(page).click();
          const [pending] = await checks(page);
          await page.getByTestId("redbox-update-cancel").click();
          await waitForEvent(page, pending.replace(/^check:/, "cancel:"));
          await finish(page, pending, "available");
          assert.equal(await row(page).locator("time").getAttribute("datetime"), last);
          assert.equal(await detail(page).count(), 0);
          assert.match(await row(page).getByRole("alert").innerText(), /check again/i);
          assert.equal((await downloads(page)).length, 0);
        },
      );
      await run(
        "dialog cancellation is keyboard accessible and does not close details",
        "en-US&github",
        async (page) => {
          await complete(page, "available");
          const op = await startDownload(page);
          await page.getByTestId("redbox-update-download-cancel").press("Space");
          await waitForEvent(page, op.replace(/^download:/, "clean:"));
          await modal(page)
            .getByText(/download cancelled/i)
            .waitFor();
          await finish(page, op, "downloaded");
          assert.ok(await download(page).isEnabled());
          assert.equal((await downloads(page)).length, 1);
        },
      );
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
