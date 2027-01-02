import type { RedboxUpdatePreview } from "@zcode/shared";

export interface RedboxUpdateSettingProps {
  /** Derived from the local desktop, not from the selected workspace's remote Host. */
  readonly isWindowsDesktop: boolean;
}

export type SimulatedRelease = Extract<RedboxUpdatePreview, { kind: "available" }>;
export type PreviewError = Extract<RedboxUpdatePreview, { kind: "error" }>["code"];
