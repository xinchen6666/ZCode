# Redbox update setting (simulation only)

A single predicate gates the Windows desktop Redbox row and search entry. Only `usePlatform().redboxUpdate` supplies snapshots and handles checks. Reading on mount never initiates a check or opens details. A user check owns a fresh UUID; invalidate it before cancel, platform replacement or unmount. Main owns completed checks and timestamps. The row never calls the official updater or persists release state. Only a simulated available result can open details; download stays disabled.

See [R2-B](../../../../../docs/specs/redbox-trusted-update.md).
