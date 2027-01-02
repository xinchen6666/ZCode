import type { ElectronReleaseChannel, Locale } from "./protocol.js";

export type RedboxDownloadError =
  | "offline"
  | "timeout"
  | "rate"
  | "verification"
  | "storage"
  | "busy"
  | "unavailable"
  | "stale";

export type RedboxDownloadState =
  | {
      readonly kind: "downloading";
      readonly requestId: string;
      readonly received: number;
      readonly bytesPerSecond: number;
    }
  | { readonly kind: "failed"; readonly code: RedboxDownloadError }
  | { readonly kind: "cancelled" | "downloaded" };

/** Renderer sees metadata and opaque identifiers, never a URL, local path or installation capability. */
export type RedboxUpdatePreview = {
  readonly mode: "simulation" | "github";
  readonly currentVersion: string;
  readonly lastCheckedAt: number | null;
} & (
  | { readonly kind: "idle" | "current" | "no-release" | "not-stable" | "older" | "cancelled" }
  | {
      readonly kind: "available";
      readonly version: string;
      readonly appVersion: string;
      readonly size: number;
      readonly sourceCommit: string;
      readonly offerId?: string;
      readonly notes?: string;
      readonly publishedAt?: string;
      readonly download?: RedboxDownloadState;
    }
  | {
      readonly kind: "error";
      readonly code:
        | "offline"
        | "timeout"
        | "rate"
        | "verification"
        | "unavailable"
        | "busy"
        | "untrusted"
        | "stale";
    }
);

export interface RedboxUpdatePort {
  read(): Promise<RedboxUpdatePreview>;
  check(requestId: string): Promise<RedboxUpdatePreview>;
  cancel(requestId: string): Promise<void>;
  download?(requestId: string, offerId: string): Promise<RedboxUpdatePreview>;
}

export interface PostUpdateReleaseNotesPayload {
  version: string;
  title: string;
  markdown: string;
  releaseDate?: string;
  releaseNotesByLocale?: Partial<Record<Locale, { title: string; markdown: string }>>;
}

/**
 * 用户从菜单手动点击"检查更新"后，main 进程回传给 renderer 的结果。
 * Renderer 根据 kind 展示对应的 toast；不要与启动时的自动 check 混用。
 */
export type UpdateCheckResultPayload =
  | { kind: "up-to-date"; currentVersion: string }
  | {
      kind: "available";
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | { kind: "downloading"; version: string }
  | { kind: "already-downloading"; version: string; progress: string }
  | { kind: "ready"; version: string }
  | { kind: "dev-skipped" }
  | { kind: "error"; message: string };

/**
 * 桌面自动更新器的持续状态，用于同步原生菜单和 Windows 自绘标题栏菜单。
 */
export type UpdateStatePayload =
  | { kind: "idle"; enabled: boolean }
  | { kind: "checking"; enabled: boolean }
  | {
      kind: "update-available";
      enabled: boolean;
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | {
      kind: "download-progress";
      enabled: boolean;
      progress: string;
      transferredBytes?: number;
      totalBytes?: number;
      version?: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
    }
  | {
      kind: "update-downloaded";
      enabled: boolean;
      version: string;
      channel?: ElectronReleaseChannel;
      releaseNotes?: PostUpdateReleaseNotesPayload;
      installVerification?: { kind: "verifying" | "invalid" | "unavailable" };
    };
