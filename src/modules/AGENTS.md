# Runtime modules

Use the [shared contracts](../contracts/AGENTS.md) and register services
through [bootstrap](../bootstrap/AGENTS.md). Keep optional dependencies explicit.

- Keep [profile discovery](profiles/AGENTS.md) scoped to the console or project clients.
- Follow [mainstage](mainstage/AGENTS.md) for routing and [models](models/AGENTS.md) for inference.
- Keep derived subject memory and local ranking in [topics](topics/AGENTS.md).
- Aggregate safe local prerequisites through [environment](environment/AGENTS.md).
- Use [architects](architects/AGENTS.md) for project clients and [sessions](sessions/AGENTS.md) for durable continuity.
- Keep assignment in [delegation](delegation/AGENTS.md) and launch details in [executors](executors/AGENTS.md).
- Keep managed Git identity, integration checks and removal proofs in [worktrees](worktrees/AGENTS.md). Control owns the launch and cleanup journal.
- Keep architect and executor activity and inactivity checks in [supervision](supervision/AGENTS.md).
- Keep [executor account readers](executor-accounts/AGENTS.md) and
  [admission](executor-routing/AGENTS.md) independent of architect usage.
- Keep [quota](quota/AGENTS.md) observations separate from [handoff](handoff/AGENTS.md) decisions and [recovery](recovery/AGENTS.md) evidence.
- Use lazy registration where supported. A disabled adapter must not launch or probe.
- Own the format of private records. Coordinate shared changes with
  [core](../core/AGENTS.md) and name the owner of each atomic transition.
  Preserve durable state while disabled. Rebuild only derived data.
- Give background work a shutdown path. Reject late results after disposal.

## Verification

Run `node --test tests/modules.test.ts tests/features.test.ts`.
Check startup and shutdown with the service enabled, disabled and failing.
Re-enable a stateful module with records from the previous format.
Verify consumers still expose existing records when a capability disappears.

See the [related guide](../../docs/specs/04-module-system.md) and [repository rules](../../AGENTS.md).
