// R2-C: real verifier + per-window coordinator + isolated disk; all source responses supplied in memory.
import assert from "node:assert/strict";
import { generateKeyPairSync, createHash, randomUUID, sign } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { setImmediate as drain } from "node:timers/promises";
const root = new URL("../../packages/desktop/src/main/redbox-check/", import.meta.url);
const hooks = registerHooks({
  resolve(id, ctx, next) {
    if (
      ctx.parentURL?.startsWith(root.href) &&
      /^(?:\.\/|\.\.\/redbox-update\/)[a-z-]+\.js$/.test(id)
    )
      return next(id.slice(0, -3) + ".ts", ctx);
    return next(id, ctx);
  },
});
const { createReleaseSession, createDownloadSlot } = await import(new URL("release.ts", root).href);
const { createGitHubReleaseSource } = await import(new URL("github.ts", root).href);
const { createRedboxReleaseClient } = await import(new URL("index.ts", root).href);
const { simulatedRelease, simulationKey } = await import(new URL("fixture.ts", root).href);
hooks.deregister();
const build = {
  productFlavor: "redbox",
  appId: "io.github.zcodefork1512711852.redbox",
  productVersion: "1.0.1",
  appVersion: "4.2.0",
  buildCommitId: "1".repeat(40),
  platform: "win32",
  arch: "x64",
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const keys = generateKeyPairSync("ed25519");
const archive = Buffer.from("synthetic verified update, not an actual ZIP");
const commit = "5".repeat(40);
const name = `ZCode-Redbox-1.1.0-${commit.slice(0, 8)}-Win-x64-portable.zip`;
const tag = "redbox-v1.1.0";
const publishedAt = "2027-01-01T00:00:00Z";
function release() {
  const document = {
    schema: "redbox-update-v1",
    keyId: hash(keys.publicKey.export({ format: "der", type: "spki" })),
    repositoryId: "1512711852",
    ownerId: "316807651",
    appId: build.appId,
    productName: "ZCode Redbox",
    channel: "stable",
    productVersion: "1.1.0",
    appVersion: build.appVersion,
    sourceCommit: commit,
    platform: "win32",
    arch: "x64",
    packageType: "portable-zip",
    name,
    size: archive.length,
    sha256: hash(archive),
  };
  const manifest = Buffer.from(JSON.stringify(document) + "\n");
  const signature = sign(null, manifest, keys.privateKey);
  return {
    repository: { id: 1512711852, owner: { id: 316807651 } },
    release: {
      id: 100,
      draft: false,
      prerelease: false,
      published_at: publishedAt,
      tag_name: tag,
      assets: [
        { id: 1, name: "redbox-update-v1.json", state: "uploaded", size: manifest.length },
        { id: 2, name: "redbox-update-v1.json.sig", state: "uploaded", size: signature.length },
        { id: 3, name, state: "uploaded", size: archive.length },
      ],
    },
    tag: { name: tag, commit: { sha: commit } },
    manifest,
    signature,
    publishedAt,
    notes: "Release notes",
  };
}
const parent = await realpath(tmpdir());
const userData = await mkdtemp(join(parent, "redbox-verified-flow-"));
const slot = createDownloadSlot();
const check = (session) => session.check(randomUUID());
const sessions = [];
let readCount = 0;
let opens = 0;
let answer = release;
let respond = () => new Response(archive);
const source = {
  async read() {
    readCount++;
    return answer();
  },
  async open(id, signal) {
    assert.equal(id, 3);
    assert.ok(!signal.aborted);
    opens++;
    return respond(signal);
  },
};
const create = (patch = {}) => {
  const session = createReleaseSession(build, {
    source,
    userData,
    slot,
    trustedKeys: [keys.publicKey],
    ...patch,
  });
  sessions.push(session);
  return session;
};
try {
  // Public composition has no live keys. Anonymous HTTP is exercised only through an in-memory stub.
  const urls = [];
  const client = createRedboxReleaseClient({
    userData,
    fetch: async (url, init) => {
      assert.equal(init.method, "GET");
      const parsed = new URL(url);
      urls.push(parsed.pathname);
      assert.equal(parsed.origin, "https://api.github.com");
      if (parsed.pathname === "/repositories/1512711852")
        return Response.json({
          id: 1512711852,
          name: "Redbox",
          full_name: "operator/Redbox",
          owner: { id: 316807651, login: "operator" },
          private: false,
          archived: false,
          disabled: false,
        });
      if (parsed.pathname.endsWith("/releases/latest")) return new Response(null, { status: 404 });
      if (parsed.pathname.endsWith("/releases")) return Response.json([]);
      throw new Error("unexpected source call");
    },
  });
  const missingTransport = createRedboxReleaseClient({ userData, fetch: undefined })(build);
  sessions.push(missingTransport);
  assert.equal((await check(missingTransport)).code, "unavailable");
  const publicSession = client(build);
  sessions.push(publicSession);
  assert.equal((await publicSession.read()).mode, "github");
  assert.equal(urls.length, 0);
  assert.equal((await check(publicSession)).kind, "no-release");
  assert.equal(urls.length, 3);
  for (const trustedKeys of [[], [simulationKey()]]) {
    const untrusted = create({ trustedKeys });
    answer = simulatedRelease;
    assert.equal((await check(untrusted)).code, "untrusted");
    assert.equal((await untrusted.download(randomUUID(), randomUUID())).code, "stale");
  }
  answer = release;
  const expired = create({ offerLifetimeMs: 0 });
  const old = await check(expired);
  assert.equal((await expired.download(randomUUID(), old.offerId)).code, "stale");
  assert.equal((await expired.read()).code, "stale");
  const rechecking = create();
  const invalidated = await check(rechecking);
  const deferredRead = Promise.withResolvers();
  answer = () => deferredRead.promise;
  const recheckId = randomUUID();
  const recheck = rechecking.check(recheckId);
  assert.equal((await rechecking.read()).code, "stale");
  await rechecking.cancel(recheckId);
  assert.equal((await recheck).kind, "cancelled");
  deferredRead.resolve(release());
  await drain();
  assert.equal((await rechecking.read()).lastCheckedAt, invalidated.lastCheckedAt);
  assert.equal((await rechecking.download(randomUUID(), invalidated.offerId)).code, "stale");
  answer = release;
  assert.equal(opens, 0);
  const timedCheck = create({
    checkTimeoutMs: 20,
    source: { ...source, read: () => new Promise(() => {}) },
  });
  assert.equal((await check(timedCheck)).code, "timeout");
  const a = create(),
    b = create();
  const prior = await check(a);
  assert.equal(prior.kind, "available");
  assert.equal(prior.mode, "github");
  assert.equal(prior.notes, "Release notes");
  assert.equal(prior.publishedAt, publishedAt);
  assert.equal((await b.download(randomUUID(), prior.offerId)).code, "stale");
  const offered = await check(a);
  const peer = await check(b);
  assert.notEqual(prior.offerId, offered.offerId);
  assert.equal((await a.download(randomUUID(), prior.offerId)).code, "stale");
  assert.equal((await b.download(randomUUID(), offered.offerId)).code, "stale");
  assert.equal(opens, 0);
  assert.deepEqual(await readdir(userData), []);
  for (const key of ["verifyPayload", "assetId", "sha256", "path", "url", "signature"])
    assert.ok(!(key in offered));
  console.info(
    "C01/C02: no automatic traffic, no stable release, pinned trust and per-window offer validation passed",
  );

  const started = Promise.withResolvers();
  let cancelled = false;
  respond = () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(archive.subarray(0, 3));
          started.resolve();
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const requestId = randomUUID();
  const run = a.download(requestId, offered.offerId);
  await started.promise;
  const deadline = Date.now() + 3000;
  let view;
  do {
    await drain();
    view = await a.read();
    assert.ok(Date.now() < deadline, "missing progress");
  } while (view.download?.received !== 3);
  assert.equal(view.download.kind, "downloading");
  assert.equal(view.download.requestId, requestId);
  assert.ok(Number.isFinite(view.download.bytesPerSecond));
  assert.equal((await check(a)).code, "busy");
  assert.equal((await b.download(randomUUID(), peer.offerId)).code, "busy");
  await b.cancel(requestId);
  assert.equal((await a.read()).download.kind, "downloading");
  await a.cancel(requestId);
  assert.equal((await run).download.kind, "cancelled");
  assert.ok(cancelled);
  assert.equal((await a.read()).lastCheckedAt, offered.lastCheckedAt);
  assert.deepEqual(await readdir(join(userData, "redbox-updates")), []);
  respond = () => new Response(Buffer.alloc(archive.length));
  const damaged = await a.download(randomUUID(), offered.offerId);
  assert.equal(damaged.download.code, "verification");
  assert.deepEqual(await readdir(join(userData, "redbox-updates")), []);
  respond = () => ({ failure: "rate" });
  assert.equal((await a.download(randomUUID(), offered.offerId)).download.code, "rate");
  respond = () => new Response(archive);
  const done = await a.download(randomUUID(), offered.offerId);
  assert.equal(done.download.kind, "downloaded");
  assert.equal(done.install, undefined);
  assert.deepEqual(await readFile(join(userData, "redbox-updates", name)), archive);
  const count = opens;
  await a.download(randomUUID(), offered.offerId);
  assert.equal(opens, count);
  assert.equal((await a.read()).download.kind, "downloaded");
  console.info(
    "C03/C04: explicit transfer, progress, exclusive writer, cancellation, tamper rejection and retry passed",
  );

  const slow = create({ idleTimeoutMs: 40 });
  const slowOffer = await check(slow);
  let aborted = false;
  respond = (signal) =>
    new Promise(() =>
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
        },
        { once: true },
      ),
    );
  const timed = await slow.download(randomUUID(), slowOffer.offerId);
  assert.equal(timed.download.code, "timeout");
  assert.ok(aborted);
  const late = Promise.withResolvers();
  const opening = Promise.withResolvers();
  respond = () => {
    opening.resolve();
    return late.promise;
  };
  const disposed = b.download(randomUUID(), peer.offerId);
  await opening.promise;
  await b.dispose();
  await disposed;
  let released = false;
  late.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          released = true;
        },
      }),
    ),
  );
  await drain();
  assert.ok(released);
  assert.equal((await b.read()).code, "unavailable");
  const waiting = Promise.withResolvers();
  answer = () => waiting.promise;
  const first = randomUUID();
  const checking = a.check(first);
  await a.cancel(first);
  assert.equal((await checking).kind, "cancelled");
  answer = () => ({ failure: "offline" });
  assert.equal((await check(a)).code, "offline");
  waiting.resolve(release());
  await drain();
  assert.equal((await a.read()).code, "offline");
  assert.equal((await a.download(randomUUID(), offered.offerId)).code, "stale");
  assert.ok(readCount > 0);

  // 跨真实模块串联：HTTP 仅替换为内存响应，从查询到验签、确认手势和缓存全部走实现。
  const responseData = release();
  const wireRoot = await mkdtemp(join(userData, "wire-"));
  const packageCalls = [];
  const transport = async (url, init) => {
    assert.equal(init.method, "GET");
    assert.equal(init.credentials, "omit");
    const { origin, pathname } = new URL(url);
    assert.equal(origin, "https://api.github.com");
    if (pathname === "/repositories/1512711852")
      return Response.json({
        id: 1512711852,
        owner: { id: 316807651, login: "demo" },
        name: "test-project",
        full_name: "demo/test-project",
        private: false,
      });
    if (pathname === "/repos/demo/test-project/releases/latest")
      return Response.json({ ...responseData.release, body: "Release notes" });
    if (pathname === `/repos/demo/test-project/git/ref/tags/${tag}`)
      return Response.json({ ref: `refs/tags/${tag}`, object: { type: "commit", sha: commit } });
    if (pathname.endsWith("/releases/assets/1")) return new Response(responseData.manifest);
    if (pathname.endsWith("/releases/assets/2")) return new Response(responseData.signature);
    if (pathname.endsWith("/releases/assets/3")) {
      packageCalls.push(pathname);
      return new Response(archive);
    }
    throw new Error("unexpected release path");
  };
  const unsignedClient = createRedboxReleaseClient({ userData: wireRoot, fetch: transport })(build);
  sessions.push(unsignedClient);
  assert.equal((await check(unsignedClient)).code, "untrusted");
  const wire = create({ source: createGitHubReleaseSource(transport), userData: wireRoot });
  const preview = await check(wire);
  assert.equal(preview.kind, "available");
  assert.equal(preview.notes, "Release notes");
  assert.equal(preview.publishedAt, publishedAt);
  assert.equal(packageCalls.length, 0);
  const result = await wire.download(randomUUID(), preview.offerId);
  assert.equal(result.download.kind, "downloaded");
  assert.equal(packageCalls.length, 1);
  assert.deepEqual(await readFile(join(wireRoot, "redbox-updates", name)), archive);
  console.info(
    "C01-C04: injected GitHub HTTP → tag and signature → explicit download → verified isolated cache passed",
  );
  console.info(
    "C04: timeout, window loss, late results, invalidated authorization and lock release passed",
  );
} finally {
  await Promise.all(sessions.map((session) => session.dispose()));
  assert.equal(await realpath(userData), userData);
  assert.equal(dirname(userData), parent);
  assert.ok(basename(userData).startsWith("redbox-verified-flow-"));
  await rm(userData, { recursive: true, force: true });
}
