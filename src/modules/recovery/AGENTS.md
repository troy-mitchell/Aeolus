# Worker recovery

Reconcile worker and child evidence across daemon restarts. Coordinate
ownership with [control](../../control/AGENTS.md) before releasing work.

- Check process identity and process group liveness separately.
- Preserve the current attempt while waiting for completion evidence.
- Treat absent or ambiguous delivery as uncertain. Never infer success from process disappearance.
- Keep evidence needed for diagnosis. Avoid duplicate writers and blind retries.
- Count interruptions for diagnostics only. Link recovery to its failed predecessor and keep takeover local to that job. Workspace changes are advisory.
- Check child collection and parent state together, including when delegation is disabled.
- Keep one active batch review and queue each sibling return once. Preserve questions, ownership, graph edges and partial results through restarts.
- Drain started jobs before manual takeovers. Preserve dependency order and retire blocked withdrawals without settling the same worker twice.
- Require confirmed input and a drained group before reconciling unreviewed native work. Keep this continuation separate from an executor retry, and ask for guidance if it repeats.
- Retry a failed review at most once with native proof that no work began. Recheck the active binding and reviewed checkout after the delay. Never replay the executor, a user request or a staged decision.
- Queue one review of a confirmed interruption. Keep uncertainty,
  cancellation, a user-approved stop and pre-launch failure distinct.
  Require matching session evidence before a remaining-work continuation.
- Bound workspace inspection after a quota wait. Use Git status at checkout boundaries under a plain directory. Keep extended scans off the daemon thread and include every entry of an archived directory with a missing Git pointer target. If either observation remains incomplete or the workspace changed, ask the user before resuming.

## Verification

Run `node --test tests/lifecycle.test.ts tests/faults.test.ts tests/daemon.test.ts tests/features.test.ts tests/quota-wait.test.ts tests/delegation-recovery.test.ts`.
Include stale identities, missing results, a surviving process group and
restart during active work. Check claims as well as final state.

See the [related guide](../../../docs/guide/maintenance.md) and [repository rules](../../../AGENTS.md).
