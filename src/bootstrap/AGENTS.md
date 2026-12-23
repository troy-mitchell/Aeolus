# Service composition

Assemble the daemon graph in daemon.ts. Keep generic Cordis lifecycle
handling in services.ts and domain decisions in the owning service.

- Declare dependencies before opening resources. Reject malformed graphs early.
- Start consumers only after their dependencies are ready.
- Treat incompatible storage as a required startup failure. Keep recovery,
  scheduling and listeners behind successful storage initialization.
- Isolate optional failures. Roll back required startup failures in dependency-safe order.
- Dispose consumers before dependencies and close listeners on partial startup.
- Reflect disabled capabilities in the transport and terminal.
- Never build or download anything here. The [command line](../cli/AGENTS.md)
  prepares the browser client. Start with whatever `web/` contains.

## Verification

Run `node probes/cordis.ts` and `node --test tests/modules.test.ts tests/cli.test.ts`.
Check disabled modules, delayed readiness, failure after resource acquisition
and shutdown during an active request.

See the [related guide](../../docs/specs/04-module-system.md) and [repository rules](../../AGENTS.md).
