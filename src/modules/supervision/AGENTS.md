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

## Verification

Run `node --test tests/activity.test.ts tests/executor-activity.test.ts`
and the dispatcher cases in `tests/execution-reliability.test.ts`. For the
native extension run
`node probes/executor-activity.ts` with the installed Pi binary. It uses a
loopback provider and checks fixed and routed launches.

See the [repository rules](../../../AGENTS.md).
