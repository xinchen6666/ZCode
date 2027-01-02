import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";
import { createServer } from "vite";

// I02: render the actual control with hostile legacy input, no desktop or filesystem access.
const root = fileURLToPath(new URL("../../../../", import.meta.url));
const entry = "/packages/ui/test/browser/redbox-data-directory.fixture.tsx";
const fixture = `
import { createRoot } from "react-dom/client";
import "@/styles.css";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { DataBaseDirControl } from "@/settings/DataBaseDirControl.js";
import { SETTINGS_SEARCH_ITEMS } from "@/settings-search/settingsSearchIndex.js";
import { ZCODE_DESKTOP_UPDATE_PREFERENCES_SUPPORTED } from "@zcode/shared";
const query = new URLSearchParams(location.search);
document.documentElement.className = query.get("locale") === "zh-CN" ? "light theme-zai-light" : "dark theme-zai-dark";
const reject = () => { throw new Error('unexpected data migration'); };
document.documentElement.dataset.updatePreferences = String(ZCODE_DESKTOP_UPDATE_PREFERENCES_SUPPORTED);
document.documentElement.dataset.entries = JSON.stringify(SETTINGS_SEARCH_ITEMS.filter(item => item.section === 'general'));
createRoot(document.getElementById("root")).render(
  <ZCodeIntlProvider initialLocale={query.get('locale')}>
    <DataBaseDirControl dataBaseDir="legacy-data" defaultHomeDir="other-home" onDataBaseDirChange={reject} onSelectDataBaseDir={reject}/>
  </ZCodeIntlProvider>
);`;
for (const flavor of ["production", "preview", "redbox"]) {
  test(`data directory: ${flavor}`, { timeout: 90000 }, async () => {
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
          name: "isolated-data-directory",
          resolveId(id) {
            if (id === entry) return `${root}${entry.slice(1)}`.replaceAll("\\", "/");
          },
          load(id) {
            if (id.endsWith(entry)) return fixture;
          },
          configureServer(vite) {
            vite.middlewares.use(async (req, res, next) => {
              if (!req.url?.startsWith("/fixture?")) return next();
              res.setHeader("Content-Type", "text/html");
              res.end(
                await vite.transformIndexHtml(
                  req.url,
                  `<!doctype html><html><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>`,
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
        entries: [],
        // 内联入口无法预扫描。提前处理 Input、Button 和 cn 的依赖，避免冷启动时
        // Vite 在首个页面加载中途重新优化并触发重载，导致控件没有挂载。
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
    let browser;
    try {
      await server.listen();
      browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE_PATH });
      const origin = server.resolvedUrls.local[0];
      for (const [locale, width, colorScheme] of [
        ["zh-CN", 1200, "light"],
        ["en-US", 390, "dark"],
      ]) {
        const page = await browser.newPage({ viewport: { width, height: 740 }, colorScheme });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.route("**/*", (route) =>
          route.request().url().startsWith(origin) ? route.continue() : route.abort(),
        );
        await page.goto(`${origin}fixture?locale=${locale}`);
        const input = page.getByTestId("settings-data-base-dir-input");
        assert.equal(
          await input.inputValue(),
          flavor === "redbox" ? "~/.zcode-redbox-1512711852/.zcode" : "legacy-data",
        );
        assert.equal(await input.isEditable(), false);
        const { entries, updatePreferences } = await page.evaluate(() => ({
          entries: JSON.parse(document.documentElement.dataset.entries),
          updatePreferences: document.documentElement.dataset.updatePreferences,
        }));
        assert.equal(updatePreferences, String(flavor !== "redbox"));
        const findItem = (id) => entries.find((item) => item.id === `settings.${id}`);
        for (const id of ["receivePreviewUpdates", "autoDownloadAndInstallUpdates"]) {
          assert.equal(findItem(id)?.visibility, flavor === "redbox" ? undefined : "desktop");
        }
        assert.equal(findItem("desktopChromiumHardwareAcceleration").visibility, "desktop");
        assert.equal(
          findItem("redboxUpdate")?.visibility,
          flavor === "redbox" ? "redboxUpdate" : undefined,
        );
        assert.equal(findItem("dataBaseDir").visibility, "all");
        assert.equal(
          findItem("dataBaseDir").description,
          flavor === "redbox" ? "settings.dataBaseDir" : "settings.dataBaseDirDescription",
        );
        if (flavor === "redbox") {
          assert.ok(await input.isVisible());
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        }
        for (const id of ["browse", "save"])
          assert.equal(
            await page.getByTestId(`settings-data-base-dir-${id}`).count(),
            flavor === "redbox" ? 0 : 1,
          );
        assert.deepEqual(errors, []);
        await page.close();
      }
    } finally {
      await browser?.close();
      await server.close();
    }
  });
}
