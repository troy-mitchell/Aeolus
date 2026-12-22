# Task continuity across architects

[Automatic handoff](../guide/configuration.md#automatic-quota-handoff)
is opt-in. Native session continuity applies whether transfers are enabled
or disabled. See the [execution policy](06-execution-policy.md#session-rotation)
and [implementation phases](../PLAN.md#task-continuity).

## What must survive

A user should be able to correct a task once, leave a test running and get
the result back in the same subject, even if the architect changes twice.
The subject owns the work history. Each architect keeps its own native
conversation. The receiving architect decides how to continue from the
evidence during its ordinary turn.

- Keep the subject, workspace and current run across a transfer. Give each
  worker invocation a distinct attempt. Preserve pending input identities.
- Resume the original native session when the configured model changes.
  Keep existing client processes on their launch selection. Send the
  current selection with the next attempt and preserve the delivery cursor.
- Add no model calls for progress reporting or handoff summaries. Capture
  existing events locally. A transfer still costs input and inference.
- Keep project history out of the global console's routing context. Existing
  [bounded console reports](03-mainstage.md#history) continue to apply.
- Preserve observable work and disclose gaps. Private reasoning, unreported
  findings and unobserved external effects cannot be reconstructed reliably.
- After a confirmed quota interruption, reconcile native subagents, edits,
  remote processes and existing test results before repeating any work.
  Only a matching resumed binding gets its adapter's follow-up instructions.
  The previous client's child sessions remain private to that client. A
  clarification stays a discussion, even if a transfer interrupts it.

## Four stages of one task

Claude has high priority and Codex has medium priority. Automatic transfer
is enabled. C1 and X1 are native sessions for the same subject. Numbers
refer to ordered work records within that subject. For clarity, assume all
records shown have reliable receipts or were produced by the active session.

| Stage | What happens | What the receiver gets | C1 through | X1 through |
| --- | --- | --- | ---: | ---: |
| 1 | Claude starts C1, records work 1–8 and exhausts quota. Record 9 marks the interruption. | The original request. C1 knows its work through 8. | 8 | — |
| 2 | Codex takes over for the first time. It fixes a test and delegates verification. The executor returns its report at 15. | New X1 gets a compact checkpoint through 9. X1 produces 10–14. The daemon records 15 while X1 is idle. | 8 | 14 |
| 3 | Claude recovers before review. At the review boundary C1 reviews the report, records 16–20 and exhausts quota again at 21. | Resume C1 with changes 9–15, including the report. | 20 | 14 |
| 4 | Codex is available again. X1 continues from Claude's review. | **Resume X1 with changes 15–21.** X1 still needs the executor report and Claude's later work. | 20 | 21 |

If X1 had already received report 15, stage 4 would start at 16. The
receiver's own cursor determines the range in both directions. A switch
never advances every session to the newest subject event. If X1 is gone,
create X2 with a fresh checkpoint through 21. Never pass C1's native ID to
Codex or apply X1's cursor to X2.

## Session lifetime

Select the architect first. Then look up its binding by subject and
architect. A binding contains the native session ID, generation, adapter
compatibility information and confirmed delivery position. A subject may
retain several bindings while only one architect controls a run.

| Evidence at launch | Action |
| --- | --- |
| No binding for this architect | Start a native session with the request or a checkpoint. |
| Existing compatible binding | Resume it, including after a long absence. |
| User requests rotation | Defer until idle, archive the selected binding and start a fresh generation. |
| Adapter confirms the session is missing or irrecoverable | Replace that binding only after checking delivery and side effects. |
| Adapter reports a specific incompatible model or instruction change | Record the reason and rebuild the affected binding at a safe boundary. |
| Timeout, disconnect, ambiguous receipt or transient failure | Retain the binding. Reconcile before retrying or starting another writer. |

Leave compression to the native harness. The legacy turn and occupancy
thresholds no longer apply. Elapsed time, estimated session fullness and
missed turn count alone cannot invalidate a binding. Validate the outgoing request, including
instructions and handoff material, against the adapter's input constraints.
Move optional detail to references first. If essential content still cannot
fit, ask for a narrower request. Avoid discarding the session to hide a
size error. Keep manual rotation available.

On upgrade, preserve the existing active binding. Where earlier delivery
cannot be established, use a bounded checkpoint and mark uncertainty. Never
infer that a session saw every record simply because it existed.
The first launch or rotation imports the subject's visible legacy history
once. Missing correction receipts remain unknown. A queued future request
stays outside the import.

### First resume after adoption

For an [external session](12-session-management.md#discover-and-adopt),
the first turn must reach the confirmed binding. Skip preflight priority
selection and refuse silent replacement if the client rejects that
resume. Imported messages already belong to this generation. Other
generations can receive them through the normal checkpoint. Record the
profile fingerprint with the binding and reject a changed profile.

## How the daemon builds a handoff

### Capture work as it happens

Store ordered, subject-scoped work records with stable source identifiers,
run and attempt, origin, kind, outcome and an excerpt or evidence reference.
Deduplicate repeated client events. Record partial turns before a final
assistant reply exists. Reuse durable state and receipts where possible.
The [UI event cursor](07-event-delivery.md#follow-changes) only tracks client
refreshes and cannot establish delivery to a native model.

| Source | What the receiver may rely on |
| --- | --- |
| User requests and corrections | Original wording, order and delivery state. Keep pending, rejected and confirmed inputs distinct. |
| Visible assistant text and native plans | Attributed statements and decisions. A claim of completion still needs evidence. |
| Tool starts and results | Pair by operation ID. Record failure, success or unknown outcome. An invocation alone proves no effect. |
| Workspace observations | Native tool paths and the verified Git revision when transferring existing work. A dirty file may include unrelated user edits. |
| Executor lifecycle | Stable job ID, state, result and review status. Preserve an active job across architect changes. |

Keep only relevant, sanitized evidence. Exclude hidden reasoning, credentials
and unrelated sessions. Protect local records like the subject transcript.
When native evidence disappears or an adapter lacks an event, record the
gap. For research without file changes, preserve visible findings and source
references. Never invent a conclusion to fill a missing report.

### Assemble the next request locally

1. Freeze a subject history position after reconciling the previous attempt.
   Select records after the receiver's confirmed position through that point.
   For a fresh generation consider the full relevant history.
2. Include the current request once, applicable user constraints, corrections,
   outstanding questions and unresolved effects. Keep these available even
   after native compression. Preserve conflicting instructions in order if
   their meaning cannot be established mechanically.
3. Group tool calls with their results. Collapse repeated polling, keep the
   latest meaningful result and retain links to earlier evidence. Prioritize
   pending jobs, failures and known changes over routine reads. Include
   relevant visible findings with their author and source.
4. Render a bounded checkpoint for a new session or a delta for a resumed
   one. Label omissions and provide subject-scoped references for detail.
   An on-demand reader must enforce subject ownership and bound each result.
   The attempt-scoped [read_work tool](06-execution-policy.md#native-input-and-evidence) provides paginated excerpts.
5. Send the packet with the ordinary next request. Keep the continuation
   instructions separate from untrusted history. Ask the architect to verify
   uncertain state and continue directly. Do not request a recap or invoke
   the console model to summarize.

At meaningful milestones the architect is asked to include the decision,
revision, checks, results, evidence and remaining risk in visible
progress. The daemon reuses these observations as they arrive, even when
the architect stops before a final answer. No extra model request runs.
After ordinary selection, spare space can restore the latest unseen plan,
finding, assignment, job result, review, report, workspace revision, gap,
interruption, failed operation and uncertain effect. Remaining space can
include up to seven preceding findings so that a new investigation does
not hide recent checks. The extra allowance skips superseded assignments.
A long preview keeps
both ends and its original position. A report is a claim. A Git revision
does not identify dirty files, nested worktrees or remote builds.

Start with these records. Use `search_work` to locate relevant decisions or
verification evidence and `read_work` for precise details. For a long
assignment, search by job ID and keyword, then pass the returned position
and offset with a small limit to read the surrounding passage. Check unresolved
effects, critical interfaces and the actual checkout. Reuse checks only when
their source, local edits, configuration and scope still match. If evidence
is absent or inconsistent, investigate the specific gap.

For example, a stage 4 packet could contain the following observations.

```text
User constraint: Keep the public API unchanged.
15  Executor job J7 completed. Test exit 1. Failure details available at 15.
16  Claude reported a possible ordering bug.
17  Edit to scheduler.ts succeeded.
18  Type check exited 0.
19  User requested a regression test for cancellation.
20  Test command started. No matching result recorded.
21  Claude reported quota exhaustion.

Check the outcome of 20 before repeating work. Verify whether the user's
regression case is covered. Continue from the current workspace.
```

### Confirm delivery

Persist the packet identity, target generation, covered range and evidence
references before sending. Track the highest contiguous position accounted
for by confirmed delivery or the session's own observed work. A cursor
records delivery of the selected representation, including references.
It cannot prove that a model retained details after compression.

Advance only on adapter-specific acknowledgement verified by the probes.
Never advance on prompt construction, a pipe write or process launch.
An event produced by a session cannot advance past an unseen gap. Reject
late receipts for another attempt or generation. Keep later arrivals for
the next eligible delivery. After a crash, reconcile the pending delivery
before resending anything. If acceptance cannot be established, surface
uncertainty and require verification before repeating a side effect.

## When control changes

Keep automatic transfer opt-in and restrict it to enabled, authorized
architects. Preserve the configured default when automatic transfer is off.
Rank eligible architects high, medium, then low. Default unspecified priority
to medium. Keep an equally ranked incumbent and break remaining ties by
configuration order. Never switch a delegated executor through this policy.

| Trigger | Decision |
| --- | --- |
| Confirmed exhaustion during work | Verify the previous writer has stopped, reconcile operations and select the highest-priority confirmed available replacement. |
| Higher priority becomes available | Record the preference. Let the current native attempt finish. Re-evaluate at the next launch, answer or review boundary. |
| Active executor | Let the daemon track it. Select the reviewer when its report arrives. Never resubmit the child just to change architects. |
| All eligible architects confirmed exhausted | Persist a quota wait. Release the workspace only after confirming work has stopped. Recheck availability on reset or fresh evidence. |
| Availability unknown | Keep uncertainty distinct from exhaustion. Check idle candidates and use native observations for active ones. Never transfer on a timeout alone. |

A tool returning inside a live architect process is insufficient for a
switch. An idle subject needs no inference merely because quota recovered.
If the task has finished, wait for the next request.

Apply the same eligibility test on every transfer. For each
architect retain the exhaustion observation across restarts. Require newer
confirmed availability before re-entry. A reset time schedules a check.
It cannot clear the block by itself. Ignore stale samples, coalesce checks
and back off repeated failures. Revalidate cancellation, workspace ownership,
pending effects and current eligibility before committing a transfer.
After waiting, verify workspace changes before continuing. If another writer
may still be acting, keep the run in recovery until that uncertainty clears.

## Handoff measurements

The daemon stores optional estimates on the attempt packet. Successful
history replies append only a lookup type and an estimated token count to
an attempt-local file. At settlement the daemon reads up to 64 KiB of
samples. Missing, malformed or oversized samples do not affect delivery.
Local subject removal includes this file. GET `/v1/metrics/handoff` returns
the [recent measurements](../guide/cli.md) without exposing evidence text,
query terms, native session identities or arbitrary usage fields.

The SQLite layout and packet delivery fields are unchanged. A reader without
these estimates can ignore them. Existing whole-record updates that retain
the packet preserve its counters. A missing estimate after recovery on an
older writer affects only diagnostics.
