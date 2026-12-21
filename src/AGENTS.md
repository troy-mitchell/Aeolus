# TypeScript runtime

Follow bin/aeolus through [CLI](cli/AGENTS.md) and daemon.ts to
[bootstrap](bootstrap/AGENTS.md). The daemon owns process lifetime.

- Keep the private home check and restrictive umask ahead of service startup.
- Use [core](core/AGENTS.md) for storage and configuration, [contracts](contracts/AGENTS.md) for shared types.
- Use [server](server/AGENTS.md) for transport and [control](control/AGENTS.md) for run transitions.
- Keep client integrations in [modules](modules/AGENTS.md). Avoid process startup on library import.
- Keep explicit .ts imports and Node-compatible type syntax. Run type checking separately.
- Resolve non-import entry points through `core/runtime.ts`. Launch Node
  children with `nodeCommand` so installed builds use the same runtime.
- On shutdown dispose daemon resources while preserving detached workers.

## Verification

Run `pnpm typecheck` and the owning tests. For entry point changes include
`node --test tests/cli.test.ts tests/daemon.test.ts`. Check readiness,
shutdown and reconnect with a worker still active.

See the [related guide](../docs/ARCHITECTURE.md) and [repository rules](../AGENTS.md).
