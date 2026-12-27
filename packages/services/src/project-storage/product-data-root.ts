import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { ZCODE_PRODUCT_FLAVOR, ZCODE_REDBOX_DATA_BASE_DIR_NAME } from "@zcode/shared";

let _dataBaseDir: string | null = null;
const isRedbox = ZCODE_PRODUCT_FLAVOR === "redbox";
const envDataBaseDir = isRedbox ? null : process.env.ZCODE_DATA_BASE_DIR?.trim() || null;
// Windows 上 HOME 可能来自 Git Bash。个人版由原生用户目录确定固定根，不能用 shell 覆盖。
const defaultDataBaseDir = isRedbox
  ? join(homedir(), ZCODE_REDBOX_DATA_BASE_DIR_NAME)
  : process.env.HOME?.trim() || homedir();

// 在日志、凭据与 Worker 初始化前只检查一次现存入口。按父到子执行 lstat，
// 遇到目录链接（含 Windows junction）、关键文件硬链接或不可访问路径时不跟随也不回退。
// 这不是递归扫描；用户项目与插件内部的链接仍由各自的访问策略管理。
if (isRedbox) {
  if (!isAbsolute(defaultDataBaseDir)) throw new Error("redbox_data_root_not_absolute");
  const root = join(defaultDataBaseDir, ".zcode");
  for (const path of [
    defaultDataBaseDir,
    root,
    ...["v2", "cli", "plugins", "agents", "skills", "commands", "security", "AGENTS.md"].map(
      (name) => join(root, name),
    ),
    ...["logs", "setting.json", "credentials.json", "tasks-index.sqlite"].map((name) =>
      join(root, "v2", name),
    ),
    ...["config.json", "db", "log", "debug", "rollout", "plugins", "memories"].map((name) =>
      join(root, "cli", name),
    ),
    join(root, "cli", "db", "db.sqlite"),
  ]) {
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && (entry.isSymbolicLink() || (entry.isFile() && entry.nlink > 1))) {
      throw new Error("redbox_data_root_redirect_rejected");
    }
  }
}

/** 普通版的 Dev 实例及语言引导使用独立 home；Redbox 不允许覆盖其引导位置。 */
export function getProductBootstrapSettingsFile(
  homePath: string = process.env.ZCODE_DESKTOP_HOME_DIR?.trim() ||
    process.env.HOME?.trim() ||
    process.env.USERPROFILE?.trim() ||
    homedir(),
): string {
  return join(getUserZCodeRootDir(homePath), "v2", "setting.json");
}

/**
 * 必须在合并 shell、宿主、部署命令之后执行。Windows spawn 对同名大小写键只取首项，
 * 不能只覆盖大写键。仅 CLI 子进程树改写 home，主进程 / Host 仍使用真实用户目录。
 */
export function applyProductStorageEnv(env: NodeJS.ProcessEnv, agent = false): void {
  if (!isRedbox) return;
  for (const key of Object.keys(env)) {
    if (
      /^ZCODE_(?:HOME|DATA_BASE_DIR|DESKTOP_HOME_DIR|STORAGE_DIR|CREDENTIALS_FILE|CREDENTIAL_SECRET(?:_FILE)?|SESSION_DB(?:_PATH)?|LOG_DIR|REMOTE_ASSET_CACHE_DIR|CUA_HELPER_INSTALL_VARIANT)$/i.test(
        key,
      ) ||
      (agent && /^(?:HOME|USERPROFILE)$/i.test(key))
    ) {
      delete env[key];
    }
  }
  const root = getZCodeDataRootDir();
  env.ZCODE_DATA_BASE_DIR = getDataBaseDir();
  env.ZCODE_HOME = root;
  if (!agent) return;
  env.HOME = getDataBaseDir();
  env.USERPROFILE = getDataBaseDir();
  env.ZCODE_STORAGE_DIR = root;
  // Worker 的 env 对 os.homedir() 未必生效；与实际 Agent 和 Host 证据查询共享绝对路径。
  env.ZCODE_SESSION_DB_PATH = getProductAgentSessionDbPath();
  env.ZCODE_LOG_DIR = join(root, "cli", "log");
}

export function getProductAgentSessionDbPath(): string {
  return join(getZCodeDataRootDir(), "cli", "db", "db.sqlite");
}

/** Set the base directory for app data (replaces homedir() prefix). */
export function setDataBaseDir(dir: string | null): void {
  const trimmed = dir?.trim() || null;
  if (isRedbox) {
    // 个人版不支持任意根；即使输入等价，也不保留调用方传入的相对路径。
    if (trimmed && resolve(trimmed) !== defaultDataBaseDir) {
      throw new Error("redbox_custom_data_base_dir_rejected");
    }
    return;
  }
  _dataBaseDir = trimmed;
}

/**
 * Get the current base directory. Redbox 始终使用自己的固定命名空间；普通产品保留
 * ZCODE_DATA_BASE_DIR 的既有语义。模块加载时不让外部变量污染 Redbox 默认值。
 */
export function getDataBaseDir(): string {
  if (_dataBaseDir) return _dataBaseDir;
  if (envDataBaseDir) return envDataBaseDir;
  // 服务实例会启动后台刷新任务；若每次调用都动态读取 HOME，
  // 测试或宿主切换环境变量后，旧实例可能把数据写到新实例目录。
  return defaultDataBaseDir;
}

/** {dataBaseDir}/.zcode */
export function getZCodeDataRootDir(): string {
  return join(getDataBaseDir(), ".zcode");
}

/** 产品级用户 ZCode 根；Redbox 与真实 HOME 下的官方 .zcode 分离。 */
export function getUserZCodeRootDir(
  homePath: string = resolveAgentUserInstructionsHomeDir(),
): string {
  return isRedbox ? getZCodeDataRootDir() : join(homePath, ".zcode");
}

/** {dataBaseDir}/.zcode/v2 */
export function getAppConfigDir(): string {
  return join(getZCodeDataRootDir(), "v2");
}

/**
 * Agent 侧用户级默认指令（个性化）文件的 home 解析；Redbox 与 CLI 子进程 home 一致。
 * 对普通版：
 * 必须与 CLI adapter（apps/zcode-cli/packages/adapters/src/context/index.ts 的
 * resolveUserHomeDir）保持完全一致：只认 HOME/USERPROFILE。不能改用
 * ZCODE_DATA_BASE_DIR（CLI 读该文件时忽略它）或 ZCODE_DESKTOP_HOME_DIR
 * （agent 子进程不认），否则 App 写的文件和 Agent 读的文件会分叉。
 */
export function resolveAgentUserInstructionsHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  if (isRedbox) return getDataBaseDir();
  const envHome = env.HOME?.trim() || env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

/** `{home}/.zcode/AGENTS.md`：用户自定义指令（个性化）的唯一事实源文件。 */
export function getAgentUserInstructionsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveAgentUserInstructionsHomeDir(env), ".zcode", "AGENTS.md");
}
