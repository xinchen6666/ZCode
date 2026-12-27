export const deepseekDiscoveryModule = {
  id: "deepseek-discovery",
  requires: ["provider"],
  provides: ["deepseek-discovery"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
