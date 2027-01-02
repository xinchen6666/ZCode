import type { RedboxUpdatePort } from "@zcode/shared";
import type { ReleaseSnapshot, UpdateCheck } from "../redbox-update/contract.js";

export type VerifiedOffer = Extract<UpdateCheck, { status: "available" }>;
export type SourceFailure = {
  readonly failure: "offline" | "rate" | "verification" | "unavailable" | "timeout";
};
export interface GitHubReleaseSource {
  read(
    signal: AbortSignal,
  ): Promise<
    (ReleaseSnapshot & { readonly notes?: string; readonly publishedAt?: string }) | SourceFailure
  >;
  open(assetId: number, signal: AbortSignal): Promise<Response | SourceFailure>;
}
export interface StageInput {
  readonly userData: string;
  readonly offer: VerifiedOffer;
  readonly response: Response;
  readonly signal: AbortSignal;
  readonly onProgress: (received: number) => void;
}
export type StageResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "storage" | "offline" | "verification" | "cancelled" };

/** Main owns lifetime. Disposal never crosses the renderer bridge. */
export type RedboxPreviewSession = RedboxUpdatePort & { dispose(): void | Promise<void> };
export interface DownloadSlot {
  acquire(): (() => void) | undefined;
}

/** Internal simulation seam. Never receives a Renderer URL, key, package, or trusted verdict. */
export type PreviewSource = (
  signal: AbortSignal,
) => Promise<ReleaseSnapshot | { readonly failure: "offline" | "rate" }>;
