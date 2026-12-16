# State and configuration

Own settings validation, model normalization, SQLite records, identity
checks and version discovery. Keep scheduling in control.

- Resolve settings at their documented boundary. Never infer project context from the launch directory.
- Keep workspace identity canonical across aliases and nested paths.
- Commit related state and event changes atomically. Keep asynchronous I/O outside transactions.
- Preserve migrations and reject unsupported newer schemas before modifying data.
- Use process birth identity when distinguishing an existing worker from a reused PID.
- Pass private launch inputs over read-only descriptors. Cover failed launches and close every parent handle.
- Keep inbox acknowledgements separate from stream cursors. Commit a notice with its source message.
- Retire used request IDs during deletion. Journal only local cleanup handles and never replay a native write during recovery.
- Keep dirty checkout detection separate from the published package version.

## Verification

Run `node --test tests/core.test.ts tests/models.test.ts tests/version.test.ts`.
Check upgrade, restart, invalid settings and operation outside Git. Include
lifecycle tests when changing workspace identity.

See the [related guide](../../docs/guide/configuration.md) and [repository rules](../../AGENTS.md).
