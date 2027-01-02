import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { PlatformChannels } from "@zcode/shared";
import type { RedboxBuild } from "../redbox-update/contract.js";
import type { RedboxPreviewSession } from "./contract.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function identifier(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new Error("Invalid Redbox update ID");
  return value;
}

/** Only the caller's own desktop window may operate on its pending checks or verified offers. */
export function registerRedboxUpdateIpc(
  ipc: Pick<IpcMain, "handle">,
  build: RedboxBuild,
  listWindows: () => readonly BrowserWindow[],
  createSession: (build: RedboxBuild) => RedboxPreviewSession,
): () => Promise<void> {
  if (build.productFlavor !== "redbox" || build.platform !== "win32" || build.arch !== "x64")
    return async () => {};
  const sessions = new Map<WebContents, { value: RedboxPreviewSession; dispose: () => void }>();
  const draining = new Set<Promise<void>>();
  const identity = Object.freeze({ ...build });
  let closed = false;

  function owner(event: IpcMainInvokeEvent) {
    const sender = event.sender;
    if (
      closed ||
      sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== sender.mainFrame ||
      !listWindows().some((win) => !win.isDestroyed() && win.webContents === sender)
    )
      throw new Error("Redbox updates require a main desktop frame");
    return sender;
  }

  function session(sender: WebContents) {
    const current = sessions.get(sender);
    if (current) return current.value;
    const value = createSession(identity);
    // 崩溃后 WebContents 可能复用。去掉旧归属，并让应用退出屏障也等待已销毁窗口的清理。
    const dispose = () => {
      sender.removeListener("destroyed", dispose);
      sender.removeListener("render-process-gone", dispose);
      sessions.delete(sender);
      const done = Promise.resolve(value.dispose()).catch(() => undefined);
      draining.add(done);
      void done.then(() => draining.delete(done));
    };
    sessions.set(sender, { value, dispose });
    sender.once("destroyed", dispose);
    sender.once("render-process-gone", dispose);
    return value;
  }

  function requestId(args: unknown[]): string {
    if (args.length !== 1) throw new Error("Invalid Redbox request");
    return identifier(args[0]);
  }

  ipc.handle(PlatformChannels.ReadRedboxUpdate, (event, ...args: unknown[]) => {
    if (args.length) throw new Error("Unexpected Redbox update input");
    return session(owner(event)).read();
  });
  ipc.handle(PlatformChannels.CheckRedboxUpdate, (event, ...args: unknown[]) => {
    const id = requestId(args);
    return session(owner(event)).check(id);
  });
  ipc.handle(PlatformChannels.CancelRedboxUpdate, (event, ...args: unknown[]) => {
    const id = requestId(args);
    return sessions.get(owner(event))?.value.cancel(id);
  });
  ipc.handle(PlatformChannels.DownloadRedboxUpdate, (event, ...args: unknown[]) => {
    const data = args[0];
    if (
      args.length !== 1 ||
      !data ||
      typeof data !== "object" ||
      Array.isArray(data) ||
      Object.keys(data).length !== 2 ||
      !("requestId" in data) ||
      !("offerId" in data)
    ) {
      throw new Error("Invalid Redbox download request");
    }
    const request = identifier(data.requestId);
    const offer = identifier(data.offerId);
    const current = session(owner(event));
    if (!current.download) throw new Error("Download unavailable");
    return current.download(request, offer);
  });

  return async () => {
    closed = true;
    for (const current of sessions.values()) current.dispose();
    await Promise.all(draining);
  };
}
