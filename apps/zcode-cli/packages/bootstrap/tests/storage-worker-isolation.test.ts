import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// 不打开实际数据库，不允许测试探查本机 CLI 配置。
const ports = vi.hoisted(() => ({
  config: vi.fn(({ env }) => ({
    config: { storage: { sessionDbPath: env.ZCODE_SESSION_DB_PATH } },
  })),
  prepare: vi.fn(async () => {}),
}));
vi.mock("@zcode/adapters/config", async (load) => ({
  ...(await load<typeof import("@zcode/adapters/config")>()),
  createConfig: ports.config,
}));
vi.mock("../src/zcode-protocol/storage-startup.js", () => ({
  prepareProtocolStartupStorage: ports.prepare,
  openProtocolStartupStorage: vi.fn(),
}));
import { runZCodeProtocolAgent } from "../src/zcode-protocol-entrypoint.js";

describe("prepare-storage configuration isolation", () => {
  const base = resolve("synthetic 个人版", ".zcode-redbox-1512711852");
  const root = join(base, ".zcode");
  const db = join(root, "cli", "db", "db.sqlite");
  it("never loads or migrates the OS profile when Host supplies absolute storage paths", async () => {
    const env = { ZCODE_DATA_BASE_DIR: base, ZCODE_SESSION_DB_PATH: db, ZCODE_HOME: root };
    await runZCodeProtocolAgent({ env, prepareStorageOnly: true });
    expect(ports.config).toHaveBeenLastCalledWith({ env, skipUserConfig: true });
    expect(ports.prepare).toHaveBeenLastCalledWith(expect.objectContaining({ dbPath: db }));
  });
  it("rejects a missing or redirected isolated DB before any config lookup", async () => {
    ports.config.mockClear();
    for (const path of [undefined, "relative.sqlite", resolve("legacy.db")]) {
      const env = { ZCODE_DATA_BASE_DIR: base, ZCODE_HOME: root, ZCODE_SESSION_DB_PATH: path };
      await expect(runZCodeProtocolAgent({ env, prepareStorageOnly: true })).rejects.toThrow(
        "isolated storage",
      );
    }
    expect(ports.config).not.toHaveBeenCalled();
  });
  it("retains other products' explicit DB and config options", async () => {
    const env = {
      ZCODE_HOME: resolve("another-home"),
      ZCODE_SESSION_DB_PATH: resolve("another.sqlite"),
    };
    await runZCodeProtocolAgent({ env, prepareStorageOnly: true });
    expect(ports.config).toHaveBeenLastCalledWith({ env, skipUserConfig: false });
  });
  it("retains ordinary config and cwd resolution outside isolated mode", async () => {
    const env = { ZCODE_SESSION_DB_PATH: "relative.sqlite" };
    await runZCodeProtocolAgent({ env, prepareStorageOnly: true, cwd: root });
    expect(ports.config).toHaveBeenLastCalledWith({ env, skipUserConfig: false });
    expect(ports.prepare).toHaveBeenLastCalledWith(
      expect.objectContaining({ dbPath: join(root, "relative.sqlite") }),
    );
  });
});
