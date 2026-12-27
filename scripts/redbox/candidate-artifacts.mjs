// I04–05: audit short-lived Windows candidates only. Never produce an updater feed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, copyFile, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  collectBuildMetadata,
  getBuildMetadataPath,
  validateBuildIdentity,
} from "../../packages/desktop/scripts/build-metadata.mjs";
import { resolveDesktopProductIdentity } from "../../packages/desktop/scripts/desktop-product-identity.mjs";

const run = promisify(execFile);
const desktop = resolve(import.meta.dirname, "../../packages/desktop");
const appId = "io.github.zcodefork1512711852.redbox";
const productName = "ZCode Redbox";
const version = "1.0.0";

export function checkCandidateSource(env) {
  assert.equal(env.GITHUB_REPOSITORY_ID, "1512711852");
  assert.equal(env.GITHUB_REPOSITORY_OWNER_ID, "316807651");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.ok(["refs/heads/main", "refs/heads/feature/redbox-identity"].includes(env.GITHUB_REF));
  assert.match(env.SOURCE_COMMIT, /^[0-9a-f]{40}$/);
  assert.equal(env.SOURCE_COMMIT, env.GITHUB_SHA, "Candidate must match this run's event SHA");
  return env.SOURCE_COMMIT;
}

export function checkReplay(ndjson) {
  const rows = ndjson
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 1, "Expected exactly one isolated Electron case");
  assert.equal(
    rows[0].title,
    "does not reuse a gateway key, discovers with the draft key and keeps manual add available",
  );
  assert.equal(rows[0].status, "passed");
  assert.equal(rows[0].passed, true);
}

function checkMetadata(meta, sha) {
  assert.equal(meta.productFlavor, "redbox");
  assert.equal(meta.productVersion, version);
  assert.equal(meta.appVersion, "4.2.0");
  assert.match(meta.minCompatibleVersion, /^\d+\.\d+\.\d+$/);
  assert.match(meta.buildCommitId, /^[0-9a-f]{40}$/);
  assert.equal(meta.buildCommitId, sha);
}

export function checkEmbeddedMetadata(pkg, embedded, external, sha) {
  assert.equal(pkg.name, "zcode-redbox-1512711852");
  assert.equal(pkg.productName, productName);
  assert.equal(pkg.version, version);
  assert.equal(pkg.zcodeProductFlavor, "redbox");
  checkMetadata(embedded, sha);
  assert.deepEqual(embedded, external, "Stale build metadata in app.asar");
}

async function requireFile(path) {
  const stat = await lstat(path);
  assert.ok(stat.isFile() && stat.size > 0, `Missing/empty candidate file: ${basename(path)}`);
  return stat.size;
}

export async function describeFile(path) {
  const size = await requireFile(path);
  const stream = createReadStream(path);
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  assert.equal(stream.bytesRead, size, "File changed during hashing");
  return { name: basename(path), size, sha256: hash.digest("hex") };
}

export function createCandidateReport(meta, files) {
  return {
    candidate: true,
    signed: false,
    automaticInstall: false,
    repositoryId: "1512711852",
    ownerId: "316807651",
    appId,
    productName,
    productVersion: meta.productVersion,
    appVersion: meta.appVersion,
    sourceCommit: meta.buildCommitId,
    platform: "win32",
    arch: "x64",
    files,
  };
}

async function verifyBuild(sha) {
  const identity = resolveDesktopProductIdentity();
  assert.equal(identity.appId, appId);
  assert.equal(identity.productName, productName);
  // 必须读本轮实际构建落盘的文件，不允许 getBuildMetadata 缺省生成的值替代它。
  const metadata = JSON.parse(await readFile(getBuildMetadataPath(), "utf8"));
  checkMetadata(metadata, sha);
  validateBuildIdentity(metadata, collectBuildMetadata());
  return metadata;
}

const requiredEntries = [
  `${productName}.exe`,
  "resources/app.asar",
  "resources/THIRD-PARTY-NOTICES.md",
];

export function checkZipListing(listing) {
  const paths = new Set(
    Array.from(listing.matchAll(/^Path = (.+)$/gm), ([, path]) => path.replaceAll("\\", "/")),
  );
  for (const file of requiredEntries) assert.ok(paths.has(file), `Missing ZIP entry: ${file}`);
}

async function assemble(metadata, env, sevenZip) {
  const dist = join(desktop, "dist");
  const unpacked = join(dist, "win-unpacked");
  const installer = join(dist, `${productName}-${version}-win-x64.exe`);
  const asar = join(unpacked, "resources", "app.asar");
  await requireFile(installer);
  for (const file of requiredEntries) await requireFile(join(unpacked, file));
  const { extractFile } = createRequire(join(desktop, "package.json"))("@electron/asar");
  const embedded = (path) => JSON.parse(extractFile(asar, path).toString("utf8"));
  checkEmbeddedMetadata(
    embedded("package.json"),
    embedded(join("out", "metadata", "build-meta.json")),
    metadata,
    env.GITHUB_SHA,
  );

  // A pre-existing directory could contain a stale ZIP which 7z a would update rather than replace.
  const output = join(dist, "redbox-candidate");
  await mkdir(output);
  const stem = `ZCode-Redbox-${version}-${env.GITHUB_SHA.slice(0, 8)}-Win-x64`;
  const paths = {
    zip: join(output, `${stem}-portable.zip`),
    setup: join(output, `${stem}-setup.exe`),
    manifest: join(output, "candidate-manifest.json"),
    sums: join(output, "SHA256SUMS.txt"),
  };
  // Do not add the win-unpacked directory or collect files from the parent dist directory.
  await run(sevenZip, ["a", "-tzip", "-mx=5", "-bsp0", "-bb0", paths.zip, ".\\*"], {
    cwd: unpacked,
  });
  await run(sevenZip, ["t", "-bsp0", paths.zip]);
  const listing = await run(sevenZip, [
    "l",
    "-slt",
    "-sccUTF-8",
    paths.zip,
    ...requiredEntries.map((file) => file.replaceAll("/", "\\")),
  ]);
  checkZipListing(listing.stdout);
  await copyFile(installer, paths.setup);
  const files = [await describeFile(paths.zip), await describeFile(paths.setup)];
  const report = createCandidateReport(metadata, files);
  await writeFile(paths.manifest, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  const records = [...files, await describeFile(paths.manifest)];
  const sums = records.map((f) => `${f.sha256}  ${f.name}\n`).join("");
  await writeFile(paths.sums, sums, { flag: "wx" });
  await appendFile(
    env.GITHUB_STEP_SUMMARY,
    `### ${productName} ${version}: unsigned candidate only, no automated install\n\nSource ${env.GITHUB_SHA} / upstream ${metadata.appVersion}\n\n\`\`\`\n${sums}\`\`\`\n`,
  );
  await appendFile(
    env.GITHUB_OUTPUT,
    Object.entries(paths)
      .map(([key, path]) => `${key}=${path}\n`)
      .join(""),
  );
}

async function main(mode, env) {
  assert.equal(env.GITHUB_ACTIONS, "true", "Candidate commands are restricted to GitHub Actions");
  assert.equal(process.platform, "win32");
  assert.equal(process.arch, "x64");
  const sha = checkCandidateSource(env);
  const { stdout } = await run("git", ["rev-parse", "HEAD"]);
  assert.equal(stdout.trim(), sha);
  if (mode === "source") {
    const ref = await run("git", ["ls-remote", "--exit-code", "--refs", "origin", env.GITHUB_REF]);
    assert.equal(ref.stdout.trim(), `${sha}\t${env.GITHUB_REF}`, "Selected branch has advanced");
    return;
  }
  if (mode === "replay") {
    checkReplay(await readFile(join(env.RUNNER_TEMP, "m1-replay", "test-results.ndjson"), "utf8"));
    return;
  }
  assert.ok(mode === "metadata" || mode === "assemble");
  assert.equal(env.ZCODE_ENABLE_WINDOWS_SIGN, "0");
  assert.equal(env.CSC_IDENTITY_AUTO_DISCOVERY, "false");
  assert.equal(env.ZCODE_AUTO_UPDATE, "0");
  const metadata = await verifyBuild(sha);
  const sevenZip = join(env.ProgramFiles, "7-Zip", "7z.exe");
  await requireFile(sevenZip);
  if (mode === "assemble") await assemble(metadata, env, sevenZip);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv[2], process.env);
}
