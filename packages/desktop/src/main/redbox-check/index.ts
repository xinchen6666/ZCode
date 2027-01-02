import { setTimeout as simulateIO } from "node:timers/promises";
import type { RedboxBuild } from "../redbox-update/contract.js";
import type { RedboxPreviewSession } from "./contract.js";
import { simulatedRelease } from "./fixture.js";
import { createSession } from "./session.js";

const SIMULATED_LATENCY_MS = 800;

/** One instance per eligible WebContents. No configurable endpoint, credentials or install port. */
export function createRedboxPreviewSession(build: RedboxBuild): RedboxPreviewSession {
  return createSession(build, async (signal) => {
    // 明确模拟可取消的 I/O；只有这个演示源有延时，状态同步不依赖计时器。
    await simulateIO(SIMULATED_LATENCY_MS, undefined, { signal });
    return simulatedRelease();
  });
}
