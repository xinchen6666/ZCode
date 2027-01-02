// R2-B: exercise real Main session ownership and the R2-A signature gate without Electron or a network.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate as drain } from "node:timers/promises";

const root = new URL("../../packages/desktop/src/main/redbox-check/", import.meta.url);
// Node 24 strips types but does not substitute .ts for the emitted ESM .js specifiers.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (
      context.parentURL?.startsWith(root.href) &&
      /^(?:\.\/|\.\.\/redbox-update\/)[a-z-]+\.js$/.test(id)
    ) {
      return next(id.slice(0, -3) + ".ts", context);
    }
    return next(id, context);
  },
});
const main = (name) => import(new URL(`${name}.ts`, root).href);
const { createRedboxPreviewSession } = await main("index");
const { createSession } = await main("session");
const { simulatedRelease } = await main("fixture");
hooks.deregister();

const build = Object.freeze({
  productFlavor: "redbox",
  appId: "io.github.zcodefork1512711852.redbox",
  productVersion: "1.0.1",
  appVersion: "4.2.0",
  buildCommitId: "cd".repeat(20),
  platform: "win32",
  arch: "x64",
});
const initial = { mode: "simulation", currentVersion: build.productVersion, lastCheckedAt: null };
const idle = { ...initial, kind: "idle" };
const id = "preview-request-0001";
const other = "preview-request-0002";
const error = (code, lastCheckedAt = null) => ({ ...initial, lastCheckedAt, kind: "error", code });
const completed = (snapshot) => {
  assert.ok(Number.isSafeInteger(snapshot.lastCheckedAt) && snapshot.lastCheckedAt > 0);
  assert.equal(snapshot.mode, "simulation");
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(structuredClone(snapshot), snapshot);
};

// B02: use the public factory, not an injected success response. Reading cannot start a check.
const session = createRedboxPreviewSession(build);
assert.deepEqual(Object.keys(session).sort(), ["cancel", "check", "dispose", "read"]);
assert.deepEqual(await session.read(), idle);
const pending = session.check(id);
assert.deepEqual(await session.read(), idle);
assert.deepEqual(await session.check(id), error("busy"));
await session.cancel(other);
const offer = await pending;
completed(offer);
assert.deepEqual(offer, {
  ...initial,
  kind: "available",
  lastCheckedAt: offer.lastCheckedAt,
  version: "1.0.2",
  appVersion: "4.2.0",
  size: 254 * 1024 * 1024,
  sourceCommit: simulatedRelease().tag.commit.sha,
});
assert.match(offer.sourceCommit, /^[a-f0-9]{40}$/);
assert.deepEqual(await session.read(), offer);
const again = session.check(other);
await session.cancel(other);
assert.deepEqual(await again, {
  ...initial,
  kind: "cancelled",
  lastCheckedAt: offer.lastCheckedAt,
});
assert.deepEqual(await session.read(), offer);
session.dispose();
console.info(
  "B02: fixed offline preview, signed metadata only, explicit check and cancellation passed",
);

// B03: keep the same signed sample and vary the local build / release facts only.
for (const [local, release, kind] of [
  [build, null, "no-release"],
  [build, { draft: true }, "not-stable"],
  [build, { prerelease: true }, "not-stable"],
  [{ ...build, productVersion: offer.version, buildCommitId: offer.sourceCommit }, {}, "current"],
  [{ ...build, productVersion: "1.10.0" }, {}, "older"],
]) {
  const current = createSession(local, async () => {
    const fixture = simulatedRelease();
    return { ...fixture, release: release === null ? null : { ...fixture.release, ...release } };
  });
  const result = await current.check(id);
  completed(result);
  assert.deepEqual(result, {
    ...initial,
    currentVersion: local.productVersion,
    kind,
    lastCheckedAt: result.lastCheckedAt,
  });
  assert.deepEqual(await current.read(), result);
  current.dispose();
}
console.info("B03: unpublished, unstable, equal and older offers passed");

// B04: an injected source supplies only untrusted input, never the verdict or verification key.
for (const [source, code] of [
  [() => ({ failure: "offline" }), "offline"],
  [() => ({ failure: "rate" }), "rate"],
  [
    () => {
      throw new Error("do not expose raw source details");
    },
    "unavailable",
  ],
  [() => Promise.reject(new Error("untrusted response body")), "unavailable"],
  [() => ({ ...simulatedRelease(), repository: { id: 42 } }), "verification"],
  [
    () => {
      const item = simulatedRelease();
      item.signature[0] ^= 1;
      return item;
    },
    "verification",
  ],
  [
    () => {
      const item = simulatedRelease();
      item.manifest[0] ^= 1;
      return item;
    },
    "verification",
  ],
  [() => ({ status: "available", version: "9.0.0", publicKey: "untrusted" }), "verification"],
]) {
  let requests = 0;
  const current = createSession(build, (signal) => {
    assert.ok(signal instanceof AbortSignal);
    return ++requests === 1 ? source() : simulatedRelease();
  });
  await current.read();
  assert.equal(requests, 0);
  const result = await current.check(id);
  completed(result);
  assert.deepEqual(result, error(code, result.lastCheckedAt));
  assert.deepEqual(await current.read(), result);
  assert.equal(requests, 1);
  assert.equal((await current.check(other)).kind, "available");
  assert.equal(requests, 2);
  current.dispose();
}
const invalid = createSession({ ...build, productFlavor: "production" }, async () =>
  simulatedRelease(),
);
assert.equal((await invalid.check(id)).code, "verification");
invalid.dispose();
const late = Promise.withResolvers();
let timedSignal;
const timed = createSession(
  build,
  (signal) => {
    timedSignal = signal;
    return late.promise;
  },
  20,
);
const timeout = await timed.check(id);
completed(timeout);
assert.deepEqual(timeout, error("timeout", timeout.lastCheckedAt));
assert.ok(timedSignal.aborted);
late.resolve(simulatedRelease());
await drain();
assert.deepEqual(await timed.read(), timeout);
timed.dispose();
console.info(
  "B04: source failures, deadline, signature refusal, minimal DTO and manual retry passed",
);

// B05: two independent windows, an uncooperative source, reused IDs and out-of-order completion.
const flights = [];
const windowSession = () =>
  createSession(build, (signal) => {
    const flight = { ...Promise.withResolvers(), signal };
    flights.push(flight);
    return flight.promise;
  });
const first = windowSession();
const peer = windowSession();
const abandoned = first.check(id);
const concurrent = peer.check(id);
assert.deepEqual(await first.check(other), error("busy"));
assert.equal(flights.length, 2);
await first.cancel(other);
assert.equal(flights[0].signal.aborted, false);
await first.cancel(id);
await first.cancel(id);
assert.deepEqual(await abandoned, { ...initial, kind: "cancelled" });
assert.ok(flights[0].signal.aborted);
assert.equal(flights[1].signal.aborted, false);
const replacement = first.check(id);
flights[0].resolve(simulatedRelease());
await drain();
assert.deepEqual(await first.read(), idle);
assert.deepEqual(await first.check(other), error("busy"));
flights[1].resolve(simulatedRelease());
assert.equal((await concurrent).kind, "available");
flights[2].resolve({ failure: "rate" });
const prior = await replacement;
assert.deepEqual(prior, error("rate", prior.lastCheckedAt));
assert.deepEqual(await first.read(), prior);
const closing = first.check(other);
first.dispose();
first.dispose();
assert.equal((await closing).kind, "cancelled");
assert.ok(flights[3].signal.aborted);
flights[3].reject(new Error("late private detail"));
await drain();
assert.deepEqual(await first.read(), error("unavailable"));
assert.deepEqual(await first.check(id), error("unavailable"));
assert.equal(flights.length, 4);
assert.equal((await peer.read()).kind, "available");
peer.dispose();
const reopened = createRedboxPreviewSession(build);
assert.deepEqual(await reopened.read(), idle);
reopened.dispose();
console.info(
  "B05: busy, cross-window isolation, matching cancel, late replies, disposal and fresh session passed",
);
