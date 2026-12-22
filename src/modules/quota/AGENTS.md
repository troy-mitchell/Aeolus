# Architect availability

Own per-adapter quota evidence and refresh coordination. Handoff owns
the decision to transfer a run.

- Query enabled adapters only. Prefer native observations while the adapter is active.
- Separate window timestamps from availability. A partial update cannot reset a block, extend a decision or count as a failed query. Share manual refreshes, due polls and handoff reads on busy adapters only when they declare an independent channel. Keep failed reads separate from the display clock.
- Reuse pending lookups and fresh automatic results. Keep manual refresh semantics explicit.
- Keep omitted balances in the display projection only. Never borrow a usable period's boundary for an undated refusal.
- Preserve per-window observation times. Compare reset seconds and checked milliseconds in consistent units.
- Discard stale evidence and prevent late lookups from replacing newer observations.
- Persist exhaustion across restarts. A reset time schedules a check. Only newer availability permits re-entry. Keep unknown and exhausted distinct. Abort probes on disposal.

## Verification

Run `node --test tests/architect-availability.test.ts tests/quota.test.ts tests/handoff.test.ts tests/features.test.ts`.
Check premature zeros before and at reset, group isolation, partial windows, expiry, a new worker during lookup, duplicate
refreshes and disabled adapters. Check displayed age in terminal tests.

See the [related guide](../../../docs/specs/06-execution-policy.md) and [repository rules](../../../AGENTS.md).
