import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveDesktopProductFlavor } from "./desktop-product-identity.mjs";

const require = createRequire(import.meta.url);
const moduleDir = import.meta.dirname;

function findPackageDir(packageName, startDirs) {
  for (const startDir of startDirs) {
    let currentDir = resolve(startDir);

    while (true) {
      const packageJsonPath = resolve(currentDir, "package.json");
      if (existsSync(packageJsonPath)) {
        try {
          const packageJson = readJson(packageJsonPath);
          if (packageJson.name === packageName) {
            return currentDir;
          }
        } catch {
          // ignore invalid package.json and continue walking up
        }
      }

      const parentDir = resolve(currentDir, "..");
      if (parentDir === currentDir) {
        break;
      }
      currentDir = parentDir;
    }
  }

  throw new Error(`Unable to find package directory for ${packageName}`);
}

const desktopDir = findPackageDir("@zcode/desktop", [
  moduleDir,
  resolve(moduleDir, ".."),
  process.cwd(),
]);
const workspaceDir = resolve(desktopDir, "../..");
const metadataDir = resolve(desktopDir, "out/metadata");
const metadataPath = resolve(metadataDir, "build-meta.json");

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf-8"));
}

function normalizeVersion(version) {
  if (typeof version !== "string" || version.length === 0) {
    return "unknown";
  }

  const normalized = version.replace(/^[^\d]*/, "");
  return normalized || version;
}

function resolveInstalledPackageVersion(packageName, fallbackVersion) {
  try {
    const packageJsonPath = require.resolve(`${packageName}/package.json`, { paths: [desktopDir] });
    return normalizeVersion(readJson(packageJsonPath).version);
  } catch {
    return normalizeVersion(fallbackVersion);
  }
}

function resolveCommitId(full) {
  try {
    return execSync(full ? "git rev-parse HEAD" : "git rev-parse --short=8 HEAD", {
      cwd: workspaceDir,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    if (full) throw new Error("Redbox builds require a Git checkout");
    return process.env.ZCODE_COMMIT ?? "unknown";
  }
}

// 个人发行版本同时写入 Windows 文件资源；只接受规范的正式版本，不做宽松截断。
function productVersionFor(flavor, appVersion, raw) {
  if (flavor !== "redbox") {
    if (raw) throw new Error("ZCODE_PRODUCT_VERSION requires the Redbox identity");
    return appVersion;
  }
  if (
    typeof raw !== "string" ||
    !/^[1-9]\d{0,4}\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/.test(raw) ||
    raw.split(".").some((part) => Number(part) > 65535)
  ) {
    throw new Error("Expected a stable Redbox version >= 1.0.0 with 16-bit components");
  }
  return raw;
}

export function collectBuildMetadata(env = process.env) {
  const rootPackageJson = readJson(resolve(workspaceDir, "package.json"));
  const desktopPackageJson = readJson(resolve(desktopDir, "package.json"));

  const productFlavor = resolveDesktopProductFlavor(env);
  const appVersion = normalizeVersion(rootPackageJson.version);
  const productVersion = productVersionFor(productFlavor, appVersion, env.ZCODE_PRODUCT_VERSION);
  return {
    appVersion,
    productFlavor,
    productVersion,
    minCompatibleVersion: normalizeVersion(
      rootPackageJson.zcodeCompatibility?.minCompatibleVersion ?? rootPackageJson.version,
    ),
    buildCommitId: resolveCommitId(productFlavor === "redbox"),
    buildTime: new Date().toISOString(),
    electronBuilderVersion: resolveInstalledPackageVersion(
      "electron-builder",
      desktopPackageJson.devDependencies?.["electron-builder"],
    ),
  };
}

export function readBuildMetadata() {
  if (!existsSync(metadataPath)) {
    return null;
  }

  try {
    const metadata = readJson(metadataPath);
    if (metadata.productFlavor === "redbox") return metadata;
    return {
      ...metadata,
      minCompatibleVersion:
        typeof metadata.minCompatibleVersion === "string" &&
        metadata.minCompatibleVersion.length > 0
          ? normalizeVersion(metadata.minCompatibleVersion)
          : normalizeVersion(metadata.appVersion),
    };
  } catch {
    return null;
  }
}

// 避免复用另一种身份或旧提交遗留的 out/metadata，尤其不能将个人包标成官方版本。
export function validateBuildIdentity(cached, expected) {
  if (cached.productFlavor !== "redbox" && expected.productFlavor !== "redbox") return;
  for (const key of [
    "productFlavor",
    "productVersion",
    "appVersion",
    "minCompatibleVersion",
    "buildCommitId",
  ]) {
    if (cached[key] !== expected[key]) throw new Error(`Stale desktop build metadata: ${key}`);
  }
  if (typeof cached.buildTime !== "string" || !Number.isFinite(Date.parse(cached.buildTime)))
    throw new Error("Invalid Redbox build time");
  if (!/^[0-9a-f]{40}$/.test(expected.buildCommitId))
    throw new Error("Missing Redbox build commit");
}

export function getBuildMetadata() {
  const cached = readBuildMetadata();
  const current = collectBuildMetadata();
  if (!cached && current.productFlavor === "redbox" && existsSync(metadataPath))
    throw new Error("Unreadable Redbox build metadata");
  validateBuildIdentity(cached ?? current, current);
  // 兼容原先未包含 productVersion 的上游构建缓存。
  return cached
    ? { ...cached, productVersion: cached.productVersion ?? cached.appVersion }
    : current;
}

export function writeBuildMetadata() {
  // About 之前分别在 tsup、vite 里各算一份 commit 和时间。
  // 问题原因：两次构建是独立进程，时间点天然不一致；后面再打包时，最终安装包里展示的信息也不一定对应同一次产物。
  // 这里先统一落盘成 build-meta.json，再让构建和运行时都复用同一份数据，保证 about 可追溯。
  const metadata = collectBuildMetadata();
  mkdirSync(metadataDir, { recursive: true });
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf-8");
  return metadata;
}

export function getBuildMetadataPath() {
  return metadataPath;
}

const entryFilePath = process.argv[1] ? resolve(process.argv[1]) : null;
const currentFilePath = fileURLToPath(import.meta.url);

if (entryFilePath === currentFilePath) {
  const metadata = writeBuildMetadata();
  process.stdout.write(`[build-meta] wrote ${metadataPath}\n`);
  process.stdout.write(
    `[build-meta] commit=${metadata.buildCommitId} time=${metadata.buildTime}\n`,
  );
}
