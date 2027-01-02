import { randomUUID, type KeyObject } from "node:crypto";
import type { RedboxUpdatePreview, RedboxDownloadState } from "@zcode/shared";
import type { RedboxBuild } from "../redbox-update/contract.js";
import { createRedboxUpdateVerifier } from "../redbox-update/index.js";
import type {
  DownloadSlot,
  GitHubReleaseSource,
  RedboxPreviewSession,
  VerifiedOffer,
} from "./contract.js";
import { stageRedboxPackage } from "./staging.js";
import { simulationKey } from "./fixture.js";

const CHECK_MS = 30_000;
const OFFER_MS = 15 * 60_000;
const TRANSFER_MS = 15 * 60_000;
const IDLE_MS = 30_000;
type Preview = RedboxUpdatePreview;
type OfferView = Extract<Preview, { kind: "available" }>;
type CheckCode = Extract<Preview, { kind: "error" }>["code"];
type TransferCode = Extract<RedboxDownloadState, { kind: "failed" }>["code"];

interface ReleaseOptions {
  readonly source: GitHubReleaseSource;
  readonly userData: string;
  readonly trustedKeys: readonly KeyObject[];
  readonly slot: DownloadSlot;
  readonly idleTimeoutMs?: number;
  readonly checkTimeoutMs?: number;
  readonly offerLifetimeMs?: number;
}

/** One writer for all sessions created by this Main instance. Never force-release another owner. */
export function createDownloadSlot(): DownloadSlot {
  let owner: symbol | undefined;
  return {
    acquire() {
      if (owner) return;
      const token = Symbol();
      owner = token;
      return () => {
        if (owner === token) owner = undefined;
      };
    },
  };
}

interface Attempt {
  readonly id: string;
  readonly controller: AbortController;
  readonly done: Promise<void>;
  readonly finish: () => void;
  timedOut: boolean;
}

function begin(id: string, deadlineMs: number): Attempt {
  const controller = new AbortController();
  const done = Promise.withResolvers<void>();
  const deadline = setTimeout(() => expire(attempt), deadlineMs);
  const attempt: Attempt = {
    id,
    controller,
    timedOut: false,
    done: done.promise,
    finish() {
      clearTimeout(deadline);
      done.resolve();
    },
  };
  return attempt;
}

function expire(attempt: Attempt) {
  if (attempt.controller.signal.aborted) return;
  attempt.timedOut = true;
  attempt.controller.abort();
}

// 除了通知传输取消，还要让当前调用及时结束；未响应取消的源若迟到交付下载流，必须归还。
function interruptible<T>(
  task: Promise<T>,
  signal: AbortSignal,
  late?: (value: T) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void task.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) late?.(value);
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** Internal composition seam. Production uses only the local immutable pins in the public factory. */
export function createReleaseSession(
  build: RedboxBuild,
  options: ReleaseOptions,
): RedboxPreviewSession {
  const { source, userData, slot, trustedKeys } = options;
  const identity = { mode: "github" as const, currentVersion: build.productVersion };
  // 即使误把演示公钥放入正式表也拒绝整张表，绝不把演示用签名当成可下载授权。
  const keys = trustedKeys.some((key) => key.equals(simulationKey())) ? [] : trustedKeys;
  const verifier = createRedboxUpdateVerifier(build, keys);
  let snapshot: Preview = Object.freeze({ ...identity, kind: "idle", lastCheckedAt: null });
  let grant: { value: VerifiedOffer; view: OfferView; expires: number } | undefined;
  let active: Attempt | undefined;
  let disposed = false;

  function error(code: CheckCode, lastCheckedAt = snapshot.lastCheckedAt): Preview {
    return Object.freeze({ ...identity, kind: "error", code, lastCheckedAt });
  }
  function commit(value: Preview): Preview {
    if (disposed) return error("unavailable", null);
    snapshot = Object.freeze(value);
    return snapshot;
  }
  function invalidate() {
    grant = undefined;
    // 用户已发起重新检查时，即使取消，旧授权也不能复活；保留上次检查时间。
    if (snapshot.kind === "available" && snapshot.download?.kind !== "downloaded")
      snapshot = error("stale");
  }
  function finish(attempt: Attempt) {
    if (active === attempt) active = undefined;
    attempt.finish();
  }
  async function check(id: string): Promise<Preview> {
    if (disposed) return error("unavailable", null);
    if (active) return error("busy");
    invalidate();
    const op = begin(id, options.checkTimeoutMs ?? CHECK_MS);
    active = op;
    const { signal } = op.controller;
    try {
      const data = await interruptible(source.read(signal), signal);
      signal.throwIfAborted();
      const lastCheckedAt = Date.now();
      if ("failure" in data) return commit(error(data.failure, lastCheckedAt));
      const result = verifier.check(data);
      if (result.status === "rejected")
        return commit(
          error(result.reason === "trust" ? "untrusted" : "verification", lastCheckedAt),
        );
      if (result.status !== "available")
        return commit({ ...identity, kind: result.status, lastCheckedAt });
      const view: OfferView = Object.freeze({
        ...identity,
        kind: "available",
        lastCheckedAt,
        offerId: randomUUID(),
        version: result.productVersion,
        appVersion: result.appVersion,
        size: result.size,
        sourceCommit: result.sourceCommit,
        publishedAt: data.publishedAt,
        notes: data.notes,
      });
      grant = {
        value: result,
        view,
        expires: performance.now() + (options.offerLifetimeMs ?? OFFER_MS),
      };
      return commit(view);
    } catch {
      if (signal.aborted && !op.timedOut)
        return { ...identity, kind: "cancelled", lastCheckedAt: snapshot.lastCheckedAt };
      grant = undefined;
      return commit(error(op.timedOut ? "timeout" : "offline", Date.now()));
    } finally {
      finish(op);
    }
  }

  async function download(id: string, offerId: string): Promise<Preview> {
    if (disposed) return error("unavailable", null);
    if (active) return error("busy");
    const target = grant;
    if (!target || target.view.offerId !== offerId) return error("stale");
    if (performance.now() >= target.expires) {
      invalidate();
      return error("stale");
    }
    if (snapshot.kind === "available" && snapshot.download?.kind === "downloaded") return snapshot;
    const release = slot.acquire();
    if (!release) return error("busy");
    const op = begin(id, TRANSFER_MS);
    active = op;
    const start = performance.now();
    const { signal } = op.controller;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const update = (download: RedboxDownloadState) =>
      commit({ ...target.view, download: Object.freeze(download) });
    const failed = (code: TransferCode) => update({ kind: "failed", code });
    const aborted = () => (op.timedOut ? failed("timeout") : update({ kind: "cancelled" }));
    const progress = (received: number) => {
      if (active !== op || disposed || signal.aborted) return;
      clearTimeout(idle);
      idle = setTimeout(() => expire(op), options.idleTimeoutMs ?? IDLE_MS);
      const bytesPerSecond = Math.floor((received * 1000) / Math.max(1, performance.now() - start));
      update({ kind: "downloading", requestId: id, received, bytesPerSecond });
    };
    const drop = (result: Awaited<ReturnType<GitHubReleaseSource["open"]>>) => {
      if (!("failure" in result)) void result.body?.cancel().catch(() => undefined);
    };
    try {
      progress(0);
      const response = await interruptible(source.open(target.value.assetId, signal), signal, drop);
      if (signal.aborted) {
        drop(response);
        return aborted();
      }
      if ("failure" in response) return failed(response.failure);
      // 取消后仍须等待文件句柄关闭及临时文件清理；不能让新窗口抢在清理之前写入。
      const result = await stageRedboxPackage({
        userData,
        offer: target.value,
        response,
        signal,
        onProgress: progress,
      });
      if (result.ok === true) return update({ kind: "downloaded" });
      if (result.code === "cancelled" || signal.aborted) return aborted();
      return failed(result.code);
    } catch {
      return signal.aborted ? aborted() : failed("unavailable");
    } finally {
      clearTimeout(idle);
      release();
      finish(op);
    }
  }

  return {
    async read() {
      if (!active && grant && performance.now() >= grant.expires) invalidate();
      return snapshot;
    },
    check,
    download,
    async cancel(id) {
      const op = active;
      if (!op || id !== op.id) return;
      op.controller.abort();
      await op.done;
    },
    async dispose() {
      disposed = true;
      grant = undefined;
      snapshot = error("unavailable", null);
      const op = active;
      op?.controller.abort();
      await op?.done;
    },
  };
}
