// C01/C02: no global fetch, network, credentials, archive or signing operation. All responses are local.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { setImmediate as drain } from "node:timers/promises";
import { createRedboxUpdateVerifier } from "../../packages/desktop/src/main/redbox-update/index.ts";
import {
  simulatedRelease,
  simulationKey,
} from "../../packages/desktop/src/main/redbox-check/fixture.ts";

const root = new URL("../../packages/desktop/src/main/redbox-check/", import.meta.url);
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
const { createGitHubReleaseSource } = await import(new URL("github.ts", root).href);
hooks.deregister();
const api = "https://api.github.com";
const pinned = `${api}/repositories/1512711852`;
const repo = {
  id: 1512711852,
  owner: { id: 316807651, login: "demo-owner" },
  name: "demo.repo",
  full_name: "demo-owner/demo.repo",
  private: false,
};
const project = `${api}/repos/${repo.full_name}`;
const latest = `${project}/releases/latest`;
const list = `${project}/releases?per_page=1`;
const fixture = simulatedRelease();
const release = {
  ...fixture.release,
  body: "Hello\u0000 world\nFix search\u202e\n[download](https://example.invalid/path?sig=not-for-display)\n<b>Preview</b>",
  assets: fixture.release.assets.map((asset) => ({
    ...asset,
    browser_download_url: "https://ignored.invalid/?sig=not-for-display",
  })),
};
const tag = release.tag_name;
const ref = `${project}/git/ref/tags/${tag}`;
const rev = { ref: `refs/tags/${tag}`, object: { type: "commit", sha: fixture.tag.commit.sha } };
const assetUrl = (id) => `${pinned}/releases/assets/${id}`;
const manifest = assetUrl(1);
const signature = assetUrl(2);
const zip = assetUrl(3);
const cdn = "https://release-assets.githubusercontent.com/demo/item?sig=not-for-display&se=123";
const objects = "https://objects.githubusercontent.com/demo/item?token=not-for-display";
const controller = () => new AbortController();
const fresh = () => controller().signal;
const redirect = (location) => new Response("ignored", { status: 302, headers: { location } });
const empty = (status) => new Response("not-for-display", { status });
const bytes = (data, headers = {}) =>
  new Response(data, { headers: { "Content-Type": "application/octet-stream", ...headers } });
const failure = (code) => ({ failure: code });

// 把所有断言放在注入层以外；网络异常会被适配器按固定代码映射，不能吞掉路径断言。
function mock(steps) {
  const requests = [];
  const source = createGitHubReleaseSource(async (url, init) => {
    const response = steps[requests.length]?.[1];
    requests.push({ url: String(url), init });
    if (typeof response === "function") return response(init);
    return response instanceof Response ? response : Response.json(response);
  });
  assert.equal(requests.length, 0);
  return {
    source,
    verify() {
      assert.deepEqual(
        requests.map(({ url }) => url),
        steps.map(([url]) => url),
      );
      for (const { url, init } of requests) {
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "manual");
        assert.equal(init.credentials, "omit");
        assert.equal(init.cache, "no-store");
        assert.equal(init.referrerPolicy, "no-referrer");
        assert.ok(init.signal instanceof AbortSignal);
        assert.equal(init.body, undefined);
        const headers = new Headers(init.headers);
        for (const name of headers.keys())
          assert.ok(["accept", "user-agent", "x-github-api-version"].includes(name));
        const isApi = url.startsWith(`${api}/`);
        assert.equal(
          headers.get("accept"),
          isApi && !url.includes("/releases/assets/")
            ? "application/vnd.github+json"
            : "application/octet-stream",
        );
        if (!isApi) assert.ok(!headers.has("x-github-api-version"));
      }
    },
  };
}
async function read(steps, expected) {
  const harness = mock(steps);
  const result = await harness.source.read(fresh());
  harness.verify();
  assert.ok(!JSON.stringify(result).includes("not-for-display"));
  if (expected) assert.deepEqual(result, failure(expected));
  return result;
}
async function open(steps, expected, id = 3) {
  const harness = mock(steps);
  const result = await harness.source.open(id, fresh());
  harness.verify();
  if (expected) assert.deepEqual(result, failure(expected));
  return result;
}
const start = [
  [pinned, repo],
  [latest, release],
];
const resolved = [...start, [ref, rev]];
const files = () => [
  [manifest, bytes(fixture.manifest)],
  [signature, bytes(fixture.signature)],
];
const checked = await read([
  ...resolved,
  [manifest, redirect(cdn)],
  [cdn, bytes(fixture.manifest)],
  [signature, redirect(objects)],
  [objects, bytes(fixture.signature)],
]);
assert.deepEqual(Buffer.from(checked.manifest), fixture.manifest);
assert.deepEqual(Buffer.from(checked.signature), fixture.signature);
assert.deepEqual(checked.tag, fixture.tag);
assert.equal(checked.publishedAt, release.published_at);
assert.match(checked.notes, /Fix search/);
assert.doesNotMatch(checked.notes, /https?:|<|>|[\p{Cc}\p{Cf}]/u);
assert.ok(!JSON.stringify(checked).includes("ignored.invalid"));
const build = {
  productFlavor: "redbox",
  appId: "io.github.zcodefork1512711852.redbox",
  productVersion: "1.0.1",
  appVersion: "4.2.0",
  buildCommitId: "ab".repeat(20),
  platform: "win32",
  arch: "x64",
};
assert.equal(createRedboxUpdateVerifier(build).check(checked).reason, "trust");
const verifier = createRedboxUpdateVerifier(build, [simulationKey()]);
assert.equal(verifier.check(checked).status, "available");
const changed = Buffer.from(fixture.signature);
changed[0] ^= 1;
const altered = await read([
  ...resolved,
  [manifest, bytes(fixture.manifest)],
  [signature, bytes(changed)],
]);
assert.equal(verifier.check(altered).reason, "signature");
const annotated = { type: "tag", sha: "ba".repeat(20) };
const nested = { type: "tag", sha: "cb".repeat(20) };
const tagPath = (obj) => `${project}/git/tags/${obj.sha}`;
const tagRef = [...start, [ref, { ...rev, object: annotated }]];
const tagData = { tag, sha: annotated.sha, object: nested };
const peeled = await read([
  ...tagRef,
  [tagPath(annotated), tagData],
  [tagPath(nested), { tag: "nested", sha: nested.sha, object: rev.object }],
  ...files(),
]);
assert.equal(verifier.check(peeled).status, "available");
const long = await read([
  [pinned, repo],
  [latest, { ...release, body: "note ".repeat(5000) }],
  [ref, rev],
  ...files(),
]);
assert.ok(long.notes.length > 0 && long.notes.length <= 2048);
console.info(
  "C01: pinned identity, lightweight/nested annotated tags and exact signed bytes passed",
);

const fallback = (res) => [
  [pinned, repo],
  [latest, empty(404)],
  [list, res],
];
assert.equal((await read(fallback([]))).release, null);
for (const flag of ["draft", "prerelease"]) {
  const unstable = { id: 8, draft: false, prerelease: false, [flag]: true };
  assert.equal(verifier.check(await read(fallback([unstable]))).status, "not-stable");
  assert.equal(
    verifier.check(
      await read([
        [pinned, repo],
        [latest, unstable],
      ]),
    ).status,
    "not-stable",
  );
}
await read(fallback(empty(404)), "unavailable");
await read(fallback(empty(403)), "rate");
await read(fallback([release]), "unavailable");
await read(fallback([{}]), "verification");
for (const status of [401, 403, 404, 429, 500, 503])
  await read([[pinned, empty(status)]], [403, 429].includes(status) ? "rate" : "unavailable");
for (const patch of [
  { id: 2 },
  { owner: { id: 1, login: "demo-owner" } },
  { private: true },
  { full_name: "demo-owner/repo" },
  { owner: { id: 316807651, login: "bad--owner" }, full_name: "bad--owner/demo.repo" },
  ...["..", ".", "a/b", "a?x", "a#x", "a%2fb", "a\\b", "a\n"].map((name) => ({
    name,
    full_name: `demo-owner/${name}`,
  })),
])
  await read([[pinned, { ...repo, ...patch }]], "verification");
for (const res of [
  new Response("{"),
  new Response(Uint8Array.of(0xff)),
  new Response("x".repeat(1048577)),
  Response.json(repo, { headers: { "Content-Length": "1048577" } }),
  Response.json(repo, { headers: { "Content-Length": "1" } }),
  redirect(cdn),
]) {
  await read([[pinned, res]], "verification");
  assert.ok(res.bodyUsed);
}
for (const tag_name of [
  "v1.2.3",
  "redbox-v1.02.3",
  "redbox-v1.0.2-rc",
  "redbox-v1.0.2/other",
  "redbox-v1.0.65536",
])
  await read(
    [
      [pinned, repo],
      [latest, { ...release, tag_name }],
    ],
    "verification",
  );
for (const patch of [
  { ref: "refs/heads/main" },
  { object: { type: "tree", sha: rev.object.sha } },
  { object: { type: "commit", sha: "bad" } },
])
  await read([...start, [ref, { ...rev, ...patch }]], "verification");
for (const patch of [{ tag: "other" }, { sha: nested.sha }, { object: annotated }])
  await read([...tagRef, [tagPath(annotated), { ...tagData, ...patch }]], "verification");
const deep = Array.from({ length: 5 }, (_, i) => ({ type: "tag", sha: String(i + 1).repeat(40) }));
await read(
  [
    ...start,
    [ref, { ...rev, object: deep[0] }],
    ...deep.slice(0, 4).map((obj, i) => [tagPath(obj), { sha: obj.sha, tag, object: deep[i + 1] }]),
  ],
  "verification",
);
console.info(
  "C01: explicit empty release, rate/HTTP failures, identity and bounded tag checks passed",
);

const [m, s, z] = release.assets;
for (const assets of [
  [m, z],
  [m, s, z, { ...m, id: 4 }],
  [m, s, { ...z, id: 1 }],
  [m, s, z, { ...z, id: 4, name: "second.ZIP" }],
  [{ ...m, size: 16385 }, s, z],
  [m, { ...s, size: 63 }, z],
  [m, { ...s, state: "new" }, z],
]) {
  await read(
    [
      [pinned, repo],
      [latest, { ...release, assets }],
    ],
    "verification",
  );
}
await read([...resolved, [manifest, bytes(Buffer.alloc(16385))]], "verification");
await read(
  [...resolved, [manifest, bytes(fixture.manifest)], [signature, bytes(Buffer.alloc(63))]],
  "verification",
);
for (const invalid of [0, -1, 1.5, "3", Number.MAX_SAFE_INTEGER + 1])
  await open([], "verification", invalid);
for (const location of [
  "/download",
  zip,
  "https://api.github.com/path",
  "http://objects.githubusercontent.com/path",
  "https://release-assets.githubusercontent.com.invalid/demo",
  "https://objects.githubusercontent.com:444/path",
  "https://user@objects.githubusercontent.com/demo",
  "https://@objects.githubusercontent.com/demo",
  `${cdn}#`,
  `${cdn}#x`,
  "https://objects.githubusercontent.com/a\\b",
  "https://objects.githubusercontent.com/%2e%2e/file",
  "https://objects.githubusercontent.com//example.invalid",
]) {
  const response = redirect(location);
  await open([[zip, response]], "verification");
  assert.ok(response.bodyUsed);
}
await open(
  [
    [zip, redirect(cdn)],
    [cdn, redirect(objects)],
  ],
  "verification",
);
await open(
  [
    [zip, redirect(cdn)],
    [cdn, empty(429)],
  ],
  "rate",
);
for (const response of [
  Object.defineProperty(bytes("data"), "redirected", { value: true }),
  Object.defineProperty(bytes("data"), "url", { value: "https://elsewhere.invalid/" }),
  bytes("data", { "Content-Length": "1, 2" }),
  bytes("data", { "Content-Length": "04" }),
  bytes("data", { "Content-Length": "4", "Transfer-Encoding": "chunked" }),
  bytes("data", { "Content-Encoding": "" }),
  bytes("data", { "Content-Length": "524288001" }),
  bytes("data", { "Content-Encoding": "gzip" }),
  bytes("data", { "Content-Range": "bytes 0-3/4" }),
  new Response("data", { status: 206 }),
  new Response("data", { status: 302 }),
]) {
  await open([[zip, response]], "verification");
  assert.ok(response.bodyUsed);
}
const pkg = await open([
  [zip, redirect(cdn)],
  [cdn, bytes("demo", { "Content-Length": "4", "X-Secret": "not-for-display" })],
]);
assert.equal(pkg.status, 200);
assert.equal(pkg.url, "");
assert.equal(pkg.headers.get("Content-Length"), "4");
assert.ok(!pkg.headers.has("X-Secret"));
assert.equal(await pkg.text(), "demo");
console.info("C02: duplicate/missing assets, one-hop allowlist and isolated binary headers passed");

await read(
  [
    [
      pinned,
      () => {
        throw new Error("https://example.invalid/?sig=not-for-display");
      },
    ],
  ],
  "offline",
);
await open(
  [
    [
      zip,
      () => {
        throw new DOMException("not-for-display", "TimeoutError");
      },
    ],
  ],
  "timeout",
);
const brokenBody = bytes(
  new ReadableStream({
    pull(c) {
      c.error(new Error(cdn));
    },
  }),
);
const broken = await open([[zip, brokenBody]]);
await assert.rejects(broken.arrayBuffer(), (error) => error.message === "Package read failed");
let stopped = false;
const droppedBody = bytes(
  new ReadableStream({
    cancel() {
      stopped = true;
    },
  }),
);
const dropped = await open([[zip, droppedBody]]);
await dropped.body.cancel();
assert.ok(stopped);
const already = controller();
already.abort();
const unused = mock([]);
assert.deepEqual(await unused.source.read(already.signal), failure("unavailable"));
assert.deepEqual(await unused.source.open(3, already.signal), failure("unavailable"));
unused.verify();
const late = Promise.withResolvers();
const waiting = mock([[pinned, () => late.promise]]);
const abort = controller();
const held = waiting.source.read(abort.signal);
abort.abort();
assert.deepEqual(await held, failure("unavailable"));
const abandoned = Response.json(repo);
late.resolve(abandoned);
await drain();
assert.ok(abandoned.bodyUsed);
waiting.verify();
for (const binary of [true, false]) {
  const signal = controller();
  let cancelled = false;
  const response = bytes(
    new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
  );
  const streamMock = mock([[binary ? zip : pinned, response]]);
  const pending = binary
    ? (await streamMock.source.open(3, signal.signal)).arrayBuffer()
    : streamMock.source.read(signal.signal);
  await drain();
  signal.abort();
  if (binary) await assert.rejects(pending);
  else assert.deepEqual(await pending, failure("unavailable"));
  await drain();
  assert.ok(cancelled);
  streamMock.verify();
}
console.info(
  "C02: sanitized transport failures, cancellation, late-response and stream cleanup passed",
);
