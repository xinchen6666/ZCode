// B01/B05: load the real desktop IPC handlers, channel definitions, checker and signature gate.
// Only WebContents and the dispatch table are local stand-ins. No app, sockets, or installer.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import { PlatformChannels as channels } from "../../packages/shared/src/channels.ts";
import { collectBuildMetadata } from "../../packages/desktop/scripts/build-metadata.mjs";
import { desktopProductIdentities } from "../../packages/desktop/scripts/desktop-product-identity.mjs";

const root = new URL("../../packages/desktop/src/main/redbox-check/", import.meta.url);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (context.parentURL?.startsWith(root.href)) {
      if (id === "@zcode/shared")
        return next(
          new URL("../../packages/shared/src/channels.ts", import.meta.url).href,
          context,
        );
      if (/^(?:\.\/|\.\.\/redbox-update\/)[a-z-]+\.js$/.test(id))
        return next(id.slice(0, -3) + ".ts", context);
    }
    return next(id, context);
  },
});
const { registerRedboxUpdateIpc } = await import(new URL("ipc.ts", root).href);
const { createRedboxPreviewSession } = await import(new URL("index.ts", root).href);
hooks.deregister();
const build = {
  ...collectBuildMetadata({
    ZCODE_ENV: "production",
    ZCODE_REDBOX_IDENTITY: "1",
    ZCODE_PRODUCT_VERSION: "1.0.1",
  }),
  appId: desktopProductIdentities.redbox.appId,
  platform: "win32",
  arch: "x64",
};
const handlers = new Map();
const ipc = {
  handle(channel, callback) {
    assert.equal(handlers.has(channel), false);
    handlers.set(channel, callback);
  },
};
const windowStub = () => ({
  isDestroyed: () => false,
  webContents: Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false }),
});
const first = windowStub();
const second = windowStub();
const windows = () => [first, second];
for (const patch of [
  { productFlavor: "preview" },
  { productFlavor: "production" },
  { arch: "arm64" },
  { platform: "linux" },
]) {
  registerRedboxUpdateIpc(ipc, { ...build, ...patch }, windows, createRedboxPreviewSession);
  assert.equal(handlers.size, 0);
}
const stop = registerRedboxUpdateIpc(ipc, build, windows, createRedboxPreviewSession);
const { ReadRedboxUpdate: read, CheckRedboxUpdate: check, CancelRedboxUpdate: cancel } = channels;
const download = channels.DownloadRedboxUpdate;
assert.equal(typeof download, "string");
assert.deepEqual(new Set(handlers.keys()), new Set([read, check, cancel, download]));
const eventFor = ({ webContents }) => ({ sender: webContents, senderFrame: webContents.mainFrame });
const invoke = async (channel, owner, ...args) => handlers.get(channel)(eventFor(owner), ...args);
const id = randomUUID();
for (const [channel, args] of [
  [read, []],
  [check, [id]],
  [cancel, [id]],
  [download, [{ requestId: id, offerId: randomUUID() }]],
]) {
  await assert.rejects(invoke(channel, windowStub(), ...args));
  await assert.rejects(async () =>
    handlers.get(channel)({ ...eventFor(first), senderFrame: {} }, ...args),
  );
}
for (const malformed of [
  [],
  [""],
  ["bad"],
  ["a".repeat(512)],
  [{ id }],
  [id, { url: "https://ignored.invalid" }],
]) {
  await assert.rejects(invoke(check, first, ...malformed));
  await assert.rejects(invoke(cancel, first, ...malformed));
}
await assert.rejects(invoke(read, first, "extra"));
const token = { requestId: randomUUID(), offerId: randomUUID() };
for (const data of [
  null,
  {},
  "url",
  [token],
  { ...token, url: "https://ignored.invalid" },
  { ...token, offerId: "../zip" },
  { ...token, requestId: "?" },
]) {
  await assert.rejects(invoke(download, first, data));
}
await assert.rejects(invoke(download, first, token, "extra"));
await assert.rejects(invoke(download, first, token)); // simulation has no download capability
assert.equal((await invoke(read, first)).kind, "idle");
assert.equal((await invoke(read, second)).lastCheckedAt, null);
const a = invoke(check, first, id);
const b = invoke(check, second, id);
await invoke(cancel, first, id);
assert.equal((await a).kind, "cancelled");
const available = await b;
assert.equal(available.mode, "simulation");
assert.equal(available.kind, "available");
assert.equal(available.version, "1.0.2");
assert.equal(available.currentVersion, "1.0.1");
assert.deepEqual(await invoke(read, second), structuredClone(available));
assert.equal((await invoke(read, first)).lastCheckedAt, null);
assert.equal(first.webContents.listenerCount("destroyed"), 1);
const pending = invoke(check, first, randomUUID());
first.webContents.emit("destroyed");
assert.equal((await pending).kind, "cancelled");
assert.equal(first.webContents.listenerCount("render-process-gone"), 0);
second.webContents.emit("render-process-gone");
assert.equal(second.webContents.listenerCount("destroyed"), 0);
assert.equal((await invoke(read, second)).kind, "idle");
second.webContents.emit("destroyed");
await stop();
await assert.rejects(invoke(read, first));
handlers.clear();
// 传递两个标识，不透传路径、地址或额外属性；模拟可下载端口也必须执行窗口隔离。
let admitted = 0;
const shutdown = registerRedboxUpdateIpc(ipc, build, windows, () => ({
  ...createRedboxPreviewSession(build),
  async download(requestId, offerId) {
    assert.equal(requestId, token.requestId);
    assert.equal(offerId, token.offerId);
    admitted++;
    return {
      mode: "github",
      currentVersion: build.productVersion,
      kind: "error",
      code: "unavailable",
      lastCheckedAt: null,
    };
  },
}));
await assert.rejects(invoke(download, first, { ...token, path: "override" }));
await assert.rejects(invoke(download, second, token, "extra"));
assert.equal(admitted, 0);
await invoke(download, first, token);
assert.equal(admitted, 1);
await shutdown();
assert.equal(first.webContents.listenerCount("destroyed"), 0);

// Exercise wiring contracts separate from the simulated Main session; don't claim a real desktop run.
const source = (file) => readFile(new URL(`../../packages/${file}`, import.meta.url), "utf8");
const main = await source("desktop/src/main/index.ts");
assert.match(
  main,
  /registerRedboxUpdateIpc\(\s*ipcMain,[\s\S]*?productVersion: ZCODE_PRODUCT_VERSION,[\s\S]*?getMainApplicationWindows/,
);
assert.match(main, /createRedboxReleaseClient\(/);
assert.match(main, /fetch: updateTransport\.fetchDiscovery\b/);
assert.doesNotMatch(main, /fetch: updateTransport\.fetch\b/);
assert.match(main, /disposeRedboxUpdates\?\.\(\)/);
assert.doesNotMatch(main, /createRedboxPreviewSession|simulationKey/);
const preload = await source("desktop/src/preload/index.ts");
for (const name of [
  "ReadRedboxUpdate",
  "CheckRedboxUpdate",
  "CancelRedboxUpdate",
  "DownloadRedboxUpdate",
]) {
  assert.match(preload, new RegExp(`ipcRenderer\\.invoke\\(PlatformChannels\\.${name}\\b`));
}
assert.match(
  await source("desktop/src/renderer/src/desktopPlatform.ts"),
  /redboxUpdate: window\.zcode\.redboxUpdate/,
);
assert.match(await source("ui/src/SettingsPage.tsx"), /redboxUpdate: hasRedboxUpdateSetting\(/);
assert.match(
  await source("ui/src/settingsPageHelpers.tsx"),
  /<RedboxUpdateSetting\s+isWindowsDesktop=/,
);
console.info(
  "B01/B05: Redbox-only IPC, sender and request validation, independent windows and teardown passed",
);
