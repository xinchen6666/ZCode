import type { RedboxUpdatePort } from "@zcode/shared";
import type { ReleaseSnapshot } from "../redbox-update/contract.js";

/** Main owns lifetime. Only the three methods of RedboxUpdatePort cross the bridge. */
export type RedboxPreviewSession = RedboxUpdatePort & { dispose(): void };

/** Internal simulation seam. Never receives a Renderer URL, key, package, or trusted verdict. */
export type PreviewSource = (
  signal: AbortSignal,
) => Promise<ReleaseSnapshot | { readonly failure: "offline" | "rate" }>;
