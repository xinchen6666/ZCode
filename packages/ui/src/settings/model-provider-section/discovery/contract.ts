import type { useServices } from "@/hooks/useServices.js";
import type { ModelConfigObject } from "@zcode/provider";

type Settings = ReturnType<typeof useServices>["providerSettingsService"];
type Discover = NonNullable<Settings["discoverModels"]>;
export type DiscoveryDraft = Omit<Parameters<Discover>[0], "requestId">;
export type DiscoveryResult = Awaited<ReturnType<Discover>>;
export type Candidate = Extract<DiscoveryResult, { ok: true }>["entries"][number];
export type DiscoveryIssue = Extract<DiscoveryResult, { ok: false }>["code"] | "save";

export interface DiscoveryProps {
  readonly providerName: string;
  readonly templateId?: string | null;
  readonly draft: DiscoveryDraft;
  readonly blocked?: "origin" | "headers";
  readonly existingIds: readonly string[];
  readonly onAdd: (modelId: string, config: ModelConfigObject) => Promise<unknown>;
}
