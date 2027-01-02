import { useState } from "react";
import { createRoot } from "react-dom/client";
import type {
  IPlatformService,
  RedboxDownloadError,
  RedboxDownloadState,
  RedboxUpdatePort,
  RedboxUpdatePreview,
} from "@zcode/shared";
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
  const github = params.has("github");
  const base = {
    mode: github ? "github" : "simulation",
    currentVersion,
    lastCheckedAt: null,
  } as const;
  const offerId = `offer-${owner}`;
  let pendingRead = false;
  let holdPoll = params.has("holdPoll");
  const available = {
    ...base,
    kind: "available",
    version: "1.10.0",
    appVersion: "4.2.0",
    size: 254 * 1024 ** 2,
    sourceCommit: "ab".repeat(20),
    ...(github || params.has("mixed")
      ? {
          offerId: params.has("noOffer") ? undefined : offerId,
          publishedAt: "2027-01-01T22:30:00Z",
          notes:
            '<img src="https://notes.invalid/pixel" />\n[Do not open](https://notes.invalid/)\n' +
            "x".repeat(160),
        }
      : {}),
    lastCheckedAt: Date.UTC(2027, 0, 2, 12, 34),
  } as const;
  let snapshot: RedboxUpdatePreview = params.has("previous")
    ? available
    : { ...base, kind: "idle" };
  const downloading = (requestId: string): RedboxUpdatePreview => ({
    ...available,
    download: {
      kind: "downloading",
      requestId,
      received: 127 * 1024 ** 2,
      bytesPerSecond: 2 * 1024 ** 2,
    },
  });
  if (params.has("resume")) snapshot = downloading(crypto.randomUUID());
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
      if (snapshot.kind === "available" && snapshot.download?.kind === "downloading") {
        const id = snapshot.download.requestId;
        record(`progress:${owner}:${id}`);
        if (pendingRead) record("forbidden");
        if (holdPoll) {
          holdPoll = false;
          pendingRead = true;
          const captured = snapshot;
          await new Promise<void>((done) =>
            document.addEventListener("release-poll", () => done(), { once: true }),
          );
          pendingRead = false;
          record(`late-poll:${owner}`);
          return captured;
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
      if (
        snapshot.kind !== "available" ||
        snapshot.download?.kind !== "downloading" ||
        snapshot.download.requestId !== id
      )
        return;
      if (params.has("holdCancel")) {
        await new Promise<void>((done) =>
          document.addEventListener(`cleanup:${id}`, () => done(), { once: true }),
        );
      }
      snapshot = { ...available, download: { kind: "cancelled" } };
      record(`clean:${owner}:${id}`);
    },
  };
  if ((github || params.has("mixed")) && !params.has("noDownload")) {
    port.download = async (id, offer) => {
      if (
        !github ||
        offer !== offerId ||
        snapshot.kind !== "available" ||
        !snapshot.offerId ||
        snapshot.download?.kind === "downloading" ||
        snapshot.download?.kind === "downloaded"
      ) {
        record("forbidden");
        throw new Error("private-download-call");
      }
      record(`download:${owner}:${id}`);
      snapshot = downloading(id);
      const kind = await new Promise<string>((done) =>
        document.addEventListener(
          `finish:${id}`,
          (event) => done((event as CustomEvent<string>).detail),
          { once: true },
        ),
      );
      record(`finish:${owner}:${id}`);
      if (kind === "throw") {
        snapshot = { ...available, download: { kind: "failed", code: "unavailable" } };
        throw new Error("private-download-error");
      }
      if (kind === "stale" || kind === "busy") {
        snapshot = available;
        return { ...base, kind: "error", code: kind, lastCheckedAt: available.lastCheckedAt };
      }
      const download: RedboxDownloadState =
        kind === "downloaded" || kind === "cancelled"
          ? { kind }
          : { kind: "failed", code: kind === "expired" ? "stale" : (kind as RedboxDownloadError) };
      const result = { ...available, download };
      if (!cancelled.has(id)) snapshot = result;
      return result;
    };
  }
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
