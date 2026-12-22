# Quota handoff

Transfer eligible architect work after confirmed exhaustion. Preserve
subject and run identity while changing the native session.

- Require enabled handoff and fresh evidence for the replacement. Exclude disabled adapters and executors.
- Never transfer on error text, temporary throttling, timeout or ambiguous delivery.
- Recheck cancellation and workspace ownership after asynchronous quota reads.
- Retain each native binding and its own delivery cursor. Check the current configured model for each candidate, including parked sessions. Attribute an earlier failure to its original launch selection. Preserve questions, answers and review evidence once.
- Rank at launch boundaries only. Require newer confirmed evidence after each exhaustion. Preserve equal-priority incumbents.
- Persist a wait for confirmed blocks or unresolved preflight availability, including consecutive handoffs. Keep independent post-failure checks bound to the attempt and model pool. Never replay uncertain work. Treat reset times as a reason to check again.
- On wake, recheck the workspace and the active run. A late quota lookup must never launch cancelled work.
- Discard pending workspace checks on ownership loss or cancellation. Consume results only at admission and never replace a missing baseline on restart.

## Verification

Run `node --test tests/handoff.test.ts tests/quota.test.ts tests/priority.test.ts tests/quota-wait.test.ts`.
Test preflight and mid-run exhaustion, an unavailable target, cancellation
during lookup, resume on the new adapter, restart while waiting and loop prevention.

See the [related guide](../../../docs/specs/06-execution-policy.md) and [repository rules](../../../AGENTS.md).
