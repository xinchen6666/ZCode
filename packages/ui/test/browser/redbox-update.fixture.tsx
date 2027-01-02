import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { IPlatformService, RedboxUpdatePort, RedboxUpdatePreview } from "@zcode/shared";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { SettingsGroupCard } from "@/settings/SettingsPageParts.js";
import { hasRedboxUpdateSetting, RedboxUpdateSetting } from "@/settings/redbox-update/index.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
const locale =
  params.get("locale") === "zh-CN" ? "zh-CN" : params.get("locale") === "ja-JP" ? "ja-JP" : "en-US";
const windows = !params.has("other");
const html = document.documentElement;
html.className = `${windows ? "platform-windows-desktop" : ""} ${locale === "zh-CN" ? "light theme-zai-light" : "dark theme-zai-dark"}`;
const events: string[] = [];
function record(event: string) {
  events.push(event);
  html.dataset.events = JSON.stringify(events);
}

// Main 的状态按窗口隔离。请求通过显式事件完成，以便交错响应，并模拟取消已确认而结果仍迟到。
function createPlatform(owner: string, currentVersion: string): IPlatformService {
  const base = { mode: "simulation", currentVersion, lastCheckedAt: null } as const;
  const available = {
    ...base,
    kind: "available",
    version: "1.10.0",
    appVersion: "4.2.0",
    size: 254 * 1024 ** 2,
    sourceCommit: "ab".repeat(20),
    lastCheckedAt: Date.UTC(2027, 0, 2, 12, 34),
  } as const;
  let snapshot: RedboxUpdatePreview = params.has("previous")
    ? available
    : { ...base, kind: "idle" };
  const cancelled = new Set<string>();
  let firstRead = true;
  const port: RedboxUpdatePort = {
    async read() {
      record(`read:${owner}`);
      if (firstRead && owner === "A") {
        firstRead = false;
        if (params.has("readError")) throw new Error("private-fixture-detail");
        if (params.has("holdRead")) {
          await new Promise<void>((done) =>
            document.addEventListener("finish-read", () => done(), { once: true }),
          );
          record(`late-read:${owner}`);
          return available;
        }
      }
      return snapshot;
    },
    async check(id) {
      record(`check:${owner}:${id}`);
      const kind = await new Promise<string>((done) =>
        document.addEventListener(
          `finish:${id}`,
          (event) => done((event as CustomEvent<string>).detail),
          { once: true },
        ),
      );
      record(`finish:${owner}:${id}`);
      if (kind === "throw") throw new Error("private-fixture-detail");
      const data = { ...base, lastCheckedAt: Date.UTC(2027, 0, 2, 12, 35) };
      const result: RedboxUpdatePreview =
        kind === "available"
          ? available
          : kind === "current" || kind === "older" || kind === "not-stable" || kind === "no-release"
            ? { ...data, kind }
            : {
                ...data,
                kind: "error",
                code: kind as Extract<RedboxUpdatePreview, { kind: "error" }>["code"],
              };
      if (kind === "cancelled")
        return { ...base, lastCheckedAt: snapshot.lastCheckedAt, kind: "cancelled" };
      if (kind === "busy")
        return { ...base, lastCheckedAt: snapshot.lastCheckedAt, kind: "error", code: "busy" };
      if (!cancelled.has(id)) snapshot = result;
      return result;
    },
    async cancel(id) {
      record(`cancel:${owner}:${id}`);
      cancelled.add(id);
    },
  };
  const forbidden = () => {
    record("forbidden");
    throw new Error("Unexpected official update action");
  };
  return {
    redboxUpdate: params.has("legacy") ? undefined : port,
    downloadUpdate: forbidden,
    getUpdateState: forbidden,
    executeDesktopCommand: forbidden,
    quitAndInstallUpdate: forbidden,
    openUpdateStatusWindow: forbidden,
    openExternal: forbidden,
  } as unknown as IPlatformService;
}

const first = createPlatform("A", "1.0.1");
const second = createPlatform("B", "1.0.9");
function Fixture() {
  const [mounted, setMounted] = useState(true);
  const [platform, setPlatform] = useState(first);
  return (
    <PlatformProvider platform={platform}>
      <ZCodeIntlProvider initialLocale={locale}>
        <main
          className="bg-background p-3 text-foreground"
          data-testid="fixture"
          data-visible={hasRedboxUpdateSetting(windows, platform)}
        >
          <SettingsGroupCard>
            {mounted && <RedboxUpdateSetting isWindowsDesktop={windows} />}
          </SettingsGroupCard>
          <button type="button" data-testid="toggle" onClick={() => setMounted(!mounted)}>
            Toggle
          </button>
          <button
            type="button"
            data-testid="switch"
            onClick={() => setPlatform(platform === first ? second : first)}
          >
            Switch
          </button>
        </main>
      </ZCodeIntlProvider>
    </PlatformProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
