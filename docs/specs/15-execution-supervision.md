# Execution supervision

> **Status: proposed.** This contract is implemented in phases. Each
> section names the phase that ships it. Until a section ships, the
> [runtime](01-runtime-and-control.md), [orchestration](08-orchestration.md)
> and [execution policy](06-execution-policy.md) specifications describe
> current behavior. Move shipped behavior into those documents and the
> user guides with the implementing commit.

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

| Reproduction | Baseline result | Ships in |
| --- | --- | --- |
| [Explicit limit stops a busy executor](../../tests/execution-reliability.test.ts) | Passes. Partial work survives and no process remains. Kept. | Baseline |
| [Stopped executor reaches one review](../../tests/execution-reliability.test.ts) | `todo`. Parent waits on `Delegation failed: timeout`. | Phase 3 |
| [Typed display provenance](../../tests/execution-reliability.test.ts) | `todo`. Entries carry only display labels. | Phase 4 |
| [Verified resubmission retires a clarification](../../tests/console-questions.test.ts) | `todo`. Both clarifications remain. | Phase 5 |
| [`node probes/long-execution.ts`](../../probes/long-execution.ts) | Real 960-second job stopped at 902 seconds with `timeout`; the parent waited on "Delegation failed: timeout" and no review ran. | Phase 2 |
| Rust `inbox_counts_messages_and_seeks_a_specific_reply_after_reordering` | The header counts replies and questions together. | Phase 5 |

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

An executor module that supports activity declares `activity: true`. The
dispatcher passes a private attempt file, `workers/<attempt>.activity`,
to its launch. The existing `observed` flag keeps its meaning: provider
evidence for routing. For Pi, a dedicated extension (`activity.ts`) is
loaded for fixed and routed assignments alike. It is the only intended
writer of that file. The routing extension and its model-identity guard
are unchanged.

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
stops writing. The file lives under the private state directory. The Pi
MCP wrapper binds `/` and overlays only the agent directory, so the path
is visible in both launch variants. No descriptor is inherited.

```json
{"v":1,"seq":41,"at":1893456000000,"kind":"tool.started","operation":"call-9","tool":"bash","label":"Running command"}
```

| Field | Rule |
| --- | --- |
| `v` | `1` |
| `seq` | Positive safe integer, strictly increasing per attempt |
| `at` | Unix milliseconds from the extension clock. Clamped to the attempt start and the daemon observation time. |
| `kind` | `session.started`, `request.started`, `request.failed`, `message.completed`, `retry.scheduled`, `tool.started`, `tool.ended`, `overflow` |
| `operation` | Native tool call ID, at most 128 characters, required for tool records |
| `tool` | Built-in tool name or `tool` for other tools. Accepted input matches `[A-Za-z0-9_.:-]` up to 64 characters |
| `label` | Optional. Ignored for display: the daemon derives a fixed label from the tool name. Must not contain `/`. |
| `outcome` | `succeeded` or `failed` for `tool.ended` |
| `error` | `timeout`, `aborted`, `provider` or `other` for `request.failed` |
| `session` | Native session ID for `session.started` |

The daemon reads complete lines from its saved byte offset during the
existing observation tick and applies each record once. It rejects unknown
fields and values. A skipped `seq`, a malformed line or an overflow
records an explicit gap. A tool result must match an open operation to count as progress. Duplicate or unmatched endings and a torn final record mark a gap. A gap never means completion or permission to
retry. Records for another attempt are never read because each attempt
has its own file.

A `request.failed` followed by a later `request.started` in the same
attempt is shown as a retry. A failure without a new request, such as an
aborted request, is not. Aeolus shows the request as recovered only after
a later `message.completed` or `tool.ended`. Pi writes `message.completed`
only for a turn that ends with a reply. A turn that only requests tools is
not progress; the tool results are.

### Persistence

`Attempt.activity` holds the file offset, the last sequence, counters,
open operations (at most 16) and a tail of at most 40 display records.
`Run.activity` holds a safe summary for snapshots: current operation and
its start, last activity, last progress, retry state and gap flag.
Each write adds an event, so writes are coalesced to at most one per
second while the attempt runs. When the attempt settles, the daemon
reads the remaining records up to the same 1 MiB ceiling before applying the result. An overflow ends observation, including after extension reload. Only a session ID matching the binding is visible. Activity never enters the subject transcript, model memory
or work records. `GET /v1/runs/:id/activity` returns the tail for the
`Space f` view. Cleanup removes `.activity` with the other attempt files.

## Clocks

*Shipped in Phase 2.* Until [inspection](#read-only-inspection) ships,
every due check records `Inspection unavailable` and backs off.

| Clock | Owner | On expiry |
| --- | --- | --- |
| Native transport timeout and retry | Native client | Native retry or an evidenced error |
| Effective inactivity | Daemon | Reconcile, then request a read-only inspection |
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
is still accepted and the card shows the conflict. The attempt retains its original `hardLimitMs` through configuration changes and restarts.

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
   increment `deferrals`. At `deferralLimit` the daemon stops automatic
   inspections for that attempt and publishes one review notice naming the
   quiet period. The executor keeps running. New progress resets the count.

Before claiming a check or acting on its reply, the dispatcher reconciles the receipt and the full bounded activity backlog, even inside the coalescing window. The parent must still own the running child.

The daemon keeps the earliest deadline in memory and compares it on each
existing tick, so ticks perform no model call, database write, process
launch or history scan. A clock jump is handled by rechecking wall time.
A deadline above the host timer range is never passed to a timer.

## Read-only inspection

*Ships in Phase 3. Until then an overdue check is visible as
`Inspection unavailable` with bounded backoff, and nothing is invoked.*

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
roles. The bound architect's client and configured model answer; no other
provider is contacted. The original native session is untouched, so the
later review resumes it normally.

### Packet

The packet contains the original assignment (bounded to 4,000
characters), the category, the executor alias and safe model label, the
attempt start, last progress, current open operations and their ages,
retry state, recent activity records (at most 20), gaps, earlier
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
| Malformed, stale or unsupported | Rejected. The executor is unaffected. The failure counts toward backoff. |

A reply is applied only if the attempt, progress sequence, check revision
and claim still match and the child is still running. Progress,
completion, cancellation or a newer claim makes it stale. A lost reply is
never guessed. An abandoned claim from a previous daemon process is
released on startup, and one catch-up inspection may follow after backoff.
At most two inspections run concurrently across subjects.

### Stop policy

Silence alone never authorizes termination. In this version no rule
stops an executor without the user's confirmation. An approved stop is
recorded with its cause and actor before the worker receives the
request (`workers/<attempt>.interrupt`). It is distinct from cancellation
and leads to an architect review. A stop request does not prove exit; the
writer claim stays until the process group is gone.

## Recovery

*Ships in Phase 3.*

| Child outcome | Parent disposition |
| --- | --- |
| `completed` with a report | Existing review |
| `failed` with the process group gone (exit error, explicit limit, approved stop, confirmed stop after `uncertain`, launch failure) | Interruption review with evidence. No question. |
| `uncertain` | Unchanged: the user confirms the stop. The review follows. |
| `cancelled` or parent cancellation | Cancelled. No review. |
| Explicit initial refusal on a routed platform | Existing fallback rules |
| Third consecutive unsuccessful child | One specific question from Aeolus. No further automatic review. |

`Run.interruption` records the cause, how the stop was established, a
summary of operations (completed, failed, interrupted, never started), the
report tail if any, unknown effects and whether a continuation is
eligible. The parent review states what is known and what is unverified,
includes the original assignment and acceptance criteria once and asks
the architect to inspect existing changes before assigning only the
missing work. It never describes every changed file as an executor edit
or every returned tool as a passing check.

### Interrupted continuation

`delegate` with `resume: true` keeps its completed-child path. It also
accepts the parent's last child when that child is `failed`, its
interruption marks it eligible and every one of these holds: the adapter
is resumable, the private session ID is recorded, the parent, subject,
category, binding, route revision and workspace match, the process group
is gone and no effect is uncertain. A continuation is a new child job
with a new attempt that reuses the native session. Pi refuses a missing
session (`No session found`) instead of starting a new one, and the
activity extension reports the opened session ID, which the daemon
compares with the binding. Duplicate-task and ten-handoff limits still
apply. Inspections never count as handoffs.

## Attention

*Ships in Phase 4 and Phase 5.*

| Event | Presentation | `Needs you` | `i` in a list |
| --- | --- | --- | --- |
| Visible foreground console answer | Conversation, read after display | No | — |
| Background or off-screen reply | Unread | No | Mark read |
| Top-level architect completion | One unread item, also in the console | No | Mark read |
| Assignment, dispatch, activity, child report | Card and details | No | — |
| Recoverable interruption being reviewed | Card and activity | No | — |
| Project question or console clarification | Needs you | Yes | Mute reminder |
| Pending confirmation | Needs you | Yes | Mute reminder, never approve |
| Uncertain work or exhausted recovery | Needs you | Yes | Mute reminder, safety state stays |
| Superseded request | History only | No | — |

Muting stores `muted` on the exact inbox item. It never answers,
approves, cancels or releases anything. A replacement with a new ID is
visible. Muted items stay answerable and can be restored by ID.

Entries carry a typed `kind` (`assignment`, `job_result`, `status`)
assigned by the daemon. Legacy entries are typed by their link to a child
run. The terminal never infers provenance from labels or text.

## Compatibility

| Format | Revision | Minimum reader | Minimum writer |
| --- | --- | --- | --- |
| `delegation.yaml` `supervision` | New optional section | This release. Older releases reject the unknown field. | This release |
| `config.json` `timeoutMs` omitted | Meaning change: no implicit limit | Any | Any |
| Run and attempt JSON fields (`supervision`, `activity`, `interruption`, `interrupt`, `recoveries`) | Additive | v0.1.4 ignores them | v0.1.4 preserves unknown JSON fields on whole-record updates but does not honor them |
| Inbox `muted`, entry `kind` | Additive | v0.1.4 shows muted items normally | v0.1.4 |
| Worker spec without `timeoutMs` | Additive | Same-release worker | — |
| `.activity`, `.interrupt` worker files | New | This release | Executor extension, daemon |
| Local API activity endpoint | Additive | An older daemon returns 404 | — |
| Local API ignore and restore | Additive | Snapshot `features` lists them (Phase 5) | — |

SQLite `user_version` stays at 7. With an older daemon a deferred check is
not honored, a failed child produces the old question and muted items are
shown. No field is lost and no work is repeated. A newer terminal offers
ignore only when the snapshot lists the feature.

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
| Consecutive unsuccessful children before a question | 3 |
