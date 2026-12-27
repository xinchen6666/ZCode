// I01/I03: engineering contracts only. No desktop build, user profile or external requests.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  resolveDesktopProductIdentity,
  resolveWindowsAppUserModelIdForFlavor,
} from "../../packages/desktop/scripts/desktop-product-identity.mjs";
import {
  collectBuildMetadata,
  validateBuildIdentity,
} from "../../packages/desktop/scripts/build-metadata.mjs";

const redbox = {
  ZCODE_ENV: "production",
  ZCODE_REDBOX_IDENTITY: "1",
  ZCODE_PRODUCT_VERSION: "1.0.0",
};
const desktop = (file) =>
  readFile(new URL(`../../packages/desktop/${file}`, import.meta.url), "utf8");
const appId = "io.github.zcodefork1512711852.redbox";

test("I01: product, shortcuts and AUMID stay distinct without touching the backend", () => {
  for (const [env, flavor, id] of [
    [{ ZCODE_ENV: "production" }, "production", "dev.zcode.app"],
    [{ ZCODE_ENV: "production", ZCODE_PREVIEW_IDENTITY: "1" }, "preview", "dev.zcode.app.preview"],
    [{ ZCODE_ENV: "test" }, "preview", "dev.zcode.app.preview"],
    [redbox, "redbox", appId],
  ]) {
    const identity = resolveDesktopProductIdentity(env);
    assert.equal(identity.flavor, flavor);
    assert.equal(identity.appId, id);
    assert.equal(resolveWindowsAppUserModelIdForFlavor(flavor), id);
    assert.equal(
      resolveWindowsAppUserModelIdForFlavor(flavor, { isPackaged: false }),
      "cn.aminer.zcode",
    );
  }
  assert.equal(resolveDesktopProductIdentity(redbox).productName, "ZCode Redbox");
  assert.throws(() => resolveWindowsAppUserModelIdForFlavor("unknown"));
  for (const conflict of [
    { ZCODE_PREVIEW_IDENTITY: "1" },
    { ZCODE_ENV: "test" },
    { ZCODE_ENV: "" },
    { ZCODE_REDBOX_IDENTITY: "true" },
  ]) {
    assert.throws(() => resolveDesktopProductIdentity({ ...redbox, ...conflict }));
  }
});

test("I01: strict Windows release versions, baseline and cached SHA cannot drift", () => {
  const metadata = collectBuildMetadata(redbox);
  const official = collectBuildMetadata({ ZCODE_ENV: "production" });
  assert.equal(metadata.productVersion, "1.0.0");
  assert.equal(metadata.productFlavor, "redbox");
  assert.equal(metadata.appVersion, "4.2.0");
  assert.equal(metadata.minCompatibleVersion, official.minCompatibleVersion);
  assert.equal(official.productVersion, official.appVersion);
  assert.match(metadata.buildCommitId, /^[0-9a-f]{40}$/);
  for (const v of [
    "",
    undefined,
    " 1.0.0",
    "v1.0.0",
    "01.0.0",
    "0.8.0",
    "1.0",
    "1.0.0-rc.1",
    "1.0.0+build",
    "1.0.65536",
    "1.0.0\n",
  ]) {
    assert.throws(() => collectBuildMetadata({ ...redbox, ZCODE_PRODUCT_VERSION: v }));
  }
  assert.equal(
    collectBuildMetadata({ ...redbox, ZCODE_PRODUCT_VERSION: "1.10.256" }).productVersion,
    "1.10.256",
  );
  assert.throws(() => collectBuildMetadata({ ...redbox, ZCODE_REDBOX_IDENTITY: "0" }));
  assert.doesNotThrow(() => validateBuildIdentity(metadata, metadata));
  assert.throws(() => validateBuildIdentity(metadata, official));
  assert.throws(() => validateBuildIdentity(official, metadata));
  for (const property of [
    "productVersion",
    "buildCommitId",
    "appVersion",
    "minCompatibleVersion",
    "productFlavor",
    "buildTime",
  ]) {
    assert.throws(() => validateBuildIdentity({ ...metadata, [property]: "wrong" }, metadata));
  }
});

test("I03: Redbox keeps the compatibility barrier but cannot request official installers", async () => {
  const main = await desktop("src/main/index.ts");
  assert.match(main, /ZCODE_PRODUCT_FLAVOR !== "preview" && !skipForceUpdateForLocalDevRuntime/);
  assert.match(main, /enabled: ZCODE_PRODUCT_FLAVOR === "production" && ZCODE_AUTO_UPDATE_ENABLED/);
  assert.match(main, /ZCODE_PRODUCT_FLAVOR !== "redbox"\) \{\s*registerDeepLinkProtocol/);
  const guard = await desktop("src/main/forceUpdateGuard.ts");
  const branch = guard.slice(
    guard.indexOf('if (ZCODE_PRODUCT_FLAVOR === "redbox")'),
    guard.indexOf("const action = await showForceUpdatePrompt"),
  );
  assert.match(branch, /dialog\.showMessageBox/);
  assert.match(branch, /app\.quit\(\)/);
  assert.match(branch, /return \{ blocked: true, requirement \}/);
  assert.doesNotMatch(branch, /requestForceAutoUpdate|openExternal/);
  for (const file of ["tsup.config.ts", "vite.config.ts"]) {
    const source = await desktop(file);
    assert.match(
      source,
      /__ZCODE_PRODUCT_VERSION__: JSON.stringify\(buildMetadata.productVersion\)/,
    );
    assert.match(source, /__ZCODE_VERSION__: JSON.stringify\(buildMetadata.appVersion\)/);
  }
  const settings = await desktop("../ui/src/settingsPageHelpers.tsx");
  const preferences =
    settings.match(
      /isDesktop && ZCODE_DESKTOP_UPDATE_PREFERENCES_SUPPORTED \? \(([\s\S]*?)\) : null\}/,
    )?.[1] ?? "";
  assert.match(preferences, /searchId="settings.receivePreviewUpdates"/);
  assert.match(preferences, /searchId="settings.autoDownloadAndInstallUpdates"/);
  assert.doesNotMatch(preferences, /settings.desktopChromiumHardwareAcceleration/);
  const renderer = await desktop("vite.config.ts");
  assert.match(renderer, /transformIndexHtml/);
  assert.match(renderer, /desktopProductIdentities.redbox.productName/);
  const builder = await desktop("electron-builder.config.js");
  assert.match(builder, /verifyUpdateCodeSignature: true/);
  assert.match(builder, /protocols: isRedbox\s*\? \[\]/);
  assert.match(builder, /fileAssociations: isRedbox\s*\? \[\]/);
  const installer = await desktop("build/installer.nsh");
  assert.ok(installer.includes(appId));
  assert.match(installer, /!define \/redef APP_FILENAME "ZCode Redbox 1512711852"/);
  assert.match(installer, /redboxInstallConflict/);
});
