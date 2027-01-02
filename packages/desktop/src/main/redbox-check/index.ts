import type { KeyObject } from "node:crypto";
import { setTimeout as simulateIO } from "node:timers/promises";
import type { RedboxBuild } from "../redbox-update/contract.js";
import type { RedboxPreviewSession } from "./contract.js";
import { simulatedRelease } from "./fixture.js";
import { createSession } from "./session.js";
import { createDownloadSlot, createReleaseSession } from "./release.js";
import { createGitHubReleaseSource } from "./github.js";

const SIMULATED_LATENCY_MS = 800;

// R2-D 才可通过受审的发布流程预置公钥。不从用户设置、环境变量、网络或演示夹具加载。
const RELEASE_KEYS: readonly KeyObject[] = Object.freeze([]);

/** Main creates exactly one client. Its session factory creates per-window authorization state. */
export function createRedboxReleaseClient(options: {
  readonly userData: string;
  readonly fetch: typeof fetch | undefined;
}) {
  const source = options.fetch
    ? createGitHubReleaseSource(options.fetch)
    : {
        read: async () => ({ failure: "unavailable" as const }),
        open: async () => ({ failure: "unavailable" as const }),
      };
  const slot = createDownloadSlot();
  return (build: RedboxBuild): RedboxPreviewSession =>
    createReleaseSession(build, {
      source,
      slot,
      userData: options.userData,
      trustedKeys: RELEASE_KEYS,
    });
}

/** R2-B simulation only: never used as a fallback by the release client. */
export function createRedboxPreviewSession(build: RedboxBuild): RedboxPreviewSession {
  return createSession(build, async (signal) => {
    // 明确模拟可取消的 I/O；只有这个演示源有延时，状态同步不依赖计时器。
    await simulateIO(SIMULATED_LATENCY_MS, undefined, { signal });
    return simulatedRelease();
  });
}
