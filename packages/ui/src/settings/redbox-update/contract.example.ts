import type { IPlatformService } from "@zcode/shared";
import { hasRedboxUpdateSetting } from "./index.js";

export function includeInGeneralSearch(platform: IPlatformService, isWindowsDesktop: boolean) {
  return hasRedboxUpdateSetting(isWindowsDesktop, platform);
}
