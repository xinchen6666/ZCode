import { createPublicKey } from "node:crypto";
import type { ReleaseSnapshot } from "../redbox-update/contract.js";

// 仅供离线演示：一次性测试密钥的公开部分和固定签名。不得将此公钥加入正式发行信任链。
const SAMPLE_SPKI = "MCowBQYDK2VwAyEAhLEP4eX7ok3uCYcNty3btQ6So/UjXQSXuQpkULKC8B8=";
const SAMPLE_SIGNATURE =
  "QVQoEkeZc+kWx+K8FKaE4N2d2zEcDufNGnI56X3UbZ0qerm8uPvOVF3Ga6ywKJeZguOu46qa8uhxFgh8qaEQAw==";
const VERSION = "1.0.2";
const COMMIT = "0ec0b61935c58f5635f145276a690f980a21b302";
const TAG = `redbox-v${VERSION}`;
const SIZE = 254 * 1024 * 1024;
const NAME = `ZCode-Redbox-${VERSION}-${COMMIT.slice(0, 8)}-Win-x64-portable.zip`;

export function simulationKey() {
  return createPublicKey({ key: Buffer.from(SAMPLE_SPKI, "base64"), format: "der", type: "spki" });
}

// 固定示例只有元数据，不存在可下载的包。每次重建字节，防止某个窗口修改共享 Buffer。
export function simulatedRelease(): ReleaseSnapshot {
  const document = {
    schema: "redbox-update-v1",
    keyId: "65f9aeaf5c5e72728ef9dc6e15df8390aeb45a582f6313cf9737c3123b57ee2b",
    repositoryId: "1512711852",
    ownerId: "316807651",
    appId: "io.github.zcodefork1512711852.redbox",
    productName: "ZCode Redbox",
    channel: "stable",
    productVersion: VERSION,
    appVersion: "4.2.0",
    sourceCommit: COMMIT,
    platform: "win32",
    arch: "x64",
    packageType: "portable-zip",
    name: NAME,
    size: SIZE,
    sha256: "2eebfc50d11f360b988ac2d7c7ebac6d84b02b734a91b34558127bace20c0541",
  };
  const manifest = Buffer.from(`${JSON.stringify(document)}\n`);
  const signature = Buffer.from(SAMPLE_SIGNATURE, "base64");
  return {
    repository: { id: 1512711852, owner: { id: 316807651 } },
    release: {
      id: 1,
      tag_name: TAG,
      draft: false,
      prerelease: false,
      published_at: "2026-01-01T00:00:00Z",
      assets: [
        { id: 1, name: "redbox-update-v1.json", size: manifest.length, state: "uploaded" },
        { id: 2, name: "redbox-update-v1.json.sig", size: signature.length, state: "uploaded" },
        { id: 3, name: NAME, size: SIZE, state: "uploaded" },
      ],
    },
    tag: { name: TAG, commit: { sha: COMMIT } },
    manifest,
    signature,
  };
}
