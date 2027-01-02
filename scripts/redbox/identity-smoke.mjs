// I03 · 在独立 Node 24 进程内用实际 About HTML 和服务版本判断，窗口、网络和安装器端口全部隔离。
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { collectBuildMetadata } from "../../packages/desktop/scripts/build-metadata.mjs";

const metadata = collectBuildMetadata({
  ZCODE_ENV: "production",
  ZCODE_REDBOX_IDENTITY: "1",
  ZCODE_PRODUCT_VERSION: "1.0.1",
});
assert.equal(metadata.productVersion, "1.0.1");
assert.equal(metadata.appVersion, "4.2.0");
const source = (file) => new URL(`../../packages/${file}`, import.meta.url).href;
Object.assign(globalThis, {
  __ZCODE_PRODUCT_FLAVOR__: metadata.productFlavor,
  __ZCODE_ENV__: "production",
  __ZCODE_VERSION__: metadata.appVersion,
  __ZCODE_PRODUCT_VERSION__: metadata.productVersion,
  __ZCODE_COMMIT__: metadata.buildCommitId,
});
const ports = new Map([
  [
    "@zcode/shared",
    `
    export * from '${source("shared/src/version.ts")}';
    export * from '${source("shared/src/env.ts")}';
    export * from '${source("shared/src/forceUpdate.ts")}';
    export * from '${source("shared/src/remoteAppConfig.ts")}';
    export * from '${source("shared/src/locale.ts")}';
    export const DEFAULT_LOCALE = 'zh-CN';
    export const DEFAULT_ZCODE_ENDPOINT_ORIGIN = 'https://service.invalid';
    export const buildZCodeEndpointUrls = origin => ({origin});
    export function resolveOptionalZCodeAuthorization() {throw new Error('Unexpected account access')}
  `,
  ],
  ["./protocol.js", `export const SUPPORTED_LOCALES = ['en-US','zh-CN','ja-JP']`],
  [
    "./autoUpdater.js",
    `export function requestForceAutoUpdate(){throw new Error('Unexpected download')}`,
  ],
  [
    "./forceUpdatePrompt.js",
    `export function showForceUpdatePrompt(){throw new Error('Unexpected official update prompt')}`,
  ],
  [
    "electron",
    `
    export const app = {isPackaged:false, getVersion:()=> '0.0.0', quit(){events.push('quit')}};
    export const dialog = {async showMessageBox(options){events.push(options)}};
    export class BrowserWindow {
      constructor(options){this.options=options}
      setMenuBarVisibility(){} once(){}
      loadURL(url){events.push({options:this.options,html:decodeURIComponent(url.slice(url.indexOf(',')+1))})}
    }
  `,
  ],
]);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (ports.has(id))
      return {
        url: `data:text/javascript,${encodeURIComponent(ports.get(id))}`,
        shortCircuit: true,
      };
    if (["./aboutWindow.js", "./locale.js"].includes(id)) {
      return next(id.replace(/\.js$/, ".ts"), context);
    }
    return next(id, context);
  },
});
const events = (globalThis.events = []);
try {
  const { showAboutDialog } = await import(source("desktop/src/main/about.ts"));
  const { maybeBlockStartupForForceUpdate, resolveForceUpdateClientConfigUrl } = await import(
    source("desktop/src/main/forceUpdateGuard.ts")
  );
  assert.equal(
    new URL(resolveForceUpdateClientConfigUrl()).searchParams.get("app_version"),
    metadata.appVersion,
  );
  for (const locale of ["zh-CN", "en-US", "ja-JP"]) {
    await showAboutDialog(undefined, locale);
    const { options, html } = events.shift();
    assert.match(options.title, /ZCode Redbox/);
    assert.equal(options.webPreferences.sandbox, true);
    assert.ok(html.includes("ZCode Redbox") && html.includes(metadata.productVersion));
    assert.ok(
      html.includes(metadata.appVersion) && html.includes(metadata.buildCommitId.slice(0, 8)),
    );
    assert.match(html, locale === "zh-CN" ? /非官方/ : /Unofficial/);
    const run = (minimalVersion) =>
      maybeBlockStartupForForceUpdate({
        locale,
        logger: { warn() {}, info() {} },
        onBlocked: () => events.push("blocked"),
        fetchRemoteConfig: async () => ({
          code: 0,
          data: { configs: { forceUpdate: { minimalVersion } } },
        }),
      });
    assert.deepEqual(await run("4.2.0"), { blocked: false });
    assert.equal(events.length, 0);
    assert.deepEqual(await run("4.3.0"), {
      blocked: true,
      requirement: { currentVersion: "4.2.0", minimalVersion: "4.3.0" },
    });
    assert.equal(events.shift(), "blocked");
    const prompt = events.shift();
    assert.equal(prompt.title, "ZCode Redbox");
    assert.deepEqual(prompt.buttons, [locale === "zh-CN" ? "退出" : "Quit"]);
    assert.deepEqual(events.splice(0), ["quit"]);
  }
  console.info(
    "I03: localized About and compatibility-only service barrier passed (isolated ports)",
  );
} finally {
  hooks.deregister();
  delete globalThis.events;
}
