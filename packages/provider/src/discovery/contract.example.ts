import { resolveDiscoveryTarget } from "./index.js";

export function previewResponsesCatalog(baseUrl: string) {
  return resolveDiscoveryTarget(baseUrl, "openai-responses")?.host;
}
