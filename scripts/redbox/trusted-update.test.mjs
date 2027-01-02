// R2-A release engineering checks. No electron, network, actual archive, or persistent key material.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { collectBuildMetadata } from "../../packages/desktop/scripts/build-metadata.mjs";
import {
  desktopProductIdentities,
  isStableRedboxVersion,
} from "../../packages/desktop/scripts/desktop-product-identity.mjs";
import { createRedboxUpdateVerifier } from "../../packages/desktop/src/main/redbox-update/index.ts";
import { createCandidateReport } from "./candidate-artifacts.mjs";

const local = {
  ...collectBuildMetadata({
    ZCODE_ENV: "production",
    ZCODE_REDBOX_IDENTITY: "1",
    ZCODE_PRODUCT_VERSION: "1.0.1",
  }),
  appId: desktopProductIdentities.redbox.appId,
  platform: "win32",
  arch: "x64",
};
const old = generateKeyPairSync("ed25519");
const next = generateKeyPairSync("ed25519");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const keyId = (key) => hash(key.export({ format: "der", type: "spki" }));
const sample = Buffer.from("simulated portable archive bytes");
const commit = "ab".repeat(20);
const encode = (value) => Buffer.from(`${JSON.stringify(value)}\n`);
const fixture = (patch = {}, keys = old, serialize = encode) => {
  const productVersion = patch.productVersion ?? "1.0.2";
  const sourceCommit = patch.sourceCommit ?? commit;
  const name = `ZCode-Redbox-${productVersion}-${sourceCommit.slice(0, 8)}-Win-x64-portable.zip`;
  // 独立构造发布方字节，不能用被测校验器生成自己的期望值。
  const data = {
    schema: "redbox-update-v1",
    keyId: keyId(keys.publicKey),
    repositoryId: "1512711852",
    ownerId: "316807651",
    appId: "io.github.zcodefork1512711852.redbox",
    productName: "ZCode Redbox",
    channel: "stable",
    productVersion,
    appVersion: local.appVersion,
    sourceCommit,
    platform: "win32",
    arch: "x64",
    packageType: "portable-zip",
    name,
    size: sample.length,
    sha256: hash(sample),
    ...patch,
  };
  const manifest = serialize(data);
  const signature = sign(null, manifest, keys.privateKey);
  const tag = `redbox-v${productVersion}`;
  const asset = (id, name, size) => ({ id, name, size, state: "uploaded" });
  return {
    repository: { id: 1512711852, owner: { id: 316807651 } },
    release: {
      id: 101,
      draft: false,
      prerelease: false,
      published_at: "2026-01-01T00:00:00Z",
      tag_name: tag,
      target_commitish: "main",
      assets: [
        asset(10, "redbox-update-v1.json", manifest.length),
        asset(11, "redbox-update-v1.json.sig", signature.length),
        asset(12, data.name, data.size),
      ],
    },
    tag: { name: tag, commit: { sha: sourceCommit } },
    manifest,
    signature,
  };
};
const verifier = createRedboxUpdateVerifier(local, [old.publicKey]);
const check = (input) => verifier.check(input);
function reject(input, reason) {
  const result = check(input);
  assert.equal(result.status, "rejected");
  if (reason) assert.equal(result.reason, reason);
  assert.deepEqual(Object.keys(result).sort(), ["reason", "status"]);
}

test("U01: build and verifier agree on strict Redbox versions, including numeric ordering", () => {
  for (const version of ["1.0.0", "1.0.1", "1.10.0", "65535.65535.65535"]) {
    assert.ok(isStableRedboxVersion(version));
  }
  for (const version of [
    "0.9.1",
    "1.0",
    "01.2.3",
    "1.02.3",
    "1.2.03",
    "1.2.3\n",
    "1.2.3+foo",
    "1.2.3-rc",
    "v2.0.0",
    "1.65536.0",
    "65536.0.0",
    null,
    123,
  ]) {
    assert.equal(isStableRedboxVersion(version), false);
    assert.equal(
      createRedboxUpdateVerifier({ ...local, productVersion: version }, [old.publicKey]).check(
        fixture(),
      ).reason,
      "local-build",
    );
    reject(fixture({ productVersion: version }));
  }
  assert.deepEqual(check(fixture({ productVersion: "1.0.0" })), { status: "older" });
  assert.deepEqual(
    check(fixture({ productVersion: local.productVersion, sourceCommit: local.buildCommitId })),
    { status: "current" },
  );
  reject(fixture({ productVersion: local.productVersion }), "version-conflict");
  const numeric = createRedboxUpdateVerifier({ ...local, productVersion: "1.9.9" }, [
    old.publicKey,
  ]);
  assert.equal(numeric.check(fixture({ productVersion: "1.10.0" })).status, "available");
  assert.equal(
    numeric.check(fixture({ productVersion: "1.8.0", appVersion: "8.0.0" })).status,
    "older",
  );
  reject(fixture({ appVersion: "4.1.99" }), "baseline");
  assert.equal(check(fixture({ appVersion: "4.10.0" })).status, "available");
});

test("U02: only the correct repository, resolved stable tag, platform and product qualify", () => {
  for (const patch of [
    { productFlavor: "production" },
    { productFlavor: "preview" },
    { appId: "dev.zcode.app" },
    { platform: "linux" },
    { arch: "arm64" },
    { buildCommitId: "short" },
    { appVersion: "dev" },
  ]) {
    assert.equal(
      createRedboxUpdateVerifier({ ...local, ...patch }, [old.publicKey]).check(fixture()).reason,
      "local-build",
    );
  }
  const item = fixture();
  assert.deepEqual(check({ repository: item.repository, release: null }), { status: "no-release" });
  for (const bad of [
    null,
    {},
    { id: 42, owner: { id: 316807651 } },
    { id: 1512711852, owner: { id: 42 } },
  ]) {
    reject({ ...item, repository: bad }, "source");
  }
  for (const field of ["draft", "prerelease"]) {
    assert.deepEqual(check({ ...item, release: { ...item.release, [field]: true } }), {
      status: "not-stable",
    });
    reject({ ...item, release: { ...item.release, [field]: "false" } });
  }
  for (const patch of [
    { id: 0 },
    { published_at: null },
    { published_at: "bad" },
    { tag_name: "v1.0.2" },
    { tag_name: "redbox-v1.0.3" },
  ]) {
    reject({ ...item, release: { ...item.release, ...patch } });
  }
  reject({ ...item, tag: { ...item.tag, commit: { sha: "ac".repeat(20) } } }, "binding");
  reject({ ...item, tag: { ...item.tag, name: "redbox-v2.1.0" } }, "binding");
  reject({ ...item, tag: undefined });
  reject({ ...item, release: undefined });
});

test("U03: local Ed25519 pins only, rotation, removal and modified signatures", () => {
  const item = fixture();
  for (const pins of [
    [],
    [old.privateKey],
    [old.publicKey, old.publicKey],
    [generateKeyPairSync("ed448").publicKey],
  ]) {
    assert.deepEqual(createRedboxUpdateVerifier(local, pins).check(item), {
      status: "rejected",
      reason: "trust",
    });
  }
  assert.equal(createRedboxUpdateVerifier(local).check(item).reason, "trust");
  const rotated = fixture({}, next);
  const pins = [old.publicKey, next.publicKey];
  const both = createRedboxUpdateVerifier(local, pins);
  pins.length = 0;
  assert.equal(both.check(item).status, "available");
  assert.equal(both.check(rotated).status, "available");
  assert.equal(createRedboxUpdateVerifier(local, [next.publicKey]).check(item).reason, "signature");
  reject({ ...rotated, publicKey: next.publicKey }, "signature");
  reject(fixture({ keyId: keyId(next.publicKey) }), "binding");
  for (const signature of [
    undefined,
    null,
    "",
    Buffer.alloc(64),
    item.signature.subarray(1),
    Buffer.concat([item.signature, Buffer.of(0)]),
  ]) {
    reject({ ...item, signature }, "signature");
  }
  item.manifest[3] ^= 1;
  reject(item, "signature");
  const prior = fixture({ productVersion: "1.0.0" });
  prior.signature[0] ^= 1;
  reject(prior, "signature");
});

test("U04: a valid signature cannot authorize malformed bytes, foreign products or candidates", () => {
  const unsigned = createCandidateReport(
    { productVersion: "1.0.2", appVersion: "4.2.0", buildCommitId: commit },
    [],
  );
  reject(
    fixture({}, old, () => encode(unsigned)),
    "manifest",
  );
  for (const serialize of [
    () => Buffer.alloc(0),
    () => Buffer.of(0xff),
    () => Buffer.alloc(16385),
    () => Buffer.from("not JSON"),
    () => encode(null),
    () => encode([]),
    (data) => Buffer.from(JSON.stringify(data)),
    (data) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), encode(data)]),
    (data) => Buffer.from(encode(data).toString().replace("{", '{"channel":"stable",')),
    (data) => encode({ ...data, url: "https://untrusted.invalid" }),
  ])
    reject(fixture({}, old, serialize), "manifest");
  for (const patch of [
    { schema: "legacy" },
    { repositoryId: "42" },
    { ownerId: "43" },
    { appId: "dev.zcode.app" },
    { productName: "ZCode" },
    { platform: "darwin" },
    { arch: "arm64" },
    { channel: "preview" },
    { packageType: "nsis" },
    { sourceCommit: "AB".repeat(20) },
    { sourceCommit: "abcd" },
    { name: "../other.zip" },
    { name: "other.exe" },
    { size: -1 },
    { size: 0.5 },
    { size: 524288001 },
    { sha256: "x".repeat(64) },
    { sha256: "A".repeat(64) },
    { sha256: "aa" },
  ])
    reject(fixture(patch));
});

test("U04: unique uploaded assets must match; arbitrary remote links are not returned", () => {
  const item = fixture();
  const [manifest, signature, zip] = item.release.assets;
  const snapshot = (assets) => ({ ...item, release: { ...item.release, assets } });
  for (const assets of [
    [],
    [manifest, signature],
    [zip, signature],
    [manifest, zip],
    [manifest, signature, zip, { ...zip, id: 88, name: zip.name.toUpperCase() }],
    [manifest, signature, zip, { ...zip, id: 88, name: "second.zip" }],
    [manifest, signature, zip, { ...manifest, id: 89 }],
    [manifest, signature, { ...zip, id: signature.id }],
    [manifest, signature, { ...zip, size: zip.size - 1 }],
    [manifest, { ...signature, size: 63 }, zip],
    [{ ...manifest, size: 5 }, signature, zip],
    [manifest, signature, { ...zip, state: "new" }],
    [manifest, null, zip],
    Array(101).fill(zip),
  ])
    reject(snapshot(assets), "assets");
  const offer = check(
    snapshot([{ ...zip, browser_download_url: "https://untrusted.invalid" }, signature, manifest]),
  );
  assert.equal(offer.status, "available");
  assert.equal(offer.releaseId, 101);
  assert.equal(offer.assetId, zip.id);
  assert.equal(offer.name, zip.name);
  assert.ok(Object.isFrozen(offer));
  assert.ok(!JSON.stringify(offer).includes("untrusted"));
});

test("U02: published dates must not be silently normalized to a different day", () => {
  for (const published_at of ["2026-02-29T00:00:00Z", "2027-01-01T24:00:00Z"]) {
    const item = fixture();
    item.release.published_at = published_at;
    reject(item, "release");
  }
});

test("U04: an optional GitHub digest must agree with the exact signed release files", () => {
  const item = fixture();
  const bytes = [item.manifest, item.signature, sample];
  const assets = item.release.assets;
  for (const [i, asset] of assets.entries()) {
    asset.digest = null;
    assert.equal(check(item).status, "available");
    asset.digest = `sha256:${hash(bytes[i])}`;
    assert.equal(check(item).status, "available");
    for (const bad of ["", "sha256:invalid", `sha256:${hash(Buffer.of(i))}`]) {
      const changed = assets.with(i, { ...asset, digest: bad });
      reject({ ...item, release: { ...item.release, assets: changed } }, "assets");
    }
  }
});

test("U05: a trusted offer checks actual streamed byte counts and digest, never installs", async () => {
  const item = fixture();
  const offer = check(item);
  assert.equal(offer.status, "available");
  item.manifest.fill(0);
  item.release.assets[2].size = 999;
  assert.deepEqual(await offer.verifyPayload([sample.subarray(0, 4), sample.subarray(4)]), {
    status: "verified",
  });
  const damaged = Buffer.from(sample);
  damaged[0] ^= 1;
  assert.deepEqual(await offer.verifyPayload([damaged]), { status: "rejected", reason: "digest" });
  assert.equal((await offer.verifyPayload([sample.subarray(1)])).reason, "size");
  let ended = false;
  async function* overrun() {
    try {
      yield sample;
      yield Buffer.of(0);
      assert.fail("must not read past declared size");
    } finally {
      ended = true;
    }
  }
  assert.equal((await offer.verifyPayload(overrun())).reason, "size");
  assert.ok(ended);
  async function* interrupted() {
    yield sample;
    throw new Error("sensitive detail");
  }
  assert.deepEqual(await offer.verifyPayload(interrupted()), {
    status: "rejected",
    reason: "read",
  });
  assert.equal((await offer.verifyPayload(["not bytes"])).reason, "read");
  assert.equal(offer.install, undefined);
});
