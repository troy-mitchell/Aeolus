# Execution policy

The architect can work directly. Optional assignments tell it when to hand
work to an executor or logical model. The adapter appends these instructions to the
native prompt. The architect keeps project access. The
[conversation switch](#conversation-switch) controls which helpers the
client should use.

## Configure assignments

See the [delegation guide](../guide/delegation.md) for a complete example
of an executor alias and the corresponding YAML assignment.

An executor alias uses ASCII letters, digits, underscores, or hyphens.
A category may also use Unicode letters and numbers. Each assignment needs
a nonempty, single-line scope and either an existing executor alias or a
[logical model on a route](14-executor-routing.md). Unknown fields
are rejected. Setting `requireDelegation` to `true` requires at least one
assignment. An optional `supervision` section sets the inactivity
interval and deferral limit for delegated jobs. Each parent run captures
it with its assignments. See [execution supervision](15-execution-supervision.md#settings).

## How instructions are built

The first preparation of a run captures its assignments. The generated
instructions combine two parts.

1. Fixed guidance assigns investigation, design decisions and review to
   the architect. Before calling `delegate`, the architect reads the
   relevant architecture and design documents where available and traces
   the behavior through the implementation and tests. It reads applicable
   `AGENTS.md` and `CLAUDE.md` files from the root through each target
   directory, including test, documentation and new file locations.
   Current findings can be reused. A change in scope or instructions
   requires another check of the affected paths.
2. Generated rules list each category, scope, and executor or model.
   Optional delegation allows direct work on unassigned tasks and small,
   low-risk edits unless the user requests delegation. Required delegation
   covers even minor execution work. The architect retains responsibility
   for investigation and review.

The architect resolves unclear ownership or scope before handing off work.
It can ask the user about missing decisions. The task identifies the goal,
owning subsystem, target files or symbols, chosen approach, constraints,
scope limits and acceptance checks. The architect reviews the resulting
changes and test evidence against that plan.

Without assignments, no assignment prompt is added. With assignments,
Aeolus writes a private copy to `instructions/<run-id>/delegation.md` under
the state directory. Project instruction files remain untouched. The
daemon validates the category and task format. It cannot force a delegation
or verify that the architect read each file. Executors still follow their
own project rules.

### Conversation switch

A subject can store `delegation: "off"`. A missing or other value follows
the policy. The run still captures its assignments, because jobs and
reviews that are already in flight use them. Each top-level architect
attempt then chooses its guidance and tool in one of three ways.

| Case | Guidance | Assignment tool |
| --- | --- | --- |
| Not off | The captured policy, unchanged | As configured |
| Off, no batch review pending | A fixed notice that delegation is off, the question protocol and reporting rules | None. Categories are empty and no planning, batch, fresh review or resume hint is offered |
| Off, batch review pending | Only the current decision protocol, without the earlier assignment instructions | `delegate_batch` limited to a decision on the returned job, as in a takeover review |

With assignments enabled, use only Aeolus for parallel work. The architect
keeps investigation, design, scope decisions and review. In both paths it
identifies independent outcomes before implementing, separates shared
validation from independent edits, reuses checks and reviews results as
they arrive. Keep the shared guidance out of the native compatibility key.

The off notice replaces earlier delegation rules in the native session,
including required delegation. It applies only to Aeolus executors. For
ordinary work the setting requests concurrent native subagents as soon as
independent outcomes are ready, even if each is quick. No further chat
request is required. A single indivisible outcome can proceed directly.
Use the client's own limits and completion notifications. Reassess after
each return, interruption and handoff. Preserve explicit restrictions.
Leave model and effort overrides unset. The architect retains the
design, integration, review and verification. Keep
batch decisions and prerequisite checks restricted to their current job.
A serial or interrupted review adds the
direction to review the result directly, with no new assignment or
revision. This direction replaces the reassignment direction. A takeover or
stalled review keeps its own direction. A proposal from an attempt that
started before the switch, or a batch proposal with new jobs, starts no
job. A batch decision with `jobs: []` is still applied.

The dispatcher derives the helper choice for each launch, after computing
the native binding key. It never stores a second user preference. A discussion
of an open question receives no assignment tools or native launch request.
A takeover or decision-only review cannot start native helpers. After a
quota wait or an unfinished native review, reconcile prior results even
when the current path forbids reviving the old helpers. Never duplicate
unconfirmed work.

An attempt launched before the switch keeps its tool process. While the
subject is off, the daemon keeps an advisory marker beside that attempt's
outbox, and the tool declines `delegate` and `delegate_batch` with jobs
before staging. The reply restates the new guidance or,
in a batch review, requests only the decision with `jobs: []`. Such a
decline is not recorded as a rejected proposal, so the architect's final
reply is an ordinary report. The marker is written after the configure
transaction commits and restored at daemon start. If it is missing, the
result handling below still applies.

A staged proposal that the switch refuses never starts a job. In a run
with a batch, the review is corrected and retried with the decision-only
tool. Otherwise the same run is queued again with a durable
`withheldProposal` mark. The next attempt continues
with native guidance or resumes Aeolus delegation if enabled. While off,
the attempt has no assignment tool, so a second refusal
needs another toggle by the user.

Turning the switch off also withdraws, in the same transaction, every
delegated job of the subject that never launched: a child with no attempt
that is queued, held for capacity or waiting for executor admission. The
job fails with an interruption established as `not_started`, no unknown
effects and no resume eligibility, and the parent reviews it as usual. The
review tells the architect that nothing ran and to take over the task. In a
batch, finish reviewing started jobs first. Each withdrawn task waits for
its prerequisites. The architect records `reject` for the empty executor
result with `jobs: []`. After personally completing and checking that task,
it also sets `review.completedByArchitect: true` and supplies evidence.
Without that confirmation, close dependent tasks as incomplete. The MCP
server, worker and dispatcher check the decision. No other job can use
this field. Turning the switch back on revives nothing.

## Assignment responsibilities

The architect chooses the narrowest configured scope that covers the
investigated change and its risks. A small edit can still affect a durable
invariant, a concurrency boundary or a public contract. Category names have
no built-in meaning. The daemon validates the choice against the captured
policy and never infers complexity from keywords or file counts.

The architect owns the design across stages. Resolve conflicting requirements
before delegating. Account for future constraints in the design while limiting
edits to the current outcome. Core logic, lifetime and contract changes can
need the highest applicable scope even for a one-line patch. Restoring a
documented behavior locally may be routine. A prior category or a later
milestone alone cannot determine the required scope.

Before staging, estimate the context needed and separate independent
outcomes with explicit dependencies. Prefer the least costly suitable
configured scope when costs are known. Keep coupled work together.
One assignment runs at a time. Guidance applies on resume without changing
the captured routing policy or invalidating a native session.

After 128 requests or an observed response context of 200,000 tokens,
Pi adds one checkpoint reminder at a tool boundary per extension instance.
It requests no extra turn. A completed job meeting either threshold adds
only `contextReview: true` to its review, without raw telemetry. Consider
a fresh assignment for independent work or resume the matching session
for a focused revision. Neither threshold interrupts work or overrides
continuation safeguards.

| Stage | Owner | Evidence |
| --- | --- | --- |
| Define acceptance | Architect | Expected behavior, affected boundaries, failure cases and behavior to preserve |
| Implement and verify | Executor | The assigned change, relevant tests and actual results, including failures and skips |
| Decide whether to accept | Architect | Review of the change, assertions, coverage gaps and whether a faulty implementation would fail |

Include related tests in an implementation assignment. Separate test
development from running existing checks when the user requests those
tasks independently. For a regression, prefer a failing check before the
fix and a passing one afterward when safe and feasible. If the earlier
failure cannot be reproduced, explain what evidence is missing. Preserve
assertions and expected behavior unless a reviewed requirement changes.

Scope checks to the risk of the change. Include the tested revision,
uncommitted edits, configuration, counts and gaps in the evidence. Treat
zero selected tests as a gap. On review, reuse matching evidence and
investigate missing coverage or conflicting results. After a compiled
mutation, the executor verifies restoration and recompilation. The
architect checks the rebuild evidence before accepting a retest. A
matching receipt cannot establish the contents of ignored or remote
build products. This guidance is
added at launch and resume outside the native compatibility fingerprint.

These are instructions to the participants. The daemon can validate
the [handoff](08-orchestration.md#serial-handoff) and record results,
but it cannot judge test quality or authorize a change in requirements.

## Session rotation

Each architect retains its own native session, model, generation, usage
baseline and confirmed work position in a subject. Resume a compatible
session regardless of age, turn count and estimated occupancy. The native
client owns compression. A client-specific change to bound instructions or
a confirmed missing session before any accepted input can replace only
the affected generation. Preserve the binding on ambiguous transport errors.

Aeolus checks the outgoing prompt, including injected instructions and
handoff material. At 85% or more of the configured input window it asks
for a smaller task. Earlier native usage is excluded from this estimate.

A manual rotation during active work stays pending until the subject is
idle. Rotation issues a new native session ID and builds a bounded handoff
from stored requests and results. Rebuilding from records avoids repeatedly
summarizing prior handoffs. Previous context is marked untrusted. The subject
ID, directory, and history survive rotation. [Console compression](03-mainstage.md#history)
is independent of this process.

## Quota handoff

When enabled, an exhausted architect can be skipped before dispatch or
replaced after a confirmed quota failure. Transient throttling, error text,
timeouts and uncertain delivery never trigger an automatic retry. Executor admission is independent of architect handoff. The dispatcher checks workspace ownership and cancellation
again after the availability lookup. Observations expire after one minute or
at the first reported reset, whichever comes first. If the daemon was
offline at exhaustion, the completed attempt still establishes that the
architect stopped. The dispatcher requires fresh availability to resume.

A transaction parks the original binding and records the change on the
same run and subject. The new architect gets a checkpoint with user requests,
recent evidence and any pending question, answer or review. It must verify
prior work before continuing. Native session IDs stay with their original
adapter. The receiver uses its own model settings. Each further transfer requires fresh
evidence. Handoff cannot guarantee exactly-once external side effects.

An in-process retry remains owned by the active attempt. The optional
`nativeQuotaRetryAt` on a running project is the client's scheduled
retry time in Unix milliseconds. Require a session-matched structured
usage limit, a known subscription period and a bounded future deadline.
A generic 429 supplies none of this evidence. Suppress quiet notices
until the retry time or an earlier update. Keep cancellation and explicit
timeouts active. A retry hint can never settle a command, start a second
writer or prove that every background task paused.

The optional `nativeQuotaWindowMinutes` names the single affected
period, independently of the client's retry clock. Clear both together.
The hint is additive and reconstructed from the worker quota observation.
Existing runs without it keep normal supervision. Older readers and
writers can ignore it and may issue a quiet notice during the wait.
The worker, workspace claim and ordinary quota gates are unchanged.

Rank candidates by the configured priority, breaking ties in favor of the
incumbent and then configuration order. Recheck at launch, answer and review
boundaries. A higher priority observation cannot preempt a live attempt.
Schema 4 persists the last quota sample, exhaustion time and next check per
adapter. Expiration changes availability to unknown. Only strictly newer,
confirmed availability clears a block. Repeated unavailable lookups back
off from one minute to fifteen minutes. Explicit refresh remains available.

Manual refresh, scheduled polls and handoff can query a busy adapter only
through a declared independent channel. Polls honor reset and retry times.
Allow up to 15 seconds for native quota reads. An empty failed read
without account identity retains the last windows at their original age
for display only. Do not carry them across an account change or login error.
Availability becomes unknown and an existing block remains in force. Share one lookup per adapter with a 16-second outer limit.
Keep partial usage by account and group on its own observation clock.
It cannot renew availability, count as a failed read or remove a block.
An explicitly refused subscription period can set `limited` without a
numeric balance. Keep `usedPercent` absent in that case. When such an
update omits another measured period with a future reset, keep it in a
bounded display cache for that account and group. Project it as `cached`
with its original observation time, never as decision evidence. Older
daemons can ignore these optional fields and omit the cached row.
Use the refused period's boundary or a short check if it is missing.
A newly earlier check must update an existing wait. Repeated sparse
denials cannot postpone that check, even when it is already due. A
completed control lookup reschedules it. An availability report from
the same millisecond as a refusal cannot clear the block. For simultaneous
refusals from the same ungrouped account, retain each explicitly refused
period and the earliest check. A matching worker receipt can add the
missing refusal marker after an upgrade. Keep the original observation
age, reset and numeric measurement.
Reject superseded results. Ignore legacy partial-report failure counts
once when a busy candidate needs confirmation. A confirmed alternative
takes precedence over waiting. Without one, unresolved preflight can
enter a durable wait before the first attempt. This does not authorize
replay after ambiguous delivery.

Within one account and group, compare periods of the same duration.
If nonzero usage drops to zero without a reset time before the last
known reset, retain the previous snapshot and its age. Mark availability
unknown and preserve blocks. Explicit denials still take precedence.
Schedule the next eligible check in 15 seconds or at reset, whichever
comes first. A complete consistent reading can restore availability.
A named refusal with a future reset also contradicts an undated zero
for that period. If a report omits a used period, the quota module can
retain its duration and original reset seconds in the optional private
`usedUntil` field. This check survives a restart. It cannot extend a
decision or schedule a check by itself. Earlier records use the periods
still present in the sample. Older writers may drop the extra boundaries.
The optional `pendingConfirmation` hint shares the existing quota row.
Older readers see unknown availability. Older writers can drop the hint
and do not validate subsequent readings.

An adapter can report independent model groups in one account sample.
Store their blocks and retry times together in the existing quota row.
Resolve the receiving adapter's `architect.models` entry at every launch,
including resume after adoption, rotation or transfer. Only the default
adapter falls back to `architect.model`. Apply this same resolution to
preflight, the account overview, inspection and advice. A historical
model, `null` or a missing field cannot override current settings.

Record the requested model on the binding in the transaction that claims
the attempt. Store `null` when selection belongs to the client. This
snapshot identifies in-flight work across daemon restarts. A post-failure
quota check uses the attempted model's pool. A later preflight checks
the new choice even when the former model is blocked. Preserve the first
confirmed native resume before any transfer. Model settings do not
participate in session compatibility keys.

A Claude Code `credits_required` rejection without a rejected subscription
window blocks the attempted model, including a distinct native-default
binding when unpinned. A new subscription observation can update the
account while that model stays blocked. Require a later positive credit
observation or a confirmed account change to retire the block. Keep
credit reset times separate from the subscription renewal clock.
State the model restriction once in the handoff or waiting notice so
intermediate status messages do not shift the reader selection.

A top-level synthetic rate-limit error and a structured subscription
or model credit denial can arrive in either order. Close input and drain
the process on the matched pair. Allow five seconds before requesting
shutdown. Forced shutdown alone cannot confirm delivery. When a client
keeps its pipes open after reporting an API error, retain the quota
interruption only if the error and a separate terminal input receipt
match the sole command. Require the process group to drain and all
parent tools to settle. Cancellation, later work, pending proposals and
ambiguous delivery take precedence. Keep usage and work evidence without
publishing the diagnostic as an architect reply.

For a sole started command missing its terminal receipt, distinguish
refusal before any work from interruption after matched tool results.
Keep the latter's effects and review evidence for continuation. Preserve
the original question and answer on refusal. Outstanding tools, gaps,
multiple commands, a staged job or surviving processes prevent inference
of a safe handoff. A warning or an error string alone cannot authorize it.

With handoff enabled, check a due Antigravity pool before an idle launch.
Gemini and Claude/GPT use separate five-hour and weekly limits. Any zero
remaining fraction establishes exhaustion for that group. Availability
requires both windows. Without a model pin, require agreement across
groups. Never infer exhaustion from token counts or a failed ACP call.

After a session-matched native error step, a single interrupted command
with no unresolved tools or staged decisions can request a fresh control
read. Ignore queries started before the failure. Only confirmed exhaustion
of the attempted model's pool permits handoff. An unavailable read, an error
string or an exhausted sibling pool cannot establish that condition.

If the source is blocked and no receiver is verified, persist the wait
even after a previous handoff. Recheck eligible bindings in priority order
at a confirmed recovery or scheduled check. Verify the workspace and use
the receiver's delivery cursor to resume with prior effects preserved.

## Native input and evidence

The daemon freezes a record range and stores a packet identity, receiver
generation, selected positions and pending delivery on the attempt before
starting a worker. An ordinary follow-up with no missing work goes straight
to the native session. A first transfer or a rotation uses a checkpoint.
A returning architect gets the range after its own confirmed position.
Unseen job results stay in that range even when a different architect has
reviewed them. See the [four-stage example](11-task-continuity.md#four-stages-of-one-task).

History is built locally. The daemon pairs tool starts with their results,
collapses repeated reads and reserves room for confirmed user instructions.
It allows about 2,000 estimated tokens for optional evidence. When the
input budget permits, it reserves up to 1,200 additional estimated tokens
for [recent milestones](11-task-continuity.md#assemble-the-next-request-locally).
It labels
omissions, preserves record positions and checks the entire outgoing input.
When a review would exceed the optional evidence allowance or crowd out
required instructions, the reviewer gets positions for the assignment and
the final report excerpt through `read_work`. When space permits, a short
index shows both ends of the original records with the tail offsets. The
index helps locate evidence. The reviewer must still verify the actual
changes and assertions. A later architect that already
received the report can continue with just the subsequent changes.
A native command receipt confirmed at completion advances only that
generation. The cursor stops at the first unseen record. Missing terminal
receipts require verification. The daemon never treats a pipe write as
proof of delivery. Codex must also report the matching completed user
item. A failed launch after persistence leaves the packet and its input
unconfirmed. A proven rejection keeps the input identity available for
an eligible replacement.

Handoffs make a read-only `read_work` MCP tool available to the architect
even when delegation is off. It accepts a record position with optional
`offset` and `limit` for a specific range. Each response contains at most
2,048 UTF-16 code units of excerpt text. Aeolus checks the subject, live
attempt, native generation and frozen upper bound on each read. This tool grants no executor access.
It cannot recover omitted private reasoning or unobserved effects.

The same authorization applies to `search_work`. It lists up to 12 records
(default 8) newest first, with a 200-character preview, position and outcome.
Pass `nextBefore` as `before` for older matches. A literal `keyword` matches
the stored excerpt with ASCII case folding. A matching preview surrounds
the first hit. Its `offset` uses the same UTF-16 units as `read_work`.
Use `job` to select one job's assignments, returns and reviews, or `kind`
to request a record type. The default `progress` view skips tools unless a
kind is requested without a view. The `all` view includes tools. Search excludes rejected
records. The `decisions`, `pending` and `verification` views locate user
constraints and plans, possible unfinished work and reports respectively.
A later record can supersede any match. Check the original and current
workspace before treating a claim as a decision or a passing test.

### Cross-architect review evidence

With spare context the transfer links the previous architect's findings,
returned jobs, reviews, plans and interruptions by original work position.
Use exact records to establish acceptance and the next action. A return
receipt alone cannot prove review. Current user constraints keep priority.
No extra history copy or new cursor is persisted.
