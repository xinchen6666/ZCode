# Redbox update setting

A single predicate gates the Windows desktop Redbox row and search entry. Main owns the source mode, check timestamp, current offer, transfer and file verification. The row only consumes `usePlatform().redboxUpdate`; mounting and reopening details never initiate a check or a download. Do not guess a source before receiving a snapshot. Simulation always disables downloads.

Only an explicit confirmation may invoke `download` for the current GitHub offer ID. Read progress serially while the transfer is active; a late progress read must not reopen a completed operation. Closing details leaves progress and cancellation available in the row. Wait for cancellation acknowledgement before retry. Invalidate operation ownership before platform switch or unmount. Expired offers require a new check. Show unverified notes only as plain text, stable error labels only, no local paths, installation, direct network, or official updater calls.

See [R2-B/C](../../../../../docs/specs/redbox-trusted-update.md).
