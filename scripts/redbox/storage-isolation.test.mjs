// I02 engineering gate. Every probe is a fresh Node 24 process with an isolated home.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const probe = fileURLToPath(new URL("./storage-probe.mjs", import.meta.url));
const source = (name) => readFile(new URL(`../../packages/${name}`, import.meta.url), "utf8");
async function fixture(t) {
  const parent = await realpath(tmpdir());
  const home = await mkdtemp(join(parent, "redbox-I02-"));
  t.after(async () => {
    const target = await realpath(home);
    assert.equal(target, home);
    assert.equal(dirname(target), parent);
    assert.match(basename(target), /^redbox-I02-[a-zA-Z0-9]+$/);
    await rm(target, { recursive: true, force: true });
  });
  const official = join(home, ".zcode");
  const legacy = join(home, ".zcode-redbox");
  const root = join(home, ".zcode-redbox-1512711852", ".zcode");
  const sentinels = new Map();
  for (const directory of [official, join(legacy, ".zcode")]) {
    await mkdir(join(directory, "v2"), { recursive: true });
    sentinels.set(
      join(directory, "v2", "setting.json"),
      JSON.stringify({
        dataBaseDir: join(home, "official-custom"),
        uiLocale: "en-US",
        desktopChromiumHardwareAccelerationEnabled: true,
      }),
    );
    sentinels.set(join(directory, "v2", "credentials.json"), "{}");
    sentinels.set(join(directory, "AGENTS.md"), "not the Redbox fixture");
  }
  for (const [path, value] of sentinels) await writeFile(path, value);
  async function run(flavor, step) {
    const child = spawnSync(process.execPath, [probe, home, flavor, step], {
      cwd: home,
      encoding: "utf8",
      timeout: 15000,
      env: {
        SystemRoot: process.env.SystemRoot,
        TEMP: parent,
        TMP: parent,
        HOME: home,
        USERPROFILE: home,
        ZCODE_PRODUCT_FLAVOR: "redbox",
        ZCODE_DESKTOP_HOME_DIR: legacy,
        ZCODE_DATA_BASE_DIR: legacy,
        ZCODE_HOME: official,
        ZCODE_CREDENTIALS_FILE: join(official, "v2", "credentials.json"),
      },
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, `${flavor}/${step}: ${child.stderr}`);
    for (const [path, value] of sentinels) assert.equal(await readFile(path, "utf8"), value);
  }
  return { home, root, official, run };
}

test("I02 Redbox: independent restarts, locale, hardware, credentials, Agent and cleanup roots", async (t) => {
  const { home, root, run } = await fixture(t);
  await mkdir(join(root, "v2"), { recursive: true });
  await writeFile(
    join(root, "v2", "setting.json"),
    JSON.stringify({
      dataBaseDir: home,
      uiLocale: "ja-JP",
      desktopChromiumHardwareAccelerationEnabled: false,
    }),
  );
  await run("redbox", "initial");
  await run("redbox", "restart");
});

for (const flavor of ["preview", "production"]) {
  test(`I02 ${flavor}: shell identity cannot change the build; ordinary bootstrap and custom root are preserved`, async (t) => {
    const { run } = await fixture(t);
    await run(flavor, "ordinary");
  });
}

for (const location of ["base", "root", "v2", "credential"]) {
  test(`I02 Redbox: reject redirected ${location} before first access`, async (t) => {
    const { root, official, run } = await fixture(t);
    if (location === "credential") {
      await mkdir(join(root, "v2"), { recursive: true });
      await link(join(official, "v2", "credentials.json"), join(root, "v2", "credentials.json"));
    } else {
      const redirect = { base: dirname(root), root, v2: join(root, "v2") }[location];
      await mkdir(dirname(redirect), { recursive: true });
      await symlink(official, redirect, process.platform === "win32" ? "junction" : "dir");
    }
    await run("redbox", "redirect");
  });
}

test("I02 deployment: enforce the policy after command overrides and before either launch", async () => {
  for (const [path, merged, launch] of [
    [
      "services/src/zcode-agent/zcodeAgentProcessManager.ts",
      "...effectiveCommand.env",
      "await spawnWindowsRuntimeHost(",
    ],
    [
      "desktop/src/host/database-startup/storagePreparationProcesses.ts",
      "...command.env",
      "new Worker(entry",
    ],
  ]) {
    const text = await source(path);
    const assignment = text.indexOf(merged, text.indexOf("const childEnv ="));
    const bind = text.indexOf("applyProductStorageEnv(childEnv, true)", assignment);
    const spawn = text.indexOf(launch, assignment);
    assert.ok(assignment >= 0 && assignment < bind && bind < spawn, path);
    assert.match(text.slice(spawn), /env: childEnv/);
  }
});

test("I02 user-level stores resolve through the product namespace, not the official .zcode", async () => {
  for (const name of [
    "commands/commandsService",
    "skills/skillsService",
    "hooks/hooksService",
    "subagents/subagentStorage",
    "subagents/subagentsService",
    "memory/memoryService",
    "plugin-sync/pluginSyncService",
    "skill-sync/skillSyncService",
    "settings-sync/settingsSyncService",
    "mcp-sync/mcpSyncService",
    "feedback/compactLogArchive",
    "data-sync/skillDataSync",
    "data-sync/commandDataSync",
    "data-sync/hookDataSync",
    "zcode-agent/zcodeTaskServiceAdapter",
    "zcode-agent/modelTrajectoryFileTail",
    "runtime-tools/providerRuntimeResolver",
    "node",
  ]) {
    const text = await source(`services/src/${name}.ts`);
    assert.match(text, /getUserZCodeRootDir\(/, name);
    assert.doesNotMatch(
      text,
      /(?:resolvePath|join)\((?:homedir\(\)|resolveUserHomeDir\([^)]*\)|home),\s*"\.zcode"/,
      name,
    );
  }
});
