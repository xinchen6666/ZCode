export const deepseekDiscoveryUiModule = {
  id: "deepseek-discovery-ui",
  requires: ["ui", "provider", "shared"],
  provides: ["deepseek-discovery-ui"],
  publicEntrypoints: [
    "index.tsx",
    "contract.ts",
    "../../../hooks/useModelDiscovery.ts",
    "../../../i18n/localeMessages.ts",
  ],
} as const;
