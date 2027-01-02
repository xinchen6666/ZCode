import type { RedboxUpdatePreview } from "@zcode/shared";
import type { RedboxBuild, UpdateCheck } from "../redbox-update/contract.js";
import { createRedboxUpdateVerifier } from "../redbox-update/index.js";
import type { PreviewSource, RedboxPreviewSession } from "./contract.js";
import { simulationKey } from "./fixture.js";

const CHECK_DEADLINE_MS = 5_000;
type Failure = Extract<RedboxUpdatePreview, { kind: "error" }>["code"];
interface Pending {
  readonly id: string;
  readonly cancel: () => void;
}

/** Internal only. Injection changes untrusted source data, never the verification policy. */
export function createSession(
  build: RedboxBuild,
  source: PreviewSource,
  deadlineMs = CHECK_DEADLINE_MS,
): RedboxPreviewSession {
  const identity = { mode: "simulation" as const, currentVersion: build.productVersion };
  const verifier = createRedboxUpdateVerifier(build, [simulationKey()]);
  let snapshot: RedboxUpdatePreview = Object.freeze({
    ...identity,
    kind: "idle",
    lastCheckedAt: null,
  });
  let active: Pending | undefined;
  let disposed = false;

  function error(code: Failure, lastCheckedAt: number | null): RedboxUpdatePreview {
    return Object.freeze({ ...identity, kind: "error", code, lastCheckedAt });
  }

  function project(result: UpdateCheck): RedboxUpdatePreview {
    const lastCheckedAt = Date.now();
    if (result.status === "rejected") return error("verification", lastCheckedAt);
    if (result.status === "available") {
      // R2-A 的结果含本地验包函数和资产 ID。只逐项投影界面需要的、已验签的字段。
      return Object.freeze({
        ...identity,
        kind: "available",
        lastCheckedAt,
        version: result.productVersion,
        appVersion: result.appVersion,
        sourceCommit: result.sourceCommit,
        size: result.size,
      });
    }
    return Object.freeze({ ...identity, kind: result.status, lastCheckedAt });
  }

  return {
    async read() {
      return snapshot;
    },
    async check(requestId) {
      if (disposed) return error("unavailable", null);
      if (active) return error("busy", snapshot.lastCheckedAt);
      return new Promise<RedboxUpdatePreview>((resolve) => {
        const controller = new AbortController();
        function finish(result: RedboxUpdatePreview) {
          // 请求标识可能重用。按操作对象判定归属，先释放所有权再中止源，防止迟到完成覆盖后续检查。
          if (active !== operation) return;
          active = undefined;
          clearTimeout(deadline);
          if (result.kind !== "cancelled") snapshot = result;
          resolve(result);
          if (
            result.kind === "cancelled" ||
            (result.kind === "error" && result.code === "timeout")
          ) {
            controller.abort();
          }
        }
        const operation: Pending = {
          id: requestId,
          cancel: () =>
            finish(
              Object.freeze({
                ...identity,
                kind: "cancelled",
                lastCheckedAt: snapshot.lastCheckedAt,
              }),
            ),
        };
        active = operation;
        const deadline = setTimeout(() => finish(error("timeout", Date.now())), deadlineMs);
        async function run() {
          const item = await source(controller.signal);
          if (active !== operation) return;
          if ("failure" in item) {
            const code =
              item.failure === "offline" || item.failure === "rate" ? item.failure : "unavailable";
            finish(error(code, Date.now()));
            return;
          }
          finish(project(verifier.check(item)));
        }
        // 不转发异常正文，不触发任何自动重试或官方回退。
        void run().catch(() => finish(error("unavailable", Date.now())));
      });
    },
    async cancel(requestId) {
      if (active?.id === requestId) active.cancel();
    },
    dispose() {
      disposed = true;
      active?.cancel();
      snapshot = error("unavailable", null);
    },
  };
}
