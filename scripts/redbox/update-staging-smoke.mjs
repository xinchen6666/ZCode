// C03: use a disposable profile, opaque synthetic bytes and the real R2-A signature verifier.
// No HTTP client, real archive, installed application, or production key is involved.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { mock } from "node:test";
import { basename, dirname, join, relative } from "node:path";
import { createRedboxUpdateVerifier } from "../../packages/desktop/src/main/redbox-update/index.ts";
import { stageRedboxPackage } from "../../packages/desktop/src/main/redbox-check/staging.ts";

const bytes = Buffer.alloc(160_003, 37);
const first = bytes.subarray(0, 33_001);
const rest = bytes.subarray(first.length);
const sentinel = Buffer.alloc(bytes.length, 42);
const digest = (data) => createHash("sha256").update(data).digest("hex");
const name = "ZCode-Redbox-1.0.2-abababab-Win-x64-portable.zip";
function createOffer() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const local = {
    productFlavor: "redbox",
    appId: "io.github.zcodefork1512711852.redbox",
    productVersion: "1.0.1",
    appVersion: "4.2.0",
    buildCommitId: "cd".repeat(20),
    platform: "win32",
    arch: "x64",
  };
  const document = {
    schema: "redbox-update-v1",
    keyId: digest(publicKey.export({ type: "spki", format: "der" })),
    repositoryId: "1512711852",
    ownerId: "316807651",
    appId: local.appId,
    productName: "ZCode Redbox",
    channel: "stable",
    productVersion: "1.0.2",
    appVersion: local.appVersion,
    sourceCommit: "ab".repeat(20),
    platform: "win32",
    arch: "x64",
    packageType: "portable-zip",
    name,
    size: bytes.length,
    sha256: digest(bytes),
  };
  const manifest = Buffer.from(`${JSON.stringify(document)}\n`);
  const signature = sign(null, manifest, privateKey);
  const tag = "redbox-v1.0.2";
  const result = createRedboxUpdateVerifier(local, [publicKey]).check({
    repository: { id: Number(document.repositoryId), owner: { id: Number(document.ownerId) } },
    tag: { name: tag, commit: { sha: document.sourceCommit } },
    release: {
      id: 17,
      tag_name: tag,
      draft: false,
      prerelease: false,
      published_at: "2027-01-01T00:00:00Z",
      assets: [
        { id: 1, name: "redbox-update-v1.json", state: "uploaded", size: manifest.length },
        { id: 2, name: "redbox-update-v1.json.sig", state: "uploaded", size: signature.length },
        { id: 3, name, state: "uploaded", size: bytes.length },
      ],
    },
    manifest,
    signature,
  });
  assert.equal(result.status, "available");
  return result;
}
const offer = createOffer();
const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, "redbox-staging-"));
const identity = await lstat(root, { bigint: true });
const owner = randomUUID();
const marker = join(root, "test-owner");
await writeFile(marker, owner, { flag: "wx" });
const outside = join(root, "outside");
const untouched = join(outside, "untouched");
const success = { ok: true };
const failed = (code) => ({ ok: false, code });
const cache = (profile) => join(profile, "redbox-updates");
const final = (profile) => join(cache(profile), name);
async function profile() {
  return mkdtemp(join(root, "isolated profile-"));
}
function attempt(userData, response, patch = {}) {
  return stageRedboxPackage({
    userData,
    offer,
    response,
    signal: new AbortController().signal,
    onProgress: () => {},
    ...patch,
  });
}
function stream(...pieces) {
  return new ReadableStream({
    start(controller) {
      for (const piece of pieces) controller.enqueue(piece);
      controller.close();
    },
  });
}
async function assertEmpty(userData) {
  if (existsSync(cache(userData))) assert.deepEqual(await readdir(cache(userData)), []);
}
async function bounded(pending) {
  let timer;
  try {
    return await Promise.race([
      pending,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Stream cancellation did not settle")), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

try {
  await mkdir(outside);
  await writeFile(untouched, sentinel, { flag: "wx" });
  const ok = await profile();
  const events = [];
  const response = new Response(stream(first, rest), {
    headers: {
      "content-length": String(bytes.length),
      "content-disposition": 'attachment; filename="../../untouched"',
    },
  });
  const receipt = await attempt(ok, response, {
    onProgress(total) {
      assert.equal(existsSync(final(ok)), false);
      events.push(total);
    },
  });
  assert.deepEqual(receipt, success);
  assert.deepEqual(events, [first.length, bytes.length]);
  assert.deepEqual(await readdir(cache(ok)), [name]);
  assert.equal((await lstat(final(ok))).nlink, 1);
  assert.ok(bytes.equals(await readFile(final(ok))));
  assert.equal(response.body.locked, false);
  const prior = await lstat(final(ok), { bigint: true });
  let disposed = false;
  const unused = new Response(
    new ReadableStream({
      cancel() {
        disposed = true;
      },
    }),
  );
  assert.deepEqual(await bounded(attempt(ok, unused)), success);
  assert.ok(disposed);
  assert.equal((await lstat(final(ok), { bigint: true })).ino, prior.ino);
  console.info(
    "C03: signed metadata, incremental progress, disk verification and verified cache reuse passed",
  );

  for (const patch of [
    { name: "../untouched" },
    { name: "..\\untouched" },
    { name: `${name}:stream` },
    { name: `${name}.exe` },
    { name: "other.zip" },
    { name: untouched },
    { size: -1 },
    { size: 3.5 },
    { size: 524288001 },
    { size: Number.NaN },
  ]) {
    assert.deepEqual(
      await attempt(ok, new Response(bytes), { offer: Object.freeze({ ...offer, ...patch }) }),
      failed("verification"),
    );
  }
  const bad = await profile();
  let released = false;
  const partiallyUsed = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(first);
      },
      cancel() {
        released = true;
      },
    }),
  );
  const previousReader = partiallyUsed.body.getReader();
  await previousReader.read();
  previousReader.releaseLock();
  assert.deepEqual(await attempt(bad, partiallyUsed), failed("verification"));
  assert.ok(released, "an already partially consumed response must not keep streaming");
  const redirected = new Response(bytes);
  Object.defineProperty(redirected, "redirected", { value: true });
  for (const invalid of [
    redirected,
    new Response(null),
    new Response(bytes, { status: 206 }),
    new Response(bytes, { status: 302, headers: { location: "https://untrusted.invalid" } }),
    new Response(bytes, { status: 500 }),
    ...["1", "-3", "0x27103", "160003,160003", "9007199254740992"].map(
      (value) => new Response(bytes, { headers: { "content-length": value } }),
    ),
    new Response(bytes, { headers: { "content-range": "bytes 0-2/9" } }),
    new Response(bytes, { headers: { "content-encoding": "gzip" } }),
    new Response(bytes, {
      headers: { "content-length": String(bytes.length), "transfer-encoding": "chunked" },
    }),
    new Response(stream(first)),
    new Response(stream(bytes, Buffer.of(0))),
    new Response(sentinel),
  ]) {
    const result = await attempt(bad, invalid);
    assert.equal(result.ok, false);
    assert.deepEqual(Object.keys(result).sort(), ["code", "ok"]);
    assert.notEqual(invalid.body?.locked, true);
    await assertEmpty(bad);
  }
  // 完整流的最终块落盘后修改同长度内容；只验证网络字节的实现会错误通过。
  let changed = false;
  const corrupted = await attempt(bad, new Response(bytes), {
    onProgress() {
      const list = readdirSync(cache(bad));
      assert.equal(list.length, 1);
      assert.notEqual(list[0], name);
      const path = join(cache(bad), list[0]);
      assert.equal(dirname(path), cache(bad));
      writeFileSync(path, sentinel, { flag: "r+" });
      changed = true;
    },
  });
  assert.ok(changed);
  assert.deepEqual(corrupted, failed("verification"));
  await assertEmpty(bad);
  const streamError = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error("private error"));
      },
    }),
  );
  assert.deepEqual(await attempt(bad, streamError), failed("offline"));
  await assertEmpty(bad);
  console.info(
    "C03: bad names, bounds, headers, redirects, interrupted bodies and disk corruption refused",
  );

  // 模拟成功写入部分字节后磁盘写满；不能返回异常原文、继续读流或留下临时文件。
  const probe = await open(join(root, "io-probe"), "wx");
  const prototype = Object.getPrototypeOf(probe);
  await probe.close();
  const write = prototype.write;
  let attempts = 0;
  const fault = mock.method(prototype, "write", async function (...args) {
    if (++attempts === 2) throw new Error("simulated disk error: private fixture path");
    return write.apply(this, args);
  });
  try {
    assert.deepEqual(await attempt(bad, new Response(stream(first, rest))), failed("storage"));
    assert.equal(attempts, 2);
    await assertEmpty(bad);
  } finally {
    fault.mock.restore();
  }
  const stop = new AbortController();
  stop.abort();
  let early = false;
  const earlyResponse = new Response(
    new ReadableStream({
      cancel() {
        early = true;
      },
    }),
  );
  assert.deepEqual(await attempt(bad, earlyResponse, { signal: stop.signal }), failed("cancelled"));
  assert.ok(early);
  const during = new AbortController();
  const reading = Promise.withResolvers();
  let cancelled = false;
  let sent = false;
  const stalled = new Response(
    new ReadableStream(
      {
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(first);
            return;
          }
          reading.resolve();
          return new Promise(() => {});
        },
        cancel() {
          cancelled = true;
          return new Promise(() => {});
        },
      },
      { highWaterMark: 0 },
    ),
  );
  const pending = attempt(bad, stalled, { signal: during.signal });
  await bounded(reading.promise);
  during.abort();
  assert.deepEqual(await bounded(pending), failed("cancelled"));
  assert.ok(cancelled);
  assert.equal(stalled.body.locked, false);
  await assertEmpty(bad);
  const last = new AbortController();
  assert.deepEqual(
    await attempt(bad, new Response(bytes), {
      signal: last.signal,
      onProgress: () => last.abort(),
    }),
    failed("cancelled"),
  );
  await assertEmpty(bad);
  const after = new AbortController();
  assert.deepEqual(await attempt(bad, new Response(bytes), { signal: after.signal }), success);
  after.abort();
  assert.ok(bytes.equals(await readFile(final(bad))));
  console.info(
    "C03: cancellation before, during stalled reads, at final progress and after receipt passed",
  );

  const absent = join(root, "absent");
  for (const path of [absent, "", "relative/path", `${ok}/../outside`, untouched]) {
    assert.deepEqual(await attempt(path, new Response(bytes)), failed("storage"));
  }
  assert.equal(existsSync(absent), false);
  const blocked = await profile();
  await writeFile(cache(blocked), sentinel, { flag: "wx" });
  assert.deepEqual(await attempt(blocked, new Response(bytes)), failed("storage"));
  assert.ok(sentinel.equals(await readFile(cache(blocked))));
  const viaRoot = join(root, "aliased");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(outside, viaRoot, linkType);
  assert.deepEqual(await attempt(viaRoot, new Response(bytes)), failed("storage"));
  const aliasedCache = await profile();
  await symlink(outside, cache(aliasedCache), linkType);
  assert.deepEqual(await attempt(aliasedCache, new Response(bytes)), failed("storage"));
  const hard = await profile();
  await mkdir(cache(hard));
  await link(final(ok), final(hard));
  assert.deepEqual(await attempt(hard, new Response(bytes)), failed("storage"));
  const symbolic = await profile();
  await mkdir(cache(symbolic));
  await symlink(outside, final(symbolic), linkType);
  assert.deepEqual(await attempt(symbolic, new Response(bytes)), failed("storage"));
  const conflict = await profile();
  await mkdir(cache(conflict));
  await writeFile(final(conflict), sentinel, { flag: "wx" });
  assert.equal((await attempt(conflict, new Response(bytes))).ok, false);
  assert.ok(sentinel.equals(await readFile(final(conflict))));
  const raced = await profile();
  assert.equal(
    (
      await attempt(raced, new Response(bytes), {
        onProgress: () => writeFileSync(final(raced), sentinel, { flag: "wx" }),
      })
    ).ok,
    false,
  );
  assert.deepEqual(await readdir(cache(raced)), [name]);
  assert.ok(sentinel.equals(await readFile(final(raced))));
  assert.deepEqual(await readdir(outside), ["untouched"]);
  assert.ok(sentinel.equals(await readFile(untouched)));
  console.info(
    "C03: isolated root, existing and late conflicts, links, blocked directory and sentinels passed",
  );
} finally {
  // 只允许删除本次创建、同物理身份的临时根；不递归进入外部链接。
  assert.equal(dirname(root), parent);
  assert.match(basename(root), /^redbox-staging-[A-Za-z0-9]{6}$/);
  assert.equal(relative(root, await realpath(root)), "");
  const current = await lstat(root, { bigint: true });
  assert.ok(current.isDirectory() && !current.isSymbolicLink());
  assert.equal(current.dev, identity.dev);
  assert.equal(current.ino, identity.ino);
  assert.equal(await readFile(marker, "utf8"), owner);
  await rm(root, { recursive: true, force: false });
}
