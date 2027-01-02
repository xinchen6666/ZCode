/** Local build facts, never taken from a Release, Renderer or environment override. */
export interface RedboxBuild {
  readonly productFlavor: string;
  readonly appId: string;
  readonly productVersion: string;
  readonly appVersion: string;
  readonly buildCommitId: string;
  readonly platform: string;
  readonly arch: string;
}

/** Repository, GitHub Release and dereferenced tag are validated as external JSON. */
export interface ReleaseSnapshot {
  readonly repository: unknown;
  readonly release: unknown;
  readonly tag?: unknown;
  readonly manifest?: Uint8Array;
  readonly signature?: Uint8Array;
}

export type PackageCheck =
  | { readonly status: "verified" }
  | { readonly status: "rejected"; readonly reason: "size" | "digest" | "read" };

export type UpdateRejection =
  | "local-build"
  | "source"
  | "release"
  | "trust"
  | "signature"
  | "manifest"
  | "binding"
  | "assets"
  | "version-conflict"
  | "baseline";

export type UpdateCheck =
  | { readonly status: "rejected"; readonly reason: UpdateRejection }
  | { readonly status: "no-release" | "not-stable" | "current" | "older" }
  | {
      readonly status: "available";
      readonly productVersion: string;
      readonly appVersion: string;
      readonly sourceCommit: string;
      readonly releaseId: number;
      readonly assetId: number;
      readonly name: string;
      readonly size: number;
      readonly sha256: string;
      /** Local integrity check only, not a download or installation capability. */
      readonly verifyPayload: (
        chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
      ) => Promise<PackageCheck>;
    };

export interface RedboxUpdateVerifier {
  check(snapshot: ReleaseSnapshot): UpdateCheck;
}
