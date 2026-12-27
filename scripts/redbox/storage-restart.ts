// I02: run with pnpm exec tsx scripts/redbox/storage-restart.ts on a disposable runner.
// Two independent processes ensure that the bootstrap pointer is tested across restarts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.env.GITHUB_ACTIONS, "true", "Use a disposable CI runner only");
const home = process.argv[2] ?? (await mkdtemp(join(tmpdir(), "redbox-storage-")));
const base = join(home, ".zcode-redbox-1512711852");
const root = join(base, ".zcode");
const official = join(home, ".zcode");
const legacy = join(home, ".zcode-redbox", ".zcode");
const pointer = join(root, "v2", "setting.json");
const marker = "Redbox: isolated instructions";
const sentinels = [official, legacy].flatMap((directory) => [
  join(directory, "v2", "setting.json"),
  join(directory, "v2", "credentials.json"),
  join(directory, "AGENTS.md"),
]);
if (!process.argv[2]) {
  for (const directory of [official, legacy, root]) {
    await mkdir(join(directory, "v2"), { recursive: true });
  }
  for (const name of sentinels) await writeFile(name, "{}\n");
  await writeFile(
    pointer,
    JSON.stringify({
      dataBaseDir: home,
      uiLocale: "ja-JP",
      desktopChromiumHardwareAccelerationEnabled: false,
    }),
  );
  for (const step of ["initial", "restart"]) {
    const child = spawnSync(
      process.execPath,
      [...process.execArgv, fileURLToPath(import.meta.url), home, step],
      {
        env: {
          ...process.env,
          HOME: home,
          USERPROFILE: home,
          ZCODE_DESKTOP_HOME_DIR: legacy,
          ZCODE_DATA_BASE_DIR: home,
          ZCODE_HOME: official,
          ZCODE_STORAGE_DIR: official,
          ZCODE_CREDENTIALS_FILE: sentinels[1],
          ZCODE_CREDENTIAL_SECRET_FILE: sentinels[1],
          ZCODE_LOG_DIR: legacy,
          ZCODE_SESSION_DB_PATH: legacy,
        },
        stdio: "inherit",
      },
    );
    assert.ifError(child.error);
    assert.equal(child.status, 0, step);
    for (const name of sentinels) assert.equal(await readFile(name, "utf8"), "{}\n");
  }
  console.info("I02: isolated Host settings bootstrap, Agent environment and restart passed");
} else {
  assert.equal(homedir(), home, "Abort before importing services unless home is isolated");
  Object.assign(globalThis, { __ZCODE_PRODUCT_FLAVOR__: "redbox", __ZCODE_ENV__: "production" });
  const paths = await import("../../packages/services/src/paths.js");
  assert.equal(paths.getDataBaseDir(), base);
  assert.equal(paths.getCredentialsFilePath(), join(root, "v2", "credentials.json"));
  const { applyEarlyDataBaseDirBootstrap, resolveBootstrapSettingsFile } =
    await import("../../packages/desktop/src/main/desktopDataBaseDirBootstrap.js");
  const { readBootstrapApplicationLocale } =
    await import("../../packages/desktop/src/main/desktopApplicationLocaleBootstrap.js");
  const { applyEarlyChromiumHardwareAccelerationBootstrap } =
    await import("../../packages/desktop/src/main/desktopChromiumHardwareAccelerationBootstrap.js");
  applyEarlyDataBaseDirBootstrap();
  assert.equal(resolveBootstrapSettingsFile(), pointer);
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
  for (const key of [
    "ZCODE_CREDENTIALS_FILE",
    "ZCODE_CREDENTIAL_SECRET_FILE",
    "ZCODE_DESKTOP_HOME_DIR",
  ]) {
    assert.equal(process.env[key], undefined);
  }
  assert.equal(process.env.HOME, home);
  assert.equal(process.env.USERPROFILE, home);
  assert.equal(process.env.ZCODE_HOME, root);
  assert.equal(process.env.ZCODE_DATA_BASE_DIR, base);
  assert.equal(paths.getTasksIndexDatabasePath(), join(root, "v2", "tasks-index.sqlite"));
  assert.equal(paths.getUserZCodeRootDir(), root);
  assert.equal(paths.getProviderWorkspaceConfigDir(), join(root, "cli"));
  const child: NodeJS.ProcessEnv = {
    ...process.env,
    Home: home,
    zcode_session_db: official,
    Zcode_credentials_File: legacy,
    ZCODE_STORAGE_DIR: official,
    UserProfile: legacy,
  };
  paths.applyProductStorageEnv(child, true);
  assert.equal(child.HOME, base);
  assert.equal(child.USERPROFILE, base);
  assert.equal(child.ZCODE_STORAGE_DIR, root);
  assert.equal(child.ZCODE_LOG_DIR, join(root, "cli", "log"));
  assert.equal(child.ZCODE_SESSION_DB_PATH, join(root, "cli", "db", "db.sqlite"));
  for (const key of ["Home", "UserProfile", "Zcode_credentials_File", "zcode_session_db"])
    assert.equal(child[key], undefined);
  const { createSettingServiceWithMigrations } =
    await import("../../packages/services/src/setting/settingService.js");
  let shared = false;
  const { service, migrateDesktopDataBaseDir } = createSettingServiceWithMigrations({
    shareCredentialKeyWithDataRoot: async () => {
      shared = true;
    },
  });
  for (const external of [home, legacy, join(home, "Programs", "ZCode Redbox")]) {
    assert.throws(() => paths.setDataBaseDir(external));
    await assert.rejects(migrateDesktopDataBaseDir(external));
    await assert.rejects(service.updateDataBaseDir(external));
    await assert.rejects(service.update({ dataBaseDir: external }));
  }
  assert.equal(shared, false);
  assert.equal((await service.get()).dataBaseDir, undefined);
  if (process.argv[3] === "initial") {
    assert.equal((await service.getUserInstructions()).content, "");
    assert.equal((await service.saveUserInstructions(marker)).filePath, join(root, "AGENTS.md"));
    await service.update({ desktopChromiumHardwareAccelerationEnabled: false });
  }
  assert.equal((await service.getUserInstructions()).content, marker);
  assert.equal(JSON.parse(await readFile(pointer, "utf8")).dataBaseDir, undefined);
  assert.equal(paths.getDataBaseDir(), base);
}
