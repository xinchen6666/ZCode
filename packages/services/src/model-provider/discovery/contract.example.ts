import type { DiscoveryRequest, ModelDiscoveryContract } from "./contract.js";

export async function listCandidateIds(service: ModelDiscoveryContract, draft: DiscoveryRequest) {
  const result = await service.discoverModels(draft);
  return result.ok ? result.entries.map((item) => item.id) : [];
}
