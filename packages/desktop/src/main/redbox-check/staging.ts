import { randomUUID } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { link, lstat, mkdir, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isStableRedboxVersion } from "../../../scripts/desktop-product-identity.mjs";
import type { StageInput, StageResult, VerifiedOffer } from "./contract.js";

const MAX_BYTES = 500 * 1024 * 1024;
const BLOCK_BYTES = 64 * 1024;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const INVALID = new Error("Invalid Redbox payload");
const OFFLINE = new Error("Interrupted Redbox response");
const STORAGE = new Error("Unsafe or unavailable Redbox cache");

type Entry = { readonly path: string; readonly identity: BigIntStats };

function validate(offer: VerifiedOffer, response: Response) {
  // 文件名只能来自已验清单；服务端的 Content-Disposition 和跳转地址不参与路径计算。
  if (
    offer.status !== "available" ||
    !isStableRedboxVersion(offer.productVersion) ||
    typeof offer.sourceCommit !== "string" ||
    !/^[0-9a-f]{40}$/.test(offer.sourceCommit) ||
    offer.name !==
      `ZCode-Redbox-${offer.productVersion}-${offer.sourceCommit.slice(0, 8)}-Win-x64-portable.zip` ||
    !Number.isSafeInteger(offer.size) ||
    offer.size <= 0 ||
    offer.size > MAX_BYTES ||
    typeof offer.verifyPayload !== "function"
  )
    throw INVALID;
  const length = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding");
  if (
    response.status !== 200 ||
    response.redirected ||
    response.bodyUsed ||
    !response.body ||
    response.body.locked ||
    response.headers.has("content-range") ||
    (encoding !== null && encoding.toLowerCase() !== "identity") ||
    (length !== null &&
      (length !== String(offer.size) || response.headers.has("transfer-encoding")))
  )
    throw INVALID;
  return response.body;
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino;
}

async function directory(path: string, original?: BigIntStats): Promise<Entry> {
  const identity = await lstat(path, { bigint: true });
  if (
    !identity.isDirectory() ||
    identity.isSymbolicLink() ||
    (original && !sameFile(identity, original)) ||
    relative(path, await realpath(path)) !== ""
  )
    throw STORAGE;
  return { path, identity };
}

async function prepareCache(userData: string) {
  if (!isAbsolute(userData) || /(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(userData)) throw STORAGE;
  const root = resolve(userData);
  if (dirname(root) === root) throw STORAGE;
  const parent = await directory(root);
  const path = join(root, "redbox-updates");
  // 仅允许创建一个固定子目录；绝不补建调用者提供的根或沿旧链接递归创建。
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const cache = await directory(path);
  async function check() {
    await directory(root, parent.identity);
    await directory(path, cache.identity);
  }
  await check();
  return { path, check };
}

type Cache = Awaited<ReturnType<typeof prepareCache>>;

function regular(stat: BigIntStats) {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw STORAGE;
}

async function checkEntry(cache: Cache, entry: Entry) {
  await cache.check();
  const stat = await lstat(entry.path, { bigint: true });
  regular(stat);
  if (!sameFile(stat, entry.identity) || relative(entry.path, await realpath(entry.path)) !== "")
    throw STORAGE;
  return stat;
}

async function* readDisk(file: FileHandle, signal: AbortSignal) {
  const buffer = Buffer.alloc(BLOCK_BYTES);
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) return;
    offset += bytesRead;
    yield buffer.subarray(0, bytesRead);
  }
}

async function verifyDisk(cache: Cache, entry: Entry, file: FileHandle, input: StageInput) {
  const { offer, signal } = input;
  signal.throwIfAborted();
  const before = await checkEntry(cache, entry);
  if (before.size !== BigInt(offer.size)) throw INVALID;
  // 读取刚写入的同一个文件描述符，不将网络流哈希误认作落盘验证。
  const result = await offer.verifyPayload(readDisk(file, signal));
  if (result.status !== "verified") throw result.reason === "read" ? STORAGE : INVALID;
  const after = await checkEntry(cache, entry);
  if (
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    throw STORAGE;
  signal.throwIfAborted();
}

function discard(response: Response) {
  // bodyUsed 也可能只是读过头部，不能据此认定整个响应已结束。
  if (response.body && !response.body.locked) void response.body.cancel().catch(() => undefined);
}

async function reuse(cache: Cache, path: string, input: StageInput) {
  let identity: BigIntStats;
  try {
    identity = await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  regular(identity);
  discard(input.response);
  const file = await open(path, constants.O_RDONLY | NO_FOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    if (!sameFile(identity, await file.stat({ bigint: true }))) throw STORAGE;
    await verifyDisk(cache, { path, identity }, file, input);
  } finally {
    await file.close();
  }
  input.signal.throwIfAborted();
  input.onProgress(input.offer.size);
  return true;
}

async function receive(input: StageInput, body: ReadableStream<Uint8Array>, file: FileHandle) {
  const { signal, offer } = input;
  signal.throwIfAborted();
  const reader = body.getReader();
  // 仅检查 signal 无法唤醒停在 read() 的消费方。取消必须立即关闭本端，不能等待上游确认。
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  let received = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const chunk = await reader.read().catch(() => {
        throw OFFLINE;
      });
      if (chunk.done) break;
      const data = chunk.value;
      if (!(data instanceof Uint8Array) || data.byteLength > offer.size - received) throw INVALID;
      if (!data.byteLength) continue;
      for (let offset = 0; offset < data.byteLength; ) {
        signal.throwIfAborted();
        const length = Math.min(BLOCK_BYTES, data.byteLength - offset);
        const { bytesWritten } = await file.write(data, offset, length, received);
        if (!bytesWritten) throw STORAGE;
        offset += bytesWritten;
        received += bytesWritten;
      }
      signal.throwIfAborted();
      input.onProgress(received);
    }
    signal.throwIfAborted();
    if (received !== offer.size) throw INVALID;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    reader.releaseLock();
  }
}

async function removeOwnedPart(cache: Cache, entry: Entry) {
  // link 成功后临时路径可能有两个硬链接；只能移除本次独占创建且仍为同一文件的那个名字。
  await cache.check();
  const current = await lstat(entry.path, { bigint: true });
  if (
    dirname(entry.path) !== cache.path ||
    !entry.path.endsWith(".part") ||
    !current.isFile() ||
    !sameFile(current, entry.identity) ||
    relative(entry.path, await realpath(entry.path)) !== ""
  )
    throw STORAGE;
  await unlink(entry.path);
}

async function publish(
  cache: Cache,
  destination: string,
  input: StageInput,
  body: ReadableStream<Uint8Array>,
) {
  const tmp = join(cache.path, `${randomUUID()}.part`);
  const file = await open(
    tmp,
    constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW,
    0o600,
  );
  let entry: Entry | undefined;
  try {
    entry = { path: tmp, identity: await file.stat({ bigint: true }) };
    await checkEntry(cache, entry);
    await receive(input, body, file);
    await file.sync();
    await verifyDisk(cache, entry, file, input);
    // rename 在部分平台会覆盖并发创建的文件。link 只在目标不存在时原子发布；不支持则拒绝。
    input.signal.throwIfAborted();
    await link(tmp, destination);
  } finally {
    try {
      await file.close();
    } finally {
      // 成功提交后即使取消也绝不能回删正式文件。路径被替换时宁可拒绝，不删未知文件。
      if (entry) await removeOwnedPart(cache, entry);
    }
  }
  await checkEntry(cache, { path: destination, identity: entry.identity });
}

/** Verified cache only. No execution, extraction, caller-specified paths, or raw exception details. */
export async function stageRedboxPackage(input: StageInput): Promise<StageResult> {
  const { signal, response, offer } = input;
  try {
    signal.throwIfAborted();
    const body = validate(offer, response);
    const cache = await prepareCache(input.userData);
    const destination = join(cache.path, offer.name);
    if (dirname(destination) !== cache.path) throw STORAGE;
    signal.throwIfAborted();
    if (!(await reuse(cache, destination, input))) {
      signal.throwIfAborted();
      await publish(cache, destination, input, body);
    }
    return { ok: true };
  } catch (error) {
    if (signal.aborted) return { ok: false, code: "cancelled" };
    return {
      ok: false,
      code: error === INVALID ? "verification" : error === OFFLINE ? "offline" : "storage",
    };
  } finally {
    discard(response);
  }
}
