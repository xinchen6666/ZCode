/** Pure draft projection. Never store it in provider configuration or use it to override chat. */
export interface DiscoveryTarget {
  readonly url: string;
  readonly host: string;
  readonly auth: "bearer" | "anthropic";
}
