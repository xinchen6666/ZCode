import type { RedboxUpdateVerifier, ReleaseSnapshot } from "./contract.js";

export function previewTrustedVersion(verifier: RedboxUpdateVerifier, snapshot: ReleaseSnapshot) {
  const check = verifier.check(snapshot);
  return check.status === "available" ? check.productVersion : undefined;
}
