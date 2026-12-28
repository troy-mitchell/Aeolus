# Executor adapters

Resolve configured aliases and build launches for delegated tasks.
The parent owns review and the dispatcher owns workspace admission.

- Validate registered adapters and their options before launch.
- Keep the aggregate workspace count out of the binding and task text.
  A launch observation cannot guarantee exclusive file access.
- Keep command arguments structured. Treat task text as data.
- Pass only the delegated task and required context. Never interpret executor output as architect controls.
- Declare `activity` only when the adapter writes the attempt's [activity file](../supervision/AGENTS.md) itself. Never derive activity from stdout. Keep `observed` for routing evidence.
- Resume only the same parent's last matching child. An interrupted child
  also needs a verified stop, reviewed workspace and native session proof.
  Preserve the guarded binding until admission. Never silently start over.
- Implement `forget` for each adapter that keeps session files. Delete by exact ID below the private alias directory and refuse links. The alias may have left the settings.
- Keep [Pi](pi/AGENTS.md) settings independent of console models and the home
  of a [Codex](codex/AGENTS.md) alias independent of the architect.
- Instructions that apply to every executor live in `guidance.ts`. The reader
  of the service evidence lives in `observation.ts`.
- Offer `readUsage` only for a login that has a subscription. Tell "no
  subscription" from "could not read".
- Resolve work resources only for adapters that request them. Keep the internal delegation server out of child configuration.

## Verification

Run `node --test tests/executors.test.ts tests/native.test.ts tests/delegation.test.ts`.
Check unknown aliases, failed exits, cancellation and revision attempts
across parent or profile boundaries.

See the [related guide](../../../docs/guide/delegation.md) and [repository rules](../../../AGENTS.md).
