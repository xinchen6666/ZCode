import type { RedboxPreviewSession } from "./contract.js";

/** Reading settings must not automatically start another check. */
export async function lastPreviewTime(session: RedboxPreviewSession) {
  return (await session.read()).lastCheckedAt;
}
