# Execution supervision

Turn executor activity into bounded, validated evidence for the dispatcher.
The [contract](../../../docs/specs/15-execution-supervision.md) defines the
records, clocks and limits.

- Treat every activity record as untrusted. Validate the version, sequence,
  fields and enum values. Reject unknown data instead of guessing.
- Keep liveness, observable activity and effective progress distinct.
  Only a distinct completed operation or message advances progress.
- Mark a gap for a malformed line, skipped sequence, shrunk file or
  overflow. A gap never means completion or permission to retry.
- Keep reads bounded per tick. Persist only the summary and a short tail.
  Never copy activity into transcripts, work records or model input.
- Executors write their own attempt file. The dispatcher owns persistence.
  Workers never open the database.
- Keep deadline rules in the pure schedule with an explicit clock. Store
  absolute times and never recompute them from boot.
- Claim an inspection for the exact attempt, progress sequence and check
  revision in one transaction. Run it outside transactions. Apply a reply
  only while that claim is current. Never guess a lost reply.
- A check never stops, retries or reroutes a job. Ticks before a deadline
  must not write, launch or call a model.

## Verification

Run `node --test tests/activity.test.ts tests/executor-activity.test.ts tests/supervision-schedule.test.ts tests/execution-supervision.test.ts`
and the dispatcher cases in `tests/execution-reliability.test.ts`. Run
`node probes/long-execution.ts` to confirm a healthy job outlives the
former 15-minute limit in real time. For the native extension run
`node probes/executor-activity.ts` with the installed Pi binary. It uses a
loopback provider and checks fixed and routed launches.

See the [repository rules](../../../AGENTS.md).
