export const redboxCheckModule = {
  id: "redbox-check",
  requires: ["redbox-update", "shared"],
  provides: ["redbox-check"],
  publicEntrypoints: ["index.ts", "contract.ts", "ipc.ts"],
} as const;
