import type { DiscoveryProps } from "./contract.js";

export function canSelect(props: DiscoveryProps, id: string) {
  return !props.existingIds.includes(id);
}
