import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  IPlatformService,
  RedboxDownloadError,
  RedboxUpdatePort,
  RedboxUpdatePreview,
} from "@zcode/shared";
import type { AvailableUpdate, PreviewError } from "./contract.js";

const PROGRESS_INTERVAL_MS = 400;

interface View {
  readonly scope: object;
  readonly snapshot?: RedboxUpdatePreview;
  readonly checking?: boolean;
  readonly cancelled?: boolean;
  readonly cancelling?: boolean;
  readonly error?: PreviewError;
  readonly open?: boolean;
}

interface Operation {
  readonly id: string;
  readonly offer?: AvailableUpdate;
  readonly resumed?: boolean;
  cancelling?: boolean;
}

// 轮询与取消后的对账都只读当前窗口的 Main 快照，不能并行读出乱序进度。
function serialReader(port: RedboxUpdatePort) {
  let previous = Promise.resolve();
  return () => {
    const read = previous.then(() => port.read());
    previous = read.then(
      () => undefined,
      () => undefined,
    );
    return read;
  };
}

function expire(scope: object, { mode, currentVersion, lastCheckedAt }: AvailableUpdate): View {
  return {
    scope,
    snapshot: { mode, currentVersion, lastCheckedAt, kind: "error", code: "stale" },
    error: "stale",
  };
}

function asView(scope: object, snapshot: RedboxUpdatePreview): View {
  if (snapshot.mode !== "simulation" && snapshot.mode !== "github") {
    return { scope, error: "unavailable" };
  }
  if (snapshot.kind === "error") return { scope, snapshot, error: snapshot.code };
  if (
    snapshot.kind === "available" &&
    snapshot.download?.kind === "failed" &&
    snapshot.download.code === "stale"
  ) {
    return expire(scope, snapshot);
  }
  return { scope, snapshot };
}

function cancelledCheck(scope: object, snapshot?: RedboxUpdatePreview): View {
  // GitHub 重查已撤销未下载的旧授权；取消不能让浏览器中的旧 offer 复活。
  if (
    snapshot?.mode === "github" &&
    snapshot.kind === "available" &&
    snapshot.download?.kind !== "downloaded"
  ) {
    return expire(scope, snapshot);
  }
  return { scope, snapshot, cancelled: true };
}

function transferResult(scope: object, offer: AvailableUpdate, result: RedboxUpdatePreview): View {
  if (result.mode === "github" && result.kind === "error") {
    if (result.code === "busy") return failed(scope, offer, "busy");
    return asView(scope, result);
  }
  if (
    result.mode !== "github" ||
    result.kind !== "available" ||
    result.offerId !== offer.offerId ||
    !result.download ||
    result.download.kind === "downloading"
  )
    return expire(scope, offer);
  return asView(scope, result);
}

function failed(scope: object, offer: AvailableUpdate, code: RedboxDownloadError): View {
  return asView(scope, { ...offer, download: { kind: "failed", code } });
}

export function canDownload(offer: AvailableUpdate, port: RedboxUpdatePort) {
  return (
    offer.mode === "github" &&
    typeof offer.offerId === "string" &&
    Boolean(offer.offerId.trim()) &&
    typeof port.download === "function" &&
    offer.download?.kind !== "downloading" &&
    offer.download?.kind !== "downloaded" &&
    !(offer.download?.kind === "failed" && offer.download.code === "stale")
  );
}

export function useRedboxUpdate(platform: IPlatformService, port: RedboxUpdatePort) {
  const scope = useMemo(() => ({ platform, port, read: serialReader(port) }), [platform, port]);
  const [state, setState] = useState<View | null>(null);
  const active = useRef<Operation | null>(null);
  // 切换平台的第一帧就隐藏原窗口的版本、详情和进度。
  const view = state?.scope === scope ? state : null;
  const offer =
    view?.snapshot?.kind === "available" && !view.checking && !view.error ? view.snapshot : null;
  const progressId =
    offer?.mode === "github" && offer.download?.kind === "downloading"
      ? offer.download.requestId
      : undefined;
  const cancelling = Boolean(view?.cancelling);

  useLayoutEffect(() => {
    let disposed = false;
    setState(null);
    async function read() {
      try {
        const snapshot = await scope.read();
        if (disposed) return;
        // 重新进入设置只接续观察同一窗口进行中的下载，绝不调用 download 重启任务。
        if (
          snapshot.mode === "github" &&
          snapshot.kind === "available" &&
          snapshot.download?.kind === "downloading"
        ) {
          active.current = { id: snapshot.download.requestId, offer: snapshot, resumed: true };
        }
        setState(asView(scope, snapshot));
      } catch {
        if (!disposed) setState({ scope, error: "unavailable" });
      }
    }
    void read();
    return () => {
      disposed = true;
      const op = active.current;
      active.current = null;
      if (op && !op.cancelling) {
        // 即使旧 preload 已断开，取消异常也不得在卸载时泄露或重新提交。
        void Promise.resolve()
          .then(() => scope.port.cancel(op.id))
          .catch(() => undefined);
      }
    };
  }, [scope]);

  useEffect(() => {
    const op = active.current;
    if (!progressId || !op?.offer || op.id !== progressId || cancelling) return;
    const initial = op.offer;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const current = () => !stopped && active.current === op && !op.cancelling;
    const poll = async () => {
      if (!current()) return;
      try {
        const result = await scope.read();
        if (!current()) return;
        if (
          result.mode === "github" &&
          result.kind === "available" &&
          result.offerId === initial.offerId &&
          result.download?.kind === "downloading" &&
          result.download.requestId === op.id
        ) {
          setState((previous) =>
            previous?.scope === scope ? { ...previous, snapshot: result } : previous,
          );
        } else if (op.resumed) {
          // 本组件发起时由 download Promise 提交终态；重新挂载后才以 read 为准。
          active.current = null;
          const terminal = transferResult(scope, initial, result);
          setState((previous) => ({ ...terminal, open: previous?.open }));
        }
      } catch {
        // 读取进度失败不是下载失败。若没有原 Promise，则停止观察并要求显式重查。
        if (current() && op.resumed) {
          active.current = null;
          setState({ scope, error: "unavailable" });
        }
      }
      if (current()) timer = setTimeout(poll, PROGRESS_INTERVAL_MS);
    };
    timer = setTimeout(poll, PROGRESS_INTERVAL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [scope, progressId, cancelling]);

  async function check() {
    if (!view || active.current) return;
    const op: Operation = { id: crypto.randomUUID() };
    active.current = op;
    const previous = { scope, snapshot: view.snapshot };
    setState({ ...previous, checking: true });
    try {
      const result = await scope.port.check(op.id);
      if (active.current !== op || op.cancelling) return;
      if (view.snapshot && result.mode !== view.snapshot.mode)
        throw new Error("Unexpected update source");
      if (result.kind === "cancelled") setState(cancelledCheck(scope, view.snapshot));
      else if (result.kind === "error" && result.code === "busy")
        setState({ ...previous, error: "busy" });
      else setState({ ...asView(scope, result), open: result.kind === "available" });
    } catch {
      if (active.current === op && !op.cancelling) setState({ ...previous, error: "unavailable" });
    } finally {
      if (active.current === op && !op.cancelling) active.current = null;
    }
  }

  async function download() {
    if (
      active.current ||
      !offer?.offerId ||
      !scope.port.download ||
      !canDownload(offer, scope.port)
    )
      return;
    const op: Operation = { id: crypto.randomUUID(), offer };
    active.current = op;
    setState({
      scope,
      open: true,
      snapshot: {
        ...offer,
        download: { kind: "downloading", requestId: op.id, received: 0, bytesPerSecond: 0 },
      },
    });
    let terminal: View;
    try {
      terminal = transferResult(scope, offer, await scope.port.download(op.id, offer.offerId));
    } catch {
      terminal = failed(scope, offer, "unavailable");
    }
    if (active.current !== op || op.cancelling) return;
    active.current = null;
    setState((previous) => ({ ...terminal, open: previous?.open }));
  }

  async function cancel() {
    const op = active.current;
    if (!op || !view || op.cancelling) return;
    // 在取消确认前不能再次下载。Main 会等文件和锁释放；同时完成的下载以清理后的快照为准。
    op.cancelling = true;
    setState({ ...view, cancelling: true });
    try {
      await scope.port.cancel(op.id);
      if (active.current !== op) return;
      if (op.offer) {
        const terminal = transferResult(scope, op.offer, await scope.read());
        if (active.current === op) setState((previous) => ({ ...terminal, open: previous?.open }));
      } else {
        setState(cancelledCheck(scope, view.snapshot));
      }
    } catch {
      if (active.current === op) setState({ scope, error: "unavailable" });
    } finally {
      if (active.current === op) active.current = null;
    }
  }

  function showDetails(open: boolean) {
    if (offer)
      setState((previous) => (previous?.scope === scope ? { ...previous, open } : previous));
  }
  return { view, offer, downloading: Boolean(progressId), check, download, cancel, showDetails };
}
