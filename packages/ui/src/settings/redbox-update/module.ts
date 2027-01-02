export const redboxUpdateUiModule = {
  id: "redbox-update-ui",
  requires: ["ui", "shared"],
  provides: ["redbox-update-ui"],
  publicEntrypoints: ["index.tsx", "contract.ts"],
} as const;
