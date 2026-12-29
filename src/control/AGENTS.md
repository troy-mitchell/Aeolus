# Run and worker control

Dispatcher owns admission and run transitions. worker.ts manages native
processes. inputs.ts owns attempt delivery and ordered future turns.

- Resolve the work profile for each native launch. Keep scoped resources out of durable records and release per-attempt files after exit.
- Check console and architect readiness for new user work inside command deduplication. Preserve recovery, active inputs, answers, cancellation and existing receipts when configuration changes.
- Allow distinct conversations in the same workspace to run together.
  Share claim checks with snapshots. Keep native owners, uncertain writers,
  managed checkouts and overlapping jobs of one conversation exclusive.
- Apply the same worker, project and account limits to serial and batch assignments. Require reviewed batch dependencies before starting a member. Keep uncertain attempts charged and scoped cancellations bound to the original child.
- Record observed worker overlap at admission. Keep uncertainty, quota waits and review time out of running counts. Never use a diagnostic peak to admit jobs.
- Keep executor selection and quota waits outside the writer claim. Commit the selection, reservation and attempt together before launch.
- Check run ownership even on executor attempts without an architect generation. Never signal or consume someone else's attempt.
- Recheck settlement, ownership and visible local references before reclaiming scratch or accepted worktrees. Yield during process checks and revalidate after the check. Never store process paths or contents.
- `deletion.ts` finishes the journal of deleted conversations and must work without the console module. Put everything the user agrees to into the preview's stamp, and drop memory of cancelled runs in `release`. Wait for recorded workers. Only the worktree owner releases checkouts. Native sessions come next to last and the empty folder of a General conversation after them. Await `shutdown` before the database closes.
- `archive.ts` owns the archive mark, by hand and by age, and must work without the console module. Put everything that keeps a conversation in the list into `obstacle` and add it to the table in `tests/archive.test.ts`. Read everything again in the transaction, run Git only for conversations that are old enough, and change at most one per tick. Never shorten the waiting period after a gap or a clock change.
- Check the displayed attempt and status before applying a guarded stop to a run or any of its children.
- Keep approved interruption separate from cancellation. Drain the process group before releasing the writer claim. Fingerprint a reviewed checkout at the worker receipt and verify it again before continuation.
- Keep submitted, acknowledged and uncertain delivery distinct. Never synthesize acknowledgement on disconnect.
- Reconcile a ready result before admitting a console dispatch. Return a waiting project to the router without appending input or changing notification settings.
- Consume a pending answer once. Show its stable identity while queued and retain the text on rejection.
- Bind explicit send modes to the active project attempt. Keep native interrupts separate from process signals. Serialize socket writes and never replay a write on recovery.
- Only an explicit, guarded `stopAndSend` may request a worker stop after EOF. Require the worker's attempt-bound proof of an ordinary reply and recheck it before signalling. A late decision keeps the correction held. Never escalate an unsuccessful live interrupt. Require a confirmed exit before promoting the correction.
- `endAndSend` is the user's confirmed cancellation of one closed attempt. Record its intent with the held turn before writing `.cancel` and never set `r.cancel`, which rejects the queue. It needs no stop proof and must never weaken the one `stopAndSend` requires. Promote only the recorded head after a confirmed exit. Keep it held on a question or an uncertain exit.
- Promote one held turn atomically at parent settlement. Keep held text out of work packets and visibly reject the backlog on cancellation.
- Keep live input open across interim replies while the adapter confirms active native background work. A task return cannot consume a user command. Drain input separately from process settlement.
- A clean question asked during native background work stays open until a clean later question replaces it or a reply naming an input sent after it answers it. Publish it beside the latest plain reply and settle it in its shown entry. A question and a staged assignment of one attempt never delegate.
- Use native receipt order and the staged reply's command IDs to distinguish earlier corrections from competing assignments. Cover both orders in `tests/live-replies.test.ts`.
- Keep activity and continuity evidence separate. Coalesce activity writes during a turn and drain the final records before settlement.
- Keep interrupted command timing, live replies and previews scoped to the attempt. A preview or a posted reply cannot settle a run, record work, release the workspace or advance the queue.
- `evidence.ts` writes the worker's files. Use `publish` for receipts, `hint` for what is worthless later and `finish` for the result. None of them may end the worker while its client runs.
- Publish worker evidence before relying on daemon observation. Coordinate changes with recovery and sessions.
- Compute the native session key from the captured policy before applying the conversation's delegation switch. Gate guidance and tools only through the delegation module.
- Withdraw never-launched jobs in the configure transaction through the queued-run release path, and write switch markers only from committed state.

## Verification

Run `node --test tests/lifecycle.test.ts tests/daemon.test.ts tests/faults.test.ts tests/send-modes.test.ts tests/native-background.test.ts tests/deletion.test.ts tests/deletion-http.test.ts tests/deletion-native.test.ts tests/archive.test.ts tests/general.test.ts tests/general-daemon.test.ts`.
Cover launch failure, conflicting writers, late completion, broken input
channels and restart between sending and acknowledgement.
For delegated admission also run `node --test tests/executor-*.test.ts`.

See the [related guide](../../docs/specs/01-runtime-and-control.md) and [repository rules](../../AGENTS.md).
