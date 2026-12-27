// Node 24 native type stripping, no Electron, package graph, key store or production data.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const [, , home, flavor, step] = process.argv;
assert.equal(homedir(), home);
assert.match(basename(home), /^redbox-I02-/);
assert.ok(["redbox", "preview", "production"].includes(flavor));
const source = (file) => new URL(`../../packages/${file}`, import.meta.url).href;
const moduleUrl = source("services/src/project-storage/product-data-root.ts");
Object.assign(globalThis, { __ZCODE_PRODUCT_FLAVOR__: flavor, __ZCODE_ENV__: "production" });
const data = (text) => `data:text/javascript,${encodeURIComponent(text)}`;
const ports = new Map([
  ["@zcode/services/node", moduleUrl],
  [
    "@zcode/shared",
    data(
      `export * from '${source("shared/src/env.ts")}'; export * from '${source("shared/src/locale.ts")}';`,
    ),
  ],
  ["./protocol.js", data("export const SUPPORTED_LOCALES = ['zh-CN','en-US','ja-JP'];")],
  [
    "@zcode/shared/credential-security",
    data(`
    export const ZCODE_CREDENTIALS_FILE_ENV = 'ZCODE_CREDENTIALS_FILE';
`),
  ],
]);
registerHooks({
  resolve(id, context, next) {
    if (ports.has(id)) return { url: ports.get(id), shortCircuit: true };
    return next(id, context);
  },
});
if (step === "redirect") {
  await assert.rejects(import(moduleUrl), /redbox_data_root_redirect_rejected/);
} else {
  const paths = await import(moduleUrl);
  const { createStorageRootsResolver } = await import(
    source("services/src/storage/adapters/rootsResolver.ts")
  );
  const { applyEarlyDataBaseDirBootstrap, resolveBootstrapSettingsFile } = await import(
    source("desktop/src/main/desktopDataBaseDirBootstrap.ts")
  );
  const { readBootstrapApplicationLocale, resolveApplicationLocaleBootstrapSettingsFile } =
    await import(source("desktop/src/main/desktopApplicationLocaleBootstrap.ts"));
  const {
    applyEarlyChromiumHardwareAccelerationBootstrap,
    resolveChromiumHardwareAccelerationSettingsFile,
  } = await import(source("desktop/src/main/desktopChromiumHardwareAccelerationBootstrap.ts"));
  const roots = createStorageRootsResolver({
    getHomeDir: () => {
      assert.notEqual(
        flavor,
        "redbox",
        "Redbox storage management must not enumerate the official root",
      );
      return home;
    },
    getDataBaseDir: paths.getDataBaseDir,
  });
  if (flavor === "redbox") {
    const base = join(home, ".zcode-redbox-1512711852");
    const root = join(base, ".zcode");
    const settings = join(root, "v2", "setting.json");
    assert.equal(paths.getAppConfigDir(), join(root, "v2"));
    assert.equal(paths.getDataBaseDir(), base);
    assert.equal(applyEarlyDataBaseDirBootstrap(), base);
    for (const getPath of [
      resolveApplicationLocaleBootstrapSettingsFile,
      resolveBootstrapSettingsFile,
      resolveChromiumHardwareAccelerationSettingsFile,
    ]) {
      assert.equal(getPath(), settings);
      assert.equal(getPath(home), settings);
    }
    assert.equal(readBootstrapApplicationLocale(), "ja-JP");
    let disabled = false;
    assert.equal(
      applyEarlyChromiumHardwareAccelerationBootstrap({
        disableHardwareAcceleration() {
          disabled = true;
        },
      }),
      false,
    );
    assert.equal(disabled, true);
    const instructions = paths.getAgentUserInstructionsFilePath({ HOME: home });
    assert.equal(instructions, join(root, "AGENTS.md"));
    if (step === "initial") await writeFile(instructions, "Redbox fixture", { flag: "wx" });
    assert.equal(await readFile(instructions, "utf8"), "Redbox fixture");
    assert.deepEqual(await roots.resolveRoots(), [
      { id: "home", path: root, hasCustomDataBaseDir: false },
    ]);
    const host = {
      HOME: home,
      USERPROFILE: home,
      Zcode_HOME: home,
      Zcode_Credentials_file: home,
      ZCODE_STORAGE_DIR: home,
      ZCODE_DATA_BASE_DIR: home,
      Zcode_Desktop_Home_Dir: home,
      ZCODE_SESSION_DB_PATH: home,
      ZCODE_LOG_DIR: home,
      ZCODE_REMOTE_ASSET_CACHE_DIR: home,
      ZCODE_CUA_HELPER_INSTALL_VARIANT: "preview",
      ZCODE_CREDENTIAL_SECRET_FILE: home,
    };
    paths.applyProductStorageEnv(host);
    assert.deepEqual(host, {
      HOME: home,
      USERPROFILE: home,
      ZCODE_HOME: root,
      ZCODE_DATA_BASE_DIR: base,
    });
    const child = {
      ...host,
      Home: home,
      UserProfile: home,
      Zcode_session_db: home,
      Zcode_credentials_File: home,
      Zcode_storage_dir: home,
      ZCODE_WORKSPACE_IDENTITY: "fixture",
      PATH: "tool-path",
    };
    paths.applyProductStorageEnv(child, true);
    paths.applyProductStorageEnv(child, true);
    assert.deepEqual(child, {
      HOME: base,
      USERPROFILE: base,
      ZCODE_HOME: root,
      ZCODE_STORAGE_DIR: root,
      ZCODE_DATA_BASE_DIR: base,
      ZCODE_SESSION_DB_PATH: join(root, "cli", "db", "db.sqlite"),
      ZCODE_LOG_DIR: join(root, "cli", "log"),
      ZCODE_WORKSPACE_IDENTITY: "fixture",
      PATH: "tool-path",
    });
    for (const external of [
      home,
      join(home, ".zcode-redbox"),
      join(home, "Programs", "ZCode Redbox"),
    ]) {
      assert.throws(() => paths.setDataBaseDir(external), /redbox_custom_data_base_dir_rejected/);
    }
    paths.setDataBaseDir(null);
    assert.equal(paths.getDataBaseDir(), base);
    assert.equal(process.env.HOME, home);
    assert.equal(process.env.USERPROFILE, home);
    assert.equal(process.env.ZCODE_CREDENTIALS_FILE, undefined);
  } else {
    const external = process.env.ZCODE_DATA_BASE_DIR;
    const original = { ...process.env };
    const defaults = { ...original };
    paths.applyProductStorageEnv(defaults, true);
    assert.deepEqual(defaults, original);
    assert.equal(paths.getDataBaseDir(), external);
    assert.equal(paths.getUserZCodeRootDir(), join(home, ".zcode"));
    assert.equal(
      paths.getProductBootstrapSettingsFile(),
      join(process.env.ZCODE_DESKTOP_HOME_DIR, ".zcode", "v2", "setting.json"),
    );
    assert.equal(resolveBootstrapSettingsFile(), join(home, ".zcode", "v2", "setting.json"));
    assert.equal(resolveChromiumHardwareAccelerationSettingsFile(), resolveBootstrapSettingsFile());
    assert.equal(
      resolveApplicationLocaleBootstrapSettingsFile(),
      paths.getProductBootstrapSettingsFile(),
    );
    assert.equal(applyEarlyDataBaseDirBootstrap(), join(home, "official-custom"));
    assert.equal(paths.getDataBaseDir(), join(home, "official-custom"));
    assert.deepEqual(
      (await roots.resolveRoots()).map(({ id }) => id),
      ["home", "dataBaseDir"],
    );
    paths.setDataBaseDir(null);
    process.env.HOME = join(home, "other");
    process.env.ZCODE_DATA_BASE_DIR = join(home, "other");
    assert.equal(paths.getDataBaseDir(), external, "ordinary environment snapshot changed");
    assert.equal(process.env.ZCODE_CREDENTIALS_FILE, undefined);
  }
}
