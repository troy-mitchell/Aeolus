# Execution supervision

Turn architect and executor activity into bounded, validated evidence for the dispatcher.
The [contract](../../../docs/specs/15-execution-supervision.md) defines the
records, clocks and limits.

- Treat every activity record as untrusted. Validate the version, sequence,
  fields and enum values. Reject unknown data instead of guessing.
- Keep liveness, observable activity and effective progress distinct.
  Only a distinct completed operation or message advances progress.
- Mark a gap for a malformed line, skipped sequence, shrunk file or
  overflow. A gap never means completion or permission to retry.
- Keep display notes separate from tool evidence. Preserve the parent request and inspection clocks when a label changes.
- Accept native subagent rows only on architect attempts. Keep them out of executor scheduling, progress decisions and continuity records.
- Accept background command counts only for architects. Preserve the foreground request and clear the display on gaps or settlement.
- Keep reads bounded per tick. Persist only the summary and a short tail.
  Keep raw activity out of transcripts, work records and model input.
  Only the bounded inspection packet can include safe activity summaries.
- The architect worker or an executor extension owns its attempt file.
  Both use the bounded writer. Only recognized operations survive command
  summarization. The dispatcher owns persistence. Workers never open the database.
- Keep deadline rules in the pure schedule with an explicit clock. Store
  absolute times and never recompute them from boot.
- For an architect, reconcile activity before warning once per open tool or quiet interval without a tool. Silence alone never proves failure.
  Keep its claim across reads and restarts. Withdraw on new evidence and
  settlement. Never invoke an inspector for the architect.
- Claim an inspection for the exact attempt, progress sequence and check
  revision in one transaction. Run it outside transactions. Apply a reply
  only while that claim is current. Never guess a lost reply.
- Resolve the current architect binding and configured model before inspection or advice. Keep tools,
  project files, live sessions and console roles out of the call. Reject
  unvalidated replies and back off if the restricted client is unavailable.
- Recheck receipt ownership, progress and the binding before accepting a
  user decision. An approved stop records an interruption. Keep cancellation
  independent and never deliver a diagnostic answer to the executor.
- A check never stops, retries or reroutes a job. Ticks before a deadline
  must not write, launch or call a model.

## Verification

Run `node --test tests/subagents.test.ts tests/activity.test.ts tests/architect-activity.test.ts tests/architect-stall.test.ts tests/executor-activity.test.ts tests/supervision-schedule.test.ts tests/execution-supervision.test.ts tests/inspection.test.ts`
and the dispatcher cases in `tests/execution-reliability.test.ts`. Run
`node probes/long-execution.ts` to confirm a healthy job outlives the
former 15-minute limit in real time. For the native extension run
`node probes/executor-activity.ts` with the installed Pi binary. It uses a
loopback provider and checks fixed and routed launches.

See the [repository rules](../../../AGENTS.md).

For declared architect waits, validate the bounded attempt-local evidence
in wait.ts. Keep overdue decisions bound to their notice and worker.
Never infer waiting from a command, a prompt or silence. Exercise expiry,
restart and stale replies in tests/architect-stall.test.ts.
