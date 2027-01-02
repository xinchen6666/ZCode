# Redbox offline update verification

Only trusted Main/build composition supplies the local Redbox identity and pinned Ed25519 public keys. With no keys, the verifier cannot accept releases. Remote snapshots, tags, asset metadata, manifests, signature and package bytes are untrusted. They cannot select a verification algorithm, supply a trusted key or choose a URL. Verify the signed bytes before interpreting them, compare product versions numerically and bind an immutable package verifier only to a verified newer portable ZIP. Never fetch, install, persist, log raw errors, or call the official updater.

The returned verifier is process-local, not an IPC value. `verified` means only that the bytes matched the signed manifest. See [R2-A](../../../../../docs/specs/redbox-trusted-update.md).
