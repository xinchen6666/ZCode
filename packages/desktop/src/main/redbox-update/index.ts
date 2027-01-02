import { createHash, KeyObject, verify } from "node:crypto";
import {
  desktopProductIdentities,
  isStableRedboxVersion,
} from "../../../scripts/desktop-product-identity.mjs";
import type {
  PackageCheck,
  RedboxBuild,
  RedboxUpdateVerifier,
  ReleaseSnapshot,
  UpdateCheck,
  UpdateRejection,
} from "./contract.js";

const PRODUCT = desktopProductIdentities.redbox;
const REPOSITORY_ID = 1512711852;
const OWNER_ID = 316807651;
const MANIFEST_NAME = "redbox-update-v1.json";
const SIGNATURE_NAME = `${MANIFEST_NAME}.sig`;
const MAX_MANIFEST_BYTES = 16 * 1024;
const SIGNATURE_BYTES = 64;
const MAX_PACKAGE_BYTES = 500 * 1024 * 1024;
const MAX_ASSETS = 100;
const MAX_KEYS = 4;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

type JsonObject = Record<string, unknown>;

function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function reject(reason: UpdateRejection): UpdateCheck {
  return Object.freeze({ status: "rejected", reason });
}

/** Both operands have already passed the same strict Windows build version validator. */
function compare(a: string, b: string): number {
  const fields = b.split(".");
  for (const [index, part] of a.split(".").entries()) {
    const diff = Number(part) - Number(fields[index]);
    if (diff !== 0) return diff;
  }
  return 0;
}

function validBuild(build: RedboxBuild): boolean {
  return (
    build.productFlavor === PRODUCT.flavor &&
    build.appId === PRODUCT.appId &&
    build.platform === "win32" &&
    build.arch === "x64" &&
    isStableRedboxVersion(build.productVersion) &&
    isStableRedboxVersion(build.appVersion) &&
    typeof build.buildCommitId === "string" &&
    SHA.test(build.buildCommitId)
  );
}

function pinKeys(keys: readonly KeyObject[]) {
  const pins = new Map<string, KeyObject>();
  if (!Array.isArray(keys) || keys.length === 0 || keys.length > MAX_KEYS) return;
  for (const key of keys) {
    if (!(key instanceof KeyObject) || key.type !== "public" || key.asymmetricKeyType !== "ed25519")
      return;
    const id = createHash("sha256")
      .update(key.export({ format: "der", type: "spki" }))
      .digest("hex");
    if (pins.has(id)) return;
    pins.set(id, key);
  }
  return pins;
}

function authenticate(bytes: Buffer, signature: Buffer, pins: ReadonlyMap<string, KeyObject>) {
  // 不使用未验清单指定的算法或公钥。先验证原始字节，再解析和核对签名者指纹。
  for (const [id, key] of pins) {
    if (verify(null, bytes, key, signature)) return id;
  }
  return undefined;
}

function parseManifest(bytes: Buffer) {
  const m: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  );
  if (
    !object(m) ||
    m.schema !== "redbox-update-v1" ||
    typeof m.keyId !== "string" ||
    !DIGEST.test(m.keyId) ||
    m.repositoryId !== String(REPOSITORY_ID) ||
    m.ownerId !== String(OWNER_ID) ||
    m.appId !== PRODUCT.appId ||
    m.productName !== PRODUCT.productName ||
    m.channel !== "stable" ||
    !isStableRedboxVersion(m.productVersion) ||
    !isStableRedboxVersion(m.appVersion) ||
    typeof m.sourceCommit !== "string" ||
    !SHA.test(m.sourceCommit) ||
    m.platform !== "win32" ||
    m.arch !== "x64" ||
    m.packageType !== "portable-zip" ||
    typeof m.name !== "string" ||
    !positive(m.size) ||
    m.size > MAX_PACKAGE_BYTES ||
    typeof m.sha256 !== "string" ||
    !DIGEST.test(m.sha256)
  )
    return;
  const expected = `ZCode-Redbox-${m.productVersion}-${m.sourceCommit.slice(0, 8)}-Win-x64-portable.zip`;
  if (m.name !== expected) return;

  // 固定 v1 字段、顺序和编码。只比较解析后的对象会吞掉重复键、额外字段和非规范数字。
  const document = {
    schema: m.schema,
    keyId: m.keyId,
    repositoryId: m.repositoryId,
    ownerId: m.ownerId,
    appId: m.appId,
    productName: m.productName,
    channel: m.channel,
    productVersion: m.productVersion,
    appVersion: m.appVersion,
    sourceCommit: m.sourceCommit,
    platform: m.platform,
    arch: m.arch,
    packageType: m.packageType,
    name: m.name,
    size: m.size,
    sha256: m.sha256,
  };
  if (!bytes.equals(Buffer.from(`${JSON.stringify(document)}\n`))) return;
  return document;
}

function fileFacts(bytes: Buffer) {
  return { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

function findPackage(
  assets: unknown,
  manifest: Buffer,
  signature: Buffer,
  file: { readonly name: string; readonly size: number; readonly sha256: string },
): number | undefined {
  if (!Array.isArray(assets) || assets.length < 3 || assets.length > MAX_ASSETS) return;
  const ids = new Set<number>();
  const names = new Set<string>();
  const required = new Map<string, { readonly size: number; readonly sha256: string }>([
    [MANIFEST_NAME, fileFacts(manifest)],
    [SIGNATURE_NAME, fileFacts(signature)],
    [file.name, file],
  ]);
  let assetId: number | undefined;
  for (const asset of assets) {
    if (
      !object(asset) ||
      !positive(asset.id) ||
      ids.has(asset.id) ||
      typeof asset.name !== "string" ||
      !asset.name ||
      asset.name.length > 255 ||
      names.has(asset.name.toLowerCase())
    )
      return;
    names.add(asset.name.toLowerCase());
    ids.add(asset.id);
    const expected = required.get(asset.name);
    if (!expected) {
      if (/\.zip$/i.test(asset.name)) return;
      continue;
    }
    if (asset.state !== "uploaded" || asset.size !== expected.size) return;
    // 远端 digest 只做额外的一致性检查，绝不能取代本地签名和包字节校验。
    if (asset.digest != null && asset.digest !== `sha256:${expected.sha256}`) return;
    if (asset.name === file.name) assetId = asset.id;
    required.delete(asset.name);
  }
  return required.size === 0 ? assetId : undefined;
}

async function verifyPayload(
  chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  size: number,
  sha256: string,
): Promise<PackageCheck> {
  const hash = createHash("sha256");
  let total = 0;
  try {
    for await (const chunk of chunks) {
      if (!(chunk instanceof Uint8Array)) return { status: "rejected", reason: "read" };
      total += chunk.byteLength;
      if (total > size) return { status: "rejected", reason: "size" };
      hash.update(chunk);
    }
    if (total !== size) return { status: "rejected", reason: "size" };
    if (hash.digest("hex") !== sha256) return { status: "rejected", reason: "digest" };
    return { status: "verified" };
  } catch {
    return { status: "rejected", reason: "read" };
  }
}

function inspect(
  build: RedboxBuild,
  pins: ReadonlyMap<string, KeyObject> | undefined,
  snapshot: ReleaseSnapshot,
): UpdateCheck {
  if (!validBuild(build)) return reject("local-build");
  const { repository, release, tag, manifest, signature } = snapshot;
  if (
    !object(repository) ||
    repository.id !== REPOSITORY_ID ||
    !object(repository.owner) ||
    repository.owner.id !== OWNER_ID
  )
    return reject("source");
  if (release === null) return Object.freeze({ status: "no-release" });
  if (
    !object(release) ||
    !positive(release.id) ||
    typeof release.draft !== "boolean" ||
    typeof release.prerelease !== "boolean"
  )
    return reject("release");
  if (release.draft || release.prerelease) return Object.freeze({ status: "not-stable" });
  if (
    typeof release.published_at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(release.published_at) ||
    !Number.isFinite(Date.parse(release.published_at)) ||
    // Date.parse 会把非闰年的 2 月 29 日等无效日历输入进位，必须验证往返一致。
    new Date(release.published_at).toISOString() !== release.published_at.replace("Z", ".000Z")
  )
    return reject("release");
  if (!pins) return reject("trust");
  if (
    !(manifest instanceof Uint8Array) ||
    !manifest.byteLength ||
    manifest.byteLength > MAX_MANIFEST_BYTES
  )
    return reject("manifest");
  if (!(signature instanceof Uint8Array) || signature.byteLength !== SIGNATURE_BYTES)
    return reject("signature");
  const bytes = Buffer.from(manifest);
  const proof = Buffer.from(signature);
  const signer = authenticate(bytes, proof, pins);
  if (!signer) return reject("signature");
  const signed = parseManifest(bytes);
  if (!signed) return reject("manifest");
  const { productVersion, appVersion, sourceCommit, name, size, sha256 } = signed;
  if (
    signed.keyId !== signer ||
    release.tag_name !== `redbox-v${productVersion}` ||
    !object(tag) ||
    tag.name !== release.tag_name ||
    !object(tag.commit) ||
    tag.commit.sha !== sourceCommit
  )
    return reject("binding");
  const assetId = findPackage(release.assets, bytes, proof, signed);
  if (assetId === undefined) return reject("assets");
  const order = compare(productVersion, build.productVersion);
  if (order < 0) return Object.freeze({ status: "older" });
  if (order === 0) {
    if (sourceCommit !== build.buildCommitId || appVersion !== build.appVersion)
      return reject("version-conflict");
    return Object.freeze({ status: "current" });
  }
  if (compare(appVersion, build.appVersion) < 0) return reject("baseline");
  // 只交付稳定的资产标识，不把响应提供的下载 URL、路径或安装指令交给调用方。
  const offer: Extract<UpdateCheck, { status: "available" }> = {
    status: "available",
    productVersion,
    appVersion,
    sourceCommit,
    releaseId: release.id,
    assetId,
    name,
    size,
    sha256,
    verifyPayload: (chunks) => verifyPayload(chunks, size, sha256),
  };
  return Object.freeze(offer);
}

/** Offline only. Trust is supplied once by local composition, never as part of the release. */
export function createRedboxUpdateVerifier(
  current: RedboxBuild,
  trustedKeys: readonly KeyObject[] = [],
): RedboxUpdateVerifier {
  const build = Object.freeze({ ...current });
  const pins = pinKeys(trustedKeys);
  return Object.freeze({
    check(snapshot: ReleaseSnapshot): UpdateCheck {
      try {
        return inspect(build, pins, snapshot);
      } catch {
        // JSON / UTF-8 / 密码库异常可能包含输入片段，不能把原始异常传给界面或日志。
        return reject("manifest");
      }
    },
  });
}
