# Personal provider model-list target

Pure URL and credential-scope rules shared by the card and Host through `@zcode/provider`. Never takes a secret, performs IO, probes alternate routes, or rewrites stored settings. A scope binds origin **and path**; discovery accepts only an unambiguous public HTTPS endpoint. The caller must check the actual provider, network destination and key separately. See [R4](../../../../docs/specs/deepseek-model-discovery.md).
