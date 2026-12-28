# Execution supervision

> The six phases cover the original failure, activity evidence, scheduling,
> restricted inspection and recovery, compact job cards and inbox controls.

A delegated job can legitimately run for hours. It can wait for a scheduled
measurement, hold a long build open or recover a failed model request
inside its native harness. Elapsed time alone does not show that it is
broken. This contract keeps such a job alive, lets its architect inspect a
suspicious quiet period without changing anything, preserves partial work
when a job stops and reserves the user's attention for genuine decisions.

## Motivating failure

The following sanitized trace motivated this work. Times are relative to
the executor start. A routed Pi executor implemented a complex change.

| Elapsed | Evidence | Meaning |
| --- | --- | --- |
| 00:25 | The next model request went quiet | No user input was missing |
| 05:25 | `Request timed out.` after a 300-second gap | Pi's HTTP idle default expired |
| 05:30 | More tool calls in the same Pi session | Native recovery worked |
| 07:21–07:51 | File edits and a new file | A replay could duplicate effects |
| 10:59–14:39 | A validation command ran quietly | Quiet subprocesses can be useful |
| 15:00 | The worker stopped the job | Aeolus reached its elapsed limit |
| After exit | Changed files survived | Partial work existed |
| After collection | Child `failed`, parent `waiting` | No architect review occurred |

The daemon applied `timeoutMs ?? 900000` to every attempt and compared it
with wall time since launch, even while a tool was active. The collected
failure became a daemon-authored question labelled `Architect`:
`Delegation failed: timeout` / `Provide more information or cancel.`
The transcript displayed the full 8,547-character assignment inline, and a
console directory clarification stayed in the inbox after the user
resubmitted the same request with a valid directory.

### Baseline reproductions

These are the original observations. The linked tests now assert the corrected behavior.

| Reproduction | Baseline result | Ships in |
| --- | --- | --- |
| [Explicit limit stops a busy executor](../../tests/execution-reliability.test.ts) | Passes. Partial work survives and no process remains. Kept. | Baseline |
| [Stopped executor reaches one review](../../tests/execution-reliability.test.ts) | Parent waited on `Delegation failed: timeout`. | Phase 3 |
| [Typed display provenance](../../tests/execution-reliability.test.ts) | Historical entries carried only display labels. | Phase 4 |
| [Verified resubmission retires a clarification](../../tests/console-questions.test.ts) | Both clarifications remained. | Phase 5 |
| [`node probes/long-execution.ts`](../../probes/long-execution.ts) | Real 960-second job stopped at 902 seconds with `timeout`; the parent waited on "Delegation failed: timeout" and no review ran. | Phase 2 |
| Rust `inbox_counts_messages_and_seeks_a_specific_reply_after_reordering` | The header counted replies and questions together. | Phase 5 |

## Responsibilities

| Concern | Owner | Durable form |
| --- | --- | --- |
| Native transport timeouts, retries, sessions | Native client (Pi, Claude Code, Codex) | Native session files |
| Process identities, activity, final result | Detached worker and executor extension | Private attempt files |
| Effective progress, next check, inspection claim | Dispatcher with the supervision module | `Run.supervision`, `Attempt.activity` |
| Inspection invocation | Architect adapter, restricted capability | None. At most one decision is applied. |
| Admission, health, reservations | Executor routing | Unchanged |
| Interruption evidence and review | Recovery module | `Run.interruption`, parent `review` |
| Notice visibility, mute, acknowledgement | Core inbox | Inbox rows |
| Scroll, focus, expanded cards, drafts | Terminal | Local only |

Only the dispatcher launches work. Only the daemon writes SQLite. A model
proposal never supplies a clock, a process ID, a job ID or a workspace.

[Architect turns](16-architect-turns.md) share the activity bounds and
have a separate user-facing inactivity policy.

## Activity evidence

*Shipped in Phase 1.* The [runtime](01-runtime-and-control.md#workers) and
[event delivery](07-event-delivery.md#run-diagnostics) specifications
describe the stored fields and the activity endpoint.

### Three signals

| Signal | Examples | Effect on the next check |
| --- | --- | --- |
| Liveness | Matching process birth identity, live process group | None. It restricts writers. |
| Observable activity | Request started, tool open, output received, native retry | Explains the wait. Updates `lastActivityAt` only. |
| Effective progress | A distinct tool completion, a completed assistant message, a terminal receipt | Advances `lastProgressAt` once per event. |

Generic command output is observable activity only. Aeolus never parses
stdout into tools, writes, refusals or test results. A repeated identical
failure of the same tool stops counting as progress after three
consecutive occurrences. Repetition is a reason to inspect, never proof
that a tool is broken.

### Channel

An architect worker translates native tool events into the same private
channel. It hashes operation IDs and reduces a command to its
[masked first line](16-architect-turns.md#activity-and-time) before writing.
These summaries are display data only.

An executor module that supports activity declares `activity: true`. The
dispatcher passes a private attempt file, `workers/<attempt>.activity`,
to its launch. The existing `observed` flag keeps its meaning: provider
evidence for routing. For Pi, a dedicated extension (`activity.ts`) is
loaded for fixed and routed assignments alike. It is the only intended
writer of that file. The routing extension and its model-identity guard
are unchanged. The program that runs Codex translates native events into the
same records. It never writes a command, a path, output or model text.

Activity is executor-reported evidence with the same trust as the
executor's report. The executor's own tools run as the same user and can
see the path, so they could append records. A forged record can only
change what is displayed and postpone an inactivity check. It never
completes, stops, retries or reroutes work, grants a permission or
overrides an explicit `timeoutMs`. The daemon validates every field,
derives labels itself and bounds what it keeps. When Pi recreates the
extension within an attempt, the new instance continues after the last
sequence number in the file.

The extension appends one JSON object per line with `O_APPEND`. Each line
is at most 1,024 bytes. After 1 MiB it appends one `overflow` record and
stops writing. On a full disk it keeps the last 1,024 records and writes them
later with their original times. The reader sees a gap only if older ones were
dropped. The file lives under the private state directory. The Pi
MCP wrapper binds `/` and overlays only the agent directory, so the path
is visible in both launch variants. No descriptor is inherited.

```json
{"v":1,"seq":41,"at":1893456000000,"kind":"tool.started","operation":"call-9","tool":"bash","label":"Running command"}
```

| Field | Rule |
| --- | --- |
| `v` | `1` |
| `seq` | Positive safe integer, strictly increasing per attempt |
| `at` | Unix milliseconds from the writer clock. Clamped to the attempt start and the daemon observation time. |
| `kind` | `session.started`, `request.started`, `request.usage`, `request.failed`, `message.completed`, `retry.scheduled`, `tool.started`, `tool.ended`, `tool.unconfirmed`, `subagent.update`, `background.commands`, `architect.note`, `overflow` |
| `operation` | Tool call ID or its digest, at most 128 characters, required for tool records |
| `tool` | Built-in tool name or `tool` for other tools. Accepted input matches `[A-Za-z0-9_.:-]` up to 64 characters |
| `label` | Optional on starts. The daemon derives fixed labels. For a shell step of an architect it shows the [command summary](16-architect-turns.md#activity-and-time) instead, one line of at most 120 characters, and masks it again. Labels of an executor are never shown and have at most 80 letters, digits, spaces and `._:()-`. |
| `outcome` | `succeeded` or `failed` for `tool.ended` |
| `repeatedFailure` | Optional literal `true` on a failed `tool.ended` |
| `repeatedWrite` | Optional literal `true` on a `write` tool end |
| `error` | `timeout`, `aborted`, `provider` or `other` for `request.failed` |
| `session` | Native session ID for `session.started` |
| `subagent` | Required only on `subagent.update` from an architect. A bounded row or `{"truncated":true}`. |
| `backgroundCommands` | Required only on `background.commands` from an architect. An absolute count from 0 through 16. Zero clears the display. |

Changes to the reported command count advance observable activity.
Duplicate samples preserve the quiet interval. Neither case advances
effective progress, completes a foreground request or adds a tool result.
Clear the count at a gap or on attempt settlement.

An architect can also publish a bounded `architect.note` with a `note`
object. Admit only public `progress`, `plan` and `summary` text that
passes the [display filter](16-architect-turns.md#names-in-public-progress).
An explicit child slot permits progress, summary, title and a canonical
operation label. A display note cannot close a request, advance effective
progress or withdraw a quiet-step reminder. Retain up to 40 milestones
per attempt independently of the tool tail. Child completion and a later
architect action are separate events. Their order alone cannot prove the
architect read, approved or acted on a particular result.

Native subagents use an attempt-local slot, from 1 to 64. A change
replaces the whole row. Preserve reported token and tool totals across
partial updates and ignore duplicates. A new native run can start fresh
counters. The update contains a fixed role, phase, status, optional
`resumed` flag and numeric counters. Keep a filtered task title across
updates. Clear transient captions on settlement. Never copy native child
IDs, prompts, tool arguments, absolute paths, arbitrary messages or
answers into this channel.
A [previous-session row](07-event-delivery.md#run-diagnostics) is display
history. It preserves the parent request and quiet-step claim without
advancing activity or progress clocks, opening work or adding a milestone.
A late restore notification cannot replace a current row.
Unfinished current rows become `unknown` at settlement. They are not Aeolus jobs
and do not affect assignments, billing, worker counts or tool completions.
Older snapshots may have no rows. Older clients ignore this optional
summary. Finish active attempts before a downgrade because an older daemon
treats unconsumed updates of a new kind as gaps.

An unconfirmed end closes the corresponding timer and records a gap
without counting a successful or failed operation. Retain unmatched starts
at settlement for review. A terminal run has no live timer.

The daemon reads complete lines from its saved byte offset during the
existing observation tick and applies each record once. It rejects unknown
fields and values. A skipped `seq`, a malformed line or an overflow
records an explicit gap. A tool result must match an open operation to count as progress. Duplicate or unmatched endings and a torn final record mark a gap. A gap never means completion or permission to
retry. Records for another attempt are never read because each attempt
has its own file.

Show the elapsed wait from the latest observed `request.started` timestamp
in milliseconds, clamped to the attempt and observation times. Clear the
wait on the next different event, a gap or termination. Suppress stale
request timing if its sequence no longer matches the attempt. Show a
timeout only from the validated error category. No request start, failure
or retry advances effective progress.

A `request.failed` followed by a later `request.started` in the same
attempt is shown as a retry. A failure without a new request, such as an
aborted request, is not. Aeolus shows the request as recovered only after
a later `message.completed` or `tool.ended`. Pi writes `message.completed`
only for a turn that ends with a reply. A turn that only requests tools is
not progress; the tool results are.

### Repetition diagnostics

Pi compares the working directory, tool name and serialized arguments of
failed calls. For native edits and writes compare the last failure per tool
and resolved path. Either identical inputs or an identical text error match.
A successful call clears its entry. Independently, Pi tracks
native writes of at least 8,192 UTF-8 bytes by resolved path. Each history
holds at most 64 recent digests in memory, with up to 64 pending calls.
Reloading the extension clears the comparisons. Only flags cross the
activity channel. Count each flag once on a matched completion. Persisted
counts survive daemon restart. They do not change the consecutive failure
rule, progress clock, inspection packet or authority to retry.

Older readers can ignore the optional summary fields. Older daemons reject
unread flagged events as gaps, so finish active jobs before downgrading.

### Request and tool time

For attempts with request events, `activity.timing` counts requests including
retries. From the first request through the last observed event, charge each
interval once. Open tools take precedence and overlap counts once. Otherwise
charge the interval after a request start to the model and the remaining
intervals to time between operations, including retry delays. Model time
includes transport and client overhead. A wait inside a command counts as tool
time. These observations cannot establish reasoning time or billable usage.

The optional counters resume from the saved sequence after restart. A gap
freezes the totals as partial. Old records start counting at the next request.
No new timer, model call or scheduling decision depends on these counters.

### Persistence

`Attempt.activity` holds the file offset, the last sequence, counters,
open operations (at most 16) and a tail of at most 40 display records.
`Run.activity` holds a safe summary for snapshots: current operation and
its start, last activity, last progress, retry state and gap flag.
Each write adds an event, so writes are coalesced to at most one per
second while the attempt runs. When the attempt settles, the daemon
reads the remaining records up to the same 1 MiB ceiling before applying the result. An overflow ends observation, including after extension reload. Only a session ID matching the binding is visible. Activity never enters the subject transcript, model memory
or work records. `GET /v1/runs/:id/activity` returns the tail for the
`Space f` view and selected run. A tool end may include the matching
`startedSeq` within that attempt. Pair by sequence even when concurrent
tools share a label. Older rows can omit this field. Never show a start
as still running after settlement. Cleanup removes `.activity` with the other attempt files.

## Clocks

| Clock | Owner | On expiry |
| --- | --- | --- |
| Native transport timeout and retry | Native client | Native retry or an evidenced error |
| Quiet architect tool | Daemon | Reconcile and publish one informational review |
| Effective executor inactivity | Daemon | Reconcile, then request a read-only inspection |
| Planned or deferred check | Daemon | Reconcile once at the deadline, then inspect if still quiet |
| Explicit hard limit (`timeoutMs`) | Worker, only when configured | Stop with issue `timeout` and preserve partial work |
| Inspection deadline | Restricted inspection | Stop that inspection only |
| Stop grace period | Worker | Existing process-group shutdown |

### Settings

`delegation.yaml` accepts an optional `supervision` section. Each run
captures it with the rest of the delegation policy.

```yaml
supervision:
  idleTimeout: 60m     # default 60m, from 10s to 7d
  deferralLimit: 3     # default 3, from 1 to 20
```

A duration is a positive whole number followed by exactly one unit:
`s`, `m`, `h` or `d`. Zero, signs, fractions, spaces, missing or other
units and values above seven days are rejected.

`timeoutMs` in `config.json` remains an optional explicit operator hard
limit in milliseconds for every attempt. **Omitting it no longer applies a
15-minute limit.** An explicit value, including `900000`, keeps its
documented meaning and is never reinterpreted as idle time. When an
explicit limit would end an attempt before a requested check, the check
is still accepted and the card shows the conflict. A child retains its
original `supervision.hardLimitMs` across configuration changes and
restarts. The parent records `timeoutMs` at each architect launch.
For a [historical record](16-architect-turns.md#questions-and-history),
only a stored timeout issue without an explicit limit warrants the note
about the former default. A duration or error string cannot establish
that cause.

A direct architect attempt captures `architect.idleTimeout` at launch.
The [quiet-step rule](16-architect-turns.md#a-quiet-step) uses the most
recent open operation and any later activity. Reconcile the bounded file
at the deadline before notifying. Surface the warning on the running
attempt and keep its read address separate from ordinary unread replies.
Keep a warning marker on that operation
even while another tool is active. Reading a notice clears it without
resetting the marker. With no open operation, reserve step zero in the
existing review claim for silence since startup or the latest activity.
New activity ends that interval. A new attempt starts with its own threshold.

Direct architect attempts have no implicit limit either. Aeolus never
wakes an architect to inspect itself. Their last activity remains visible
and the user can cancel. Workers started by an older daemon keep the
limit in their original specification.

### Proposals

The `delegate` tool accepts an optional `checkAfter` duration for the
first check. An inspection can return a deferral with `checkAfter` or an
absolute `checkAt` written as `YYYY-MM-DDTHH:MM:SSZ`. The two fields are
mutually exclusive. A proposed check must be at least one minute and at
most seven days away. The daemon checks saved delegation receipts on recovery too. An invalid proposal produces one question and launches no child. The daemon stores the accepted deadline as absolute
Unix milliseconds. A model cannot change hard limits, defaults, accounts,
executors or cancellation.

### Next check

All values are daemon-owned. `idle` is the captured `idleTimeout`.

1. **Arming.** At the actual child attempt start, set
   `lastProgressAt = startedAt`. A planned check sets `checkAt` from the
   same start, so quota or workspace waits before admission do not
   consume it.
2. **Ordinary.** Without an override, `checkAt = lastProgressAt + idle`.
3. **Planned.** A first check planned at delegation is a floor. Progress
   during setup never brings the check earlier:
   `checkAt = max(planned, lastProgressAt + idle)`. The plan is consumed
   when its deadline passes.
4. **Deferred.** A deferral replaces the ordinary deadline for that quiet
   interval and is never combined with the earlier value. Effective
   progress invalidates it, because the inspection was based on older
   evidence, and starts a new ordinary interval.
5. **Continue.** `checkAt = inspectedAt + idle`.
6. **Expiry.** Reconcile completion, cancellation, liveness and pending
   activity first. A newer result or newer progress wins. If the child is
   still eligible, claim one inspection for the exact attempt, progress
   sequence and check revision in one transaction, then invoke the
   architect outside any transaction.
7. **Restart.** Reconcile workers and pending activity before scheduling.
   A deadline in the past results in at most one catch-up inspection.
   Stored deadlines are absolute and are never recomputed from boot.
8. **Repeated quiet.** `continue` and `defer` without new progress
   increment `deferrals`. At `deferralLimit` the daemon publishes one review notice.
   It continues inspecting at intervals of at least `max(idle, 1 hour)`
   while respecting a later deferral. Recovery restores a missing deadline
   on old paused records without repeating the notice. An addressed
   question still suspends checks. New progress clears the reminder and count.

Before claiming a check or acting on its reply, the dispatcher reconciles the receipt and the full bounded activity backlog, even inside the coalescing window. The parent must still own the running child.

The daemon keeps the earliest deadline in memory and compares it on each
existing tick, so ticks perform no model call, database write, process
launch or history scan. A clock jump is handled by rechecking wall time.
A deadline above the host timer range is never passed to a timer.

## Read-only inspection

The parent stays `delegated` and holds no writer claim. The child keeps
the only writer claim. An inspection is not a parent attempt.

### Capability matrix

Observed with Claude Code 2.1.310, Codex CLI 0.177.3 and Pi 1.9.1.

| Option | Claude Code | Codex CLI | Decision |
| --- | --- | --- | --- |
| Restricted turn in the bound native session | Resume restores `bypassPermissions` and appends to the live transcript. The sandbox masks `projects/`, so a sandboxed resume cannot find the session. | Resume loads the thread with `danger-full-access` and appends to its rollout. | Rejected for both |
| Isolated tool-free call with a bounded packet | Safe and restricted modes, `--tools ""`, strict empty MCP, no session persistence, temporary profile overlay, no project mount. The [console provider probe](../../probes/console-providers.ts) observed zero model-visible tools. | Ephemeral read-only thread, shell, code mode, plugins, hooks, apps and environments disabled, temporary overlay, no project mount. Internal functions remain visible to the model; any action event aborts the call. | **Adopted for both** |
| Unavailable | — | — | `Inspection unavailable` with the reason, backoff from 5 minutes doubling to 1 hour, no executor signal |

The adapter reuses the console's [local sandbox](10-model-providers.md#local-sandbox)
directly. It does not go through the console, its history or its model
roles. The inspector uses the current binding's client and login profile.
It resolves the configured model at inspection time and checks its quota
group. A changed profile, known quota block or unsupported adapter makes
inspection unavailable. There is no fallback to another provider. A later
review can resume the original native session.

### Packet

The packet contains the original assignment (bounded to 4,000
characters), the category, the executor alias and safe model label, the
attempt start, last progress, current open operations and their ages,
retry state, recent activity records (at most 12), gaps, earlier
inspection decisions, process liveness and the reason for the check. It
contains no diff, file contents, raw output, private paths or native
transcripts. It is untrusted data. Total size is bounded to 16,000
characters.

### Decisions

| Proposal | Daemon behavior |
| --- | --- |
| `continue` | Keep the executor. Next check one idle interval after the inspection. |
| `defer` | Validate `checkAfter` or `checkAt` and a reason of at most 300 characters. Store one absolute deadline. |
| `investigate_stop` | Never stops automatically. Publishes a confirmation that names the reason. Approval writes a recoverable stop request. |
| `needs_user` | Publishes one addressed question tied to this inspection. The answer is stored for the architect's next turn and never sent to the live executor. |
| Malformed or unsupported | Keep the executor running and back off. |
| Stale | Discard the reply without changing the current schedule. |

A reply is applied only if the attempt, progress sequence, check revision
and claim still match and the child is still running. Progress,
completion, cancellation or a newer claim makes it stale. A lost reply is
never guessed. An abandoned claim from a previous daemon process is
released on startup, and one catch-up inspection may follow after backoff.
At most two inspections run concurrently across subjects. A pending
question or confirmation is bound to the attempt, progress, deadline
revision and architect identity. Reconcile the full bounded backlog before
applying a decision. Withdraw an obsolete notice on progress, a terminal
outcome or a binding change, including at daemon restart. An unanswered
current request keeps its address across restart.

### User-directed decisions

An addressed batch correction remains available while the parent reviews
a different job. Pin both attempts and check current membership before
acting. An ordinary interrupt during review still targets the architect.

An explicit Ctrl+X while a child runs authorizes one immediate decision
for that exact parent, child, attempts and architect binding. Record the
request and correction atomically before calling the restricted client.
Keep the native session parked and the executor running. Use the bound
model with the inspection packet and short excerpts of recent decisions
and user context. Give it no project tools. A client without this
capability can still queue messages. Only one decision or clarification
can be outstanding per child.

A direct answer, `answer` or `continue` leaves the job running. A
`clarify` question survives restart and accepts only an addressed reply
or dismissal. Reconcile completion, cancellation, binding and process
ownership before accepting `reassign` or `take_over`. Record the plan
and architect actor with the interruption before signalling the worker.
Drain the writer before normal review. Carry the plan with the parent
review so a returning architect can prepare its prompt from history alone. Preserve partial changes and
require the normal assignment policy for a revised job. Block automatic
delegation after takeover. Never automatically resume the stopped task.

Release an unfinished decision on restart without replay. Invalid output,
quota failure, timeout and stale replies cannot stop the job. Keep the
user correction for review. The first accepted request requires
[schema 10](../guide/maintenance.md).

### Stop policy

Silence alone never authorizes termination. A diagnostic stop always
requires the user's explicit approval. Cancellation and a configured
hard limit keep their independent semantics. An approved stop is
recorded with its cause and actor before the worker receives the
request (`workers/<attempt>.interrupt`). It is distinct from cancellation
and leads to an architect review. A stop request does not prove exit; the
writer claim stays until the process group is gone.

A running architect’s [native correction](16-architect-turns.md#delivery-while-running)
uses the native client's control protocol. It leaves the run and its
held turns intact, sends no process signal and creates no executor stop
file. Retire an open tool on its matched end or record a gap when the
interrupted client omits the end.

## Recovery

The table describes serial delegation. A completed child resets the
consecutive failure count. For a [batch](08-orchestration.md#batch-handoff),
each settled job queues its own review, including a failed or individually
cancelled job. A failure in one job does not count against its siblings.
Cancelling the parent drains the whole batch.

| Child outcome | Parent disposition |
| --- | --- |
| `completed` with a report | Existing review |
| Final native response hit its output limit | Interruption review even on clean exit with partial text. No provider fallback. |
| `failed` with the process group gone (exit error, explicit limit, approved stop, confirmed stop after `uncertain`, launch failure) | Interruption review with evidence. No question. |
| `uncertain` | Unchanged: the user confirms the stop. The review follows. |
| `cancelled` or parent cancellation | Cancelled. No review. |
| Explicit initial refusal on a routed platform | Existing fallback rules |
| Repeated interruption on a stalled recovery | Architect takeover. No assignment tool on a serial review. Only a decision on the affected job during a batch review. |

The consecutive failure count is diagnostic. A newly proposed serial
follow-up in the same category or an explicit batch replacement records
its failed predecessor. Following an output limit, resolve a fresh
adaptive checkpoint at the minimum tier. Preserve the exact binding
on native continuation. Never retry the write automatically.

Only recovery workers compare a bounded metadata fingerprint at launch
and after drain. Record a change indicator without paths or file contents.
For the same category, executor, routing revision, native target and
failure cause, require both a changed workspace and completed operations
with known effects to justify another checkpoint. Otherwise the architect
takes over. A verbatim serial replay of the failure also
returns to review. Changed files are advisory and confer no permission.
An explicit user direction, cancellation and uncertainty keep precedence.

`Run.interruption` records the cause, how the stop was established, a
summary of completed, failed and open operations, the
report tail if any, unknown effects and whether a continuation is
eligible. The parent review states what is known and what is unverified,
includes the original assignment and acceptance criteria once and asks
the architect to inspect existing changes before assigning only the
missing work. It never describes every changed file as an executor edit
or every returned tool as a passing check. A failure before launch records
`not_started`. A user-confirmed stop leaves effects unknown and cannot
authorize a native continuation. Oversized evidence is available to the
reviewer through the addressed `read_work` record.

For fixed and routed tasks the Pi extension omits the optional output
count on Chat Completions, Responses, Google GenerateContent and
Interactions, Mistral Conversations and Pi Messages requests. Keep the
native limits on other protocols, including required Messages counts.
Apply this after checking the target and effort on every request. A
service probe retains its single request and short response budget.

The executor adapter reports `output_limit` from the last native response
at shutdown, for both fixed and routed assignments. A later complete
response supersedes an earlier truncation. Activity records a failed
request without treating the truncated message as progress. Preserve
any report tail as untrusted evidence. Check existing work before
assigning a smaller checkpoint. Normal continuation checks still apply.
Cancellation, timeouts and uncertain delivery take precedence. The
deliberately short recovery probe checks reachability separately.

### Interrupted architect review

A generation failure during review keeps the settled child, direction,
held inputs and batch cursor. Only a confirmed review with native proof
that no work began may return to the queue automatically. Require a
drained worker, one correlated input and no tool activity, work records,
staged decision or competing reply. Recheck the binding and the reviewed
checkout after a five-second delay. Store the deadline and child identity
with the run so a restart cannot reset this allowance. Cancellation still
closes the queue. The retry runs the review once, never the executor or
the original user turn. Large reports remain addressable after the
delivery cursor advances.

On a second failure, output limit, changed checkout or insufficient
evidence, ask for guidance and retain the review. Existing rules for
uncertain delivery and quota handoff take precedence. Older workers
omit the proof and cannot authorize an automatic retry.

### Interrupted continuation

`delegate` with `resume: true` keeps its completed-child path. It also
accepts the parent's last child when that child is `failed`, its
interruption marks it eligible and every one of these holds: the adapter
is resumable, the private session ID is recorded, the parent, subject,
category, binding, route revision and workspace match, the process group
is gone and no effect is uncertain. A continuation is a new child job
with a new attempt that reuses the native session.
The [progress and duplicate checks](08-orchestration.md#serial-handoff)
still apply. There is no limit on the number of successful assignments.
An inspection does not create a child or increment the failure count.

The architect worker fingerprints the checkout when it publishes a
continuation request. The daemon checks that proof at collection and again
before launch, including after a capacity wait. Missing or changed evidence
requires a new decision. This bounded metadata check cannot attribute
edits or verify ignored files.

Pi requires one matching private v3 session log with the original working
directory and a complete history chain containing user input. Inspection
is bounded to 10,000 directory entries and a 16 MiB log. Only a revision
digest is retained. The adapter checks the revision again before launch.
The extension rejects a substituted ID before transport. A completion
without matching session evidence leaves delivery uncertain.

## Attention

*Phase 4 covers visibility. Phase 5 covers action counts, individual
reminders and clarification retirement.*

| Event | Presentation | `Needs you` | `i` in a list |
| --- | --- | --- | --- |
| Fully viewed foreground reply | Conversation, read after display | No | — |
| Background or off-screen reply | Unread | No | Mark read |
| Top-level architect completion | One unread item, also in the console | No | Mark read |
| Assignment, dispatch, activity, child report | Card and details | No | — |
| Recoverable interruption being reviewed | Card and activity | No | — |
| Project question or console clarification | Needs you | Yes | Mute reminder |
| Pending confirmation | Needs you | Yes | Mute reminder, never approve |
| Quiet architect step | One review per attempt and step | No | Mark read |
| Informational failure | Review | No | Mark read |
| Uncertain work, prolonged quiet or exhausted recovery | Needs you | Yes | Mute reminder, safety state stays |
| Superseded request | History only | No | — |

Muting stores `muted` on the exact inbox item. It never answers,
approves, cancels or releases anything. A replacement with a new ID is
visible. Muted items stay answerable and can be restored by ID. Use
`Space n` then `g` to open the ignored list. See the [display rules](05-tui.md#interaction)
and [command receipts](07-event-delivery.md#submit-commands). An independent
[verified resubmission](03-mainstage.md) can retire its single matching
project reminder in the same transaction as a successful dispatch.

Entries carry a typed `kind` (`assignment`, `job_result`, `status`)
assigned by the daemon. A legacy record needs a matching child link,
subject, historical role and payload. User inputs stay visible. The
terminal never infers provenance from labels or text.

## Compatibility

| Format | Revision | Minimum reader | Minimum writer |
| --- | --- | --- | --- |
| `delegation.yaml` `supervision` | New optional section | This release. Older releases reject the unknown field. | This release |
| `config.json` `timeoutMs` omitted | Meaning change: no implicit limit | Any | Any |
| Run and attempt JSON fields (`supervision`, `activity`, `interruption`, `interrupt`, `recoveries`, `recoveryOf`) | Additive | v0.1.4 ignores them | v0.1.4 preserves unknown JSON fields on whole-record updates but does not honor them |
| Turn history timestamp, attempt activity index and architect `timeoutMs` | Additive | Earlier schema 7 readers omit the history label | Earlier schema 7 writers preserve the timestamp and maintain the index |
| Inbox `muted`, entry `kind` | Additive | v0.1.4 shows muted items normally | v0.1.4 |
| Worker spec without `timeoutMs` | Additive | Same-release worker | Daemon |
| Worker `reviewWorkspace` and receipt `reviewedWorkspace` | Additive | This release for interrupted continuation | Same-release worker and daemon |
| Run `reviewRetry` and worker `beforeWork` | Optional, owned by recovery | Older daemons see an ordinary queued review without the delay or extra checkout check | Older workers supply no proof. Drain pending reviews before downgrading. |
| `output_limit` and `generation_failed` | Additive failure reasons | Older clients can show the raw reason. Earlier daemons ignore unknown service observations. | Earlier workers supply only their existing evidence. |
| Queued `resumeFrom` and guarded executor binding | Additive with incompatible binding for earlier launchers | This release to launch | This release |
| `.activity`, `.interrupt` worker files | New | This release | Executor extension, daemon |
| Local API activity endpoint | Additive | An older daemon returns 404 | — |
| Local API ignore and restore | Additive | Snapshot `features.inbox` lists them | — |

Supervision alone keeps SQLite `user_version` at 7. The
[explicit send modes](../guide/maintenance.md#database-versions-and-downgrades)
require schema 8 on first use. An older daemon cannot enforce a
deferral or inspection. It can still ask the former failure question.
Do not downgrade with work in flight. An older worker cannot establish a
reviewed workspace and an older launcher rejects the guarded binding of
a queued interrupted continuation. Neither case authorizes replay. On
reopening, validate outstanding claims and inbox addresses before action.
Preserve historical failures and questions without starting new reviews.

Snapshots expose check times and safe outcomes. Inspection ownership,
binding digests, native revisions and workspace proofs stay private.

## Bounds

| Value | Limit |
| --- | --- |
| Activity line | 1,024 bytes |
| Activity file | 1 MiB, then one overflow record |
| Retained tail | 40 records per attempt |
| Open operations tracked | 16 |
| Inspection packet | 16,000 characters |
| Inspection deadline | 120 seconds |
| Concurrent inspections | 2 |
| Inspection backoff | 5 minutes, doubling to 1 hour |
| Deferral reason | 300 characters |
| Question to the user | 1,000 characters |
| Consecutive unsuccessful serial jobs before a question | 3 |

## External waits

For a declared architect wait, validate the attempt, clock, fixed reason
and duration. Persist the absolute deadline, capped by any attempt limit.
A valid wait replaces only the quiet warning. Tool failure, evidence
loss, an accepted interruption, explicit end, cancellation or settlement
retires the wait. Preserve the original deadline across restart.
At expiry publish one addressed question. Only a current selection can
extend the reminder or cancel the task. Custom text queues a future turn.
No check starts a model, polls the external system or replays a message.

### Executor token observations

A Pi assistant response may emit a version 1 `request.usage` record.
Its closed `tokens` object has positive `context` (the response's reported
total token count) and optional `cacheRead`, `output` and `reasoning`. Each is an
integer bounded by one billion. Consume at most one sample per observed
request. This ends the observed request interval without advancing progress.
Persist the latest count, peak, sample count and sums on the attempt and
its run projection. Record the latest response output and reasoning
separately and clear both when a new request starts. A missing counter
in any valid sample prevents reporting its aggregate for that attempt.
Never infer reasoning from text or add it to output. No reasoning text
enters the activity record. Freeze measurement at a gap. Missing samples remain
unknown. Old snapshots need no migration. An older daemon can ignore the
extra summary but treats an unfamiliar in-flight event as a gap. Drain
workers before downgrading to retain complete telemetry.

### Command evidence and containment

Pi preflights common shell and SSH searches. A fixed class and a throttled
Bash update time can enter inspection. Neither carries raw output or counts
as progress. A bounded Linux process sample may flag a local search with a
virtual filesystem descriptor. Remote descriptors remain unknown. These
observations never authorize a supervisor to signal a worker. Older readers
may mark an unfamiliar activity frame as a gap. Upgrade at idle.

Test with tests/command-scope.test.ts, tests/activity.test.ts and
tests/inspection.test.ts. The installed Pi probe uses a loopback provider.
