# Orchestration

A console exchange, a project run, and a native command have separate
lifetimes. A direct answer finishes the exchange. Dispatch can finish an
exchange while its project run continues in the background.

## Follow-ups

For an idle subject, the dispatcher queues a run and checks the workspace
before launch. For a running architect with live input support, it offers a
follow-up to the existing stream. The native CLI controls when it processes
that input. Aeolus tracks command IDs and receipts. Several commands can
share one result.

The two explicit [send modes](16-architect-turns.md#delivery-while-running)
are bound to the current attempt. Send ordinary additions and native
interrupts to the worker in submission order. An interrupted step stays
within its run. Keep held requests outside work history until the parent
turn finishes. Commit one promotion and transfer the remaining ordered IDs
in the same transaction as settlement. Questions, quota waits, delegation
and unverified outcomes keep ownership with that turn. Cancellation
rejects held inputs even if a completed result wins the race.

If delivery is ambiguous, check the recorded state before trying again.
Aeolus does not automatically replay an unconfirmed input. A reply to an
outstanding question must match its current question ID. A stale answer
cannot settle a newer question.

## Worker admission

New policy captures exclude locally unavailable optional targets from both
the prompt and MCP categories. A routed category needs at least one local
candidate for the requested or fallback models. Routing rechecks the local
choices before invoking a selector. An unavailable pinned revision stops
for review. Quota waits and health decisions retain their separate rules.

Only a reduced policy carries `bindingInstructions`, the configured text
used to keep native session identity stable when a dependency disappears
or returns. It never grants access to a category. Old runs keep their
captured policy. The field is optional under the existing schema. Readers
that ignore or drop it retain the reduced instructions and targets and may
rotate the native binding on the next turn.

When there are no assignments, the architect may receive a short native
subagent hint. Add it only if the request, mandatory project instructions
and continuity evidence already fit with space left. An explicit switch or
review instruction always takes precedence.

Serial and batch workers share global, overlapping project and account
limits. Count a running or uncertain attempt once, including launches
earlier in the same scheduling pass. Check a routed target before
reserving its budget or allocating an executor session. A full slot
does not consume an attempt. Reconstruct occupancy on startup and
reconsider pending jobs on the next scheduling pass.

## Batch handoff

The architect can stage a single dependency graph through `delegate_batch`
instead of a serial proposal. The outbox, drain and cancellation checks
are shared. The daemon revalidates every job and commits the entire graph
with the [minimum database version](../guide/maintenance.md#database-versions-and-downgrades)
or launches nothing. Job names are local to the graph. References on disk
are daemon-assigned run IDs. The optional proposal-level `shared` text
is expanded before staging. Every receiver validates self-contained
assignments and their size limits. A task must identify an action and
target independently of the shared text.

Ordinary graphs require schema 11. The optional per-job `verificationOnly`
flag separates exclusive checks from concurrent implementation and requires
schema 12 on acceptance. These jobs use the same dependency,
capacity, cancellation and review rules. A revision preserves the flag
and resource claims. A managed verification job must have a clean tip at
its original checkout base for acceptance. A failed check requires a
review before any dependent work can start.

The parent keeps a list of unsettled jobs, a FIFO of returned reports and
one review cursor. A sibling can return while a review, question or quota
wait is active. Its result cannot overwrite that cursor. Every settled
worker retains its own evidence. A lost worker keeps its reservation until
reconciled. Cancelling the parent drains all jobs. Cancelling a child
returns only that outcome for review.

A review can admit new independent jobs or replace one deliverable.
Replacement redirects the original dependency edges. A rejection skips
only the transitive dependents. Every job needs an explicit decision
with evidence, including the final leaf. A plain answer or a serial
proposal leaves that job under review. A takeover allows only a decision
with an empty job list. A staged acknowledgement cannot serve as the
final synthesis. Only settlement of the parent releases a held follow-up.

The store retains the parent's duplicate checks and review recovery markers
across restarts. Client snapshots omit this internal history. They still
include each job, its visible outcome and its dependency status.

## Serial handoff

A new planning tool reports the lower captured and current slot limits.
The serial decision is a validated enum on the child. Existing worker
receipts may omit it. Older readers can ignore the optional diagnostic
and JSON-preserving writers can update unrelated fields. It grants no
permission and changes no retry or schema boundary. The dispatcher
reconstructs its reminder from the last three child records of this
parent, stopping at a batch member.

1. The architect calls [`delegate`](04-module-system.md#delegation-tool).
   The current tool advertises at most one eligible resume category.
   The server rejects an ineligible resume before staging. The worker
   checks that attempt-local restriction again. Older launches lack this
   hint and still pass through the daemon's authoritative checks.
   A private, exclusive file holds one request per attempt. The MCP server
   returns without waiting for execution. The worker checks the request
   after the architect exits and its process group drains. Earlier replies
   do not block a new assignment. For a live follow-up, the worker must see
   every accepted addition start or complete before staging, match the
   proposal's reply to the latest one and confirm its completion. A late
   correction, missing receipt or conflicting question requires review.
   A failed or cancelled attempt cannot authorize a new child.
2. The daemon checks the captured assignment. A fixed assignment binds
   its executor immediately. A [routed assignment](14-executor-routing.md)
   binds at launch after checking eligibility.
   The parent enters `delegated`. The daemon records the child run and the
   parent link together. The parent holds no writer reservation at this
   point, so the child can acquire the same checkout.
3. The child executes in the subject directory without an implicit
   elapsed limit. The daemon checks a quiet child after the captured
   inactivity interval or a planned `checkAfter`, counted from the child's
   actual start. See [execution supervision](15-execution-supervision.md#next-check).
   A successful report queues the parent for review. The architect resumes only after it can acquire
   the workspace again.
4. The architect verifies the result against the original task. Both
   inline reports and references to longer reports prompt a review of
   the diff and the faults that the assertions would catch. The architect
   can finish, ask a question or request a focused revision.

When a resume is declined without a launch, the architect checks prior
effects and replans the remaining authorized work. A single recovery
turn can stage a fresh serial assignment or a batch of independent jobs.
It never authorizes replay of an uncertain operation.

After a confirmed failure the parent receives one [interruption review](15-execution-supervision.md#recovery)
including partial work and unknown effects. A missing assignment pauses
for input. Repeated interruptions return to the architect for diagnosis.
Duplicate detection compares category and task after
trimming and collapsing whitespace. Cancelling a delegated parent also
targets its current child. Cancellation cannot roll back external effects.

## Conversation delegation switch

The delegation module owns a per-subject switch. The
[configure command](07-event-delivery.md#conversation-settings) stores it
whatever is running, and it takes effect at the next architect attempt of
that subject. The run keeps its captured policy and the native binding key
ignores the switch. Each attempt uses one of the
[three launch cases](06-execution-policy.md#conversation-switch).

Running children continue and return for review. While off, a serial or
interrupted review has no assignment tool. A pending batch review can only
accept or reject the returned job with `jobs: []`. The architect owns the remaining work and can use native
subagents during ordinary turns.

The transaction that turns the switch off also ends every child that never
launched. It uses the cancellation path for a queued run, releasing held
turns and a pending executor selection, but the child fails with a
`not_started` interruption instead of a cancellation, so the parent is
reviewed rather than cancelled. When work is in flight the subject receives
one `Delegation` status entry with the counts.

A batch drains real worker returns in FIFO order before processing withdrawn
jobs. The next withdrawal must have no outstanding predecessor. A prerequisite
is satisfied by a reviewed success or by an explicit, verified architect
[completion](06-execution-policy.md#conversation-switch). The failed
worker keeps its original outcome. A rejection without completion retires
only dependent jobs, including their pending reviews. Restart preserves
the cursor, dependencies and decisions. Cancelling the parent drains the
group without offering additional work.

An attempt that started before the switch keeps its tool process. A marker
file beside its outbox, written after commit, makes the tool decline new
work mid-turn. A proposal staged anyway starts no child at collection: a
batch run is corrected to a decision, and any other run continues itself
with a direction for its next attempt. Cancellation, a pending discussion
and the takeover question keep priority over this handling.

## Executor protocol

An adapter can opt in to the [work profile](02-capability-hub.md#agent-profiles)
at launch. A command executor owns its configuration. The Pi adapter
loads the shared instructions, skills and MCP servers without receiving
the architect's delegation bridge. Each revision resolves those resources
again without changing the alias's model or native session identity.

Pi receives a separate instruction to implement and run checks within
the assigned scope, keep verification-only tasks free of source and
test edits, and report failures, skips and missing evidence. For a
regression, show the failure before the fix when safe. Preserve other
work in the checkout. See [assignment responsibilities](06-execution-policy.md#assignment-responsibilities).

The parent ends its turn after staging. The daemon queues review when
the child settles. Inside the job, Pi receives [command waiting guidance](../guide/delegation.md#run-long-jobs)
on launch and revision. Native tools own command completion. Aeolus
does not monitor arbitrary remote processes or rewrite shell commands.

Pi disables ambient resource discovery, prompt templates and automatic
project approval. It passes project instructions and extension entry
points explicitly, from the workspace root through the working directory.
Project skills precede work skills. A native extension checks nested
instruction revisions on write and edit. A successful read supplies
evidence for the selected file until a change or compaction. Shell
operations rely on instructions. A process-local overlay presents a
configured MCP file at Pi's native path and retains the writable sessions
directory. See [Pi setup](../guide/profiles.md#pi-coding-agent).

The Codex adapter runs the native App Server for one task through a program
of its own, which the worker starts like any command. It reads the task on
stdin, writes only the report to stdout and names a failure by its kind.
Arguments carry names of files, never a task, an instruction or a server
setting.

- The home of an alias belongs to the user. Read it and never write to it. A
  task session has a `CODEX_HOME` of its own with a fresh copy of the settings
  at each launch and a link to `auth.json`, so that Codex renews the original.
  Never take a home from the environment.
- Remember the native thread ID before the first request. Resume exactly this
  thread. A missing or different one fails before the task is sent. Keep a
  digest of the instructions and add changed ones as a developer message,
  because a resumed thread keeps those it started with.
- Exclude personal extensions by settings and by the native list of skills.
  Work skills and servers go through the App Server.
- Use full access without approvals. Refuse every request of the server for a
  decision, because nobody can answer it.
- Stop with the signal to the process group. Codex ends its commands.
  A cancelled task reports nothing.

Aeolus launches the configured executable with its argument array. The
command must run in the foreground, read task text from stdin, write a
report to stdout, and exit. Success requires exit status zero and a
nonempty report. Include the changes, verification results, and outstanding
issues near the end of the report.

The worker retains the last 64,000 characters of output. The parent review
receives the category, task, and up to the last 6,000 characters of the
report. The review prompt treats this material as untrusted evidence.
Keep durable artifacts in the project when a report alone is insufficient.

See [workspace coordination](09-workspaces.md) and
[recovery](01-runtime-and-control.md#recovery) for interrupted attempts.

There is no count limit on successive assignments. Earlier handoff
counters are ignored. A question already pending at upgrade retains its
identity until answered or cancelled. A duplicate after completed work,
or similar revisions with an unchanged report and workspace fingerprint,
can trigger one architect review without launching another executor.
For a batch, compare the replacement chain of the job being reviewed.
Progress on another job cannot clear that check. A repeated proposal
after that review pauses for guidance. Similarity
is a heuristic, not evidence that external work is safe to replay.
The full run history remains available. Each
review is bound to the exact child outcome. The selected reviewer receives
the report even after an architect change. A later receiver can retrieve
missing [job evidence](06-execution-policy.md#native-input-and-evidence)
without resubmitting that job.
Raw command output is read in chunks so even a single long line has a
bounded retained tail.
