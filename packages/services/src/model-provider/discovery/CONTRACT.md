# DeepSeek model discovery — Host

Only the current personal DeepSeek template instance is eligible. The caller supplies the current draft, not a URL to fetch. The Host owns admission, cancellation and request coalescing. It uses the Host network transport directly, with no account auth middleware. Never log the input, upstream payload or exceptions. Nothing is persisted. Closing a subscriber must not cancel another subscriber's query. Disposal is local and is never published on RPC.

The only write path remains the caller's explicitly confirmed `addPersonalModel` mutation. See [R4](../../../../../docs/specs/deepseek-model-discovery.md).
