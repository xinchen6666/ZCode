/** Ephemeral RPC value. Never include this object in logs, caches, or error details. */
export interface DiscoveryRequest {
  readonly requestId: string;
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiFormat: string;
  readonly apiKey: string;
  /** API root when this key was entered. Required for an unsaved target; never a fetch URL. */
  readonly keyScope?: string;
}

export interface DiscoveredModel {
  readonly id: string;
  readonly name?: string;
  readonly compatibility: "supported" | "unsupported" | "unknown";
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly imageInput?: boolean;
  readonly textInput?: boolean;
  readonly textOutput?: boolean;
  readonly effort?: readonly string[];
  readonly defaultEffort?: string;
  readonly systemPromptUpdate?: "in-history" | "leading-only";
  readonly toolUpdate?: "addition-only" | "leading-only";
}

export type DiscoveryError =
  | "unsupported"
  | "key"
  | "auth"
  | "missing"
  | "rate"
  | "server"
  | "network"
  | "timeout"
  | "cancelled"
  | "invalid"
  | "busy"
  | "unavailable";

export type DiscoveryResult =
  | { readonly ok: true; readonly entries: readonly DiscoveredModel[] }
  | { readonly ok: false; readonly code: DiscoveryError };

export interface ModelDiscoveryContract {
  /** Explicit read only; no Settings revision, events, or model connectivity probe. */
  discoverModels(input: DiscoveryRequest): Promise<DiscoveryResult>;
  /** Idempotently release one caller's interest, including during Host startup. */
  cancelModelDiscovery(requestId: string): Promise<void>;
}
