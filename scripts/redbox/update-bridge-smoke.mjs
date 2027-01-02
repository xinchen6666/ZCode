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
const { registerRedboxPreviewIpc } = await import(new URL("ipc.ts", root).href);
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
  registerRedboxPreviewIpc(ipc, { ...build, ...patch }, windows);
  assert.equal(handlers.size, 0);
}
registerRedboxPreviewIpc(ipc, build, windows);
const { ReadRedboxUpdate: read, CheckRedboxUpdate: check, CancelRedboxUpdate: cancel } = channels;
assert.deepEqual(new Set(handlers.keys()), new Set([read, check, cancel]));
const eventFor = ({ webContents }) => ({ sender: webContents, senderFrame: webContents.mainFrame });
const invoke = async (channel, owner, ...args) => handlers.get(channel)(eventFor(owner), ...args);
const id = randomUUID();
for (const [channel, args] of [
  [read, []],
  [check, [id]],
  [cancel, [id]],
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

// Exercise wiring contracts separate from the simulated Main session; don't claim a real desktop run.
const source = (file) => readFile(new URL(`../../packages/${file}`, import.meta.url), "utf8");
const main = await source("desktop/src/main/index.ts");
assert.match(
  main,
  /registerRedboxPreviewIpc\(\s*ipcMain,[\s\S]*?productVersion: ZCODE_PRODUCT_VERSION,[\s\S]*?getMainApplicationWindows/,
);
const preload = await source("desktop/src/preload/index.ts");
for (const name of ["ReadRedboxUpdate", "CheckRedboxUpdate", "CancelRedboxUpdate"]) {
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
