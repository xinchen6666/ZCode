import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import { PlatformChannels } from "@zcode/shared";
import type { RedboxBuild } from "../redbox-update/contract.js";
import type { RedboxPreviewSession } from "./contract.js";
import { createRedboxPreviewSession } from "./index.js";

/** Only the caller's own desktop window can read or cancel its simulated check. */
export function registerRedboxPreviewIpc(
  ipc: Pick<IpcMain, "handle">,
  build: RedboxBuild,
  listWindows: () => readonly BrowserWindow[],
): void {
  if (build.productFlavor !== "redbox" || build.platform !== "win32" || build.arch !== "x64")
    return;
  const sessions = new WeakMap<WebContents, RedboxPreviewSession>();
  const identity = Object.freeze({ ...build });

  function owner(event: IpcMainInvokeEvent) {
    const sender = event.sender;
    if (
      sender.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== sender.mainFrame ||
      !listWindows().some((win) => !win.isDestroyed() && win.webContents === sender)
    )
      throw new Error("Redbox preview requires a main desktop frame");
    return sender;
  }

  function session(sender: WebContents) {
    const current = sessions.get(sender);
    if (current) return current;
    const next = createRedboxPreviewSession(identity);
    sessions.set(sender, next);
    // 崩溃后 WebContents 可能复用；旧进程的检查不能留给重建的页面。
    const dispose = () => {
      sender.removeListener("destroyed", dispose);
      sender.removeListener("render-process-gone", dispose);
      sessions.delete(sender);
      next.dispose();
    };
    sender.once("destroyed", dispose);
    sender.once("render-process-gone", dispose);
    return next;
  }

  function requestId(args: unknown[]): string {
    const id = args[0];
    if (
      args.length !== 1 ||
      typeof id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
    )
      throw new Error("Invalid Redbox preview request");
    return id;
  }

  ipc.handle(PlatformChannels.ReadRedboxUpdate, (event, ...args: unknown[]) => {
    if (args.length) throw new Error("Unexpected Redbox preview input");
    return session(owner(event)).read();
  });
  ipc.handle(PlatformChannels.CheckRedboxUpdate, (event, ...args: unknown[]) => {
    const id = requestId(args);
    return session(owner(event)).check(id);
  });
  ipc.handle(PlatformChannels.CancelRedboxUpdate, (event, ...args: unknown[]) => {
    const id = requestId(args);
    return sessions.get(owner(event))?.cancel(id);
  });
}
