# Architect turns

The [terminal guide](../guide/terminal.md) lists the controls available in a
given build. See the [adapter probe](../PROBES.md#native-cli-compatibility)
and [regression tests](../../tests/architect-turns.test.ts).

## Activity and time

The adapter translates native evidence into paired tool starts and ends.
Claude Code supplies `tool_use` and `tool_result`. Codex supplies
`item/started` and `item/completed`. An adapter may report a tool without
command details. Aeolus sends no progress prompt. A native client can generate progress summaries when explicitly enabled. A missing end leaves
the outcome unverified. A retired attempt has no running clock.

Apply the [activity bounds](15-execution-supervision.md#persistence) to
each attempt. Show the latest open tool, its age from the start record,
and a short label on the card. The terminal advances both architect and
executor clocks locally. Show the bounded history in `Space f`.
For example, a card can show `Bash · running 7m12s · make -j32 ARCH=riscv`.

The label of a shell step is the first line of its command. Leave out the
shell around it, as in `bash -lc '…'`, and any blank line or comment before
it. [Mask credentials](01-runtime-and-control.md#credential-masks), remove control
characters and limit the summary to 120 characters. `…` marks a longer line
and any later line. Later lines never appear, because they can hold a script,
a patch or the body of a here-document. No other part of a tool input and no
output is a source. Without a readable line, show the tool name. Only this
bounded display data crosses the activity channel. Never use the summary as a
model input or work record.

The daemon masks a summary again when it reads it, so the label of an older
worker stays valid. It never shows the label of an executor. The tools of an
executor can write to the activity file, and its steps keep fixed names.

Identify architect cards, roles and console mirrors by the subject's
adapter, for example `Architect-Claude` or `Architect-Codex`. Include the
short run ID on cards. Keep executor alias, platform and model separate.

### Names in public progress

Progress, plans, summaries and child titles show what the author wrote:
names, paths, addresses, options, commands and code. Only a recognized
credential is replaced by `***`. The [shared rules](01-runtime-and-control.md#credential-masks)
decide what that is, and the text around the mask stays. A credential of
an unknown shape stays visible, because only known shapes are masked.

A line comes from a source that the client marks as public. Private
reasoning, prompts, tool output and patches are never such a source. The
daemon then forms the line:

| Step | Rule |
| --- | --- |
| One line | Join the lines of the message. A message above 8192 characters is not shown |
| Backticks | Remove the backticks of code. A code block becomes a part of the line |
| Characters | Remove control, format and surrogate characters and terminal sequences |
| Credentials | Mask before and after these steps, because joined text can read differently |
| Length | 200 characters for the architect, 80 for the title of a child and 120 for its other captions. The cut leaves `…` and never a part of a mask |
| Nothing left | Drop a line that has only punctuation and masks |

A star in code is no emphasis. When a line has a second star, or a cut can
take one away, the daemon writes `\*` in code and in masks. Clients draw it
as `*`.

Reading a published line again returns it unchanged. The daemon reads the
note of an older worker as it is and applies the masks of today. It refuses
a note with a wrong kind, slot, length or a control character, and records
a gap.

### Emphasis in public progress

A public line is one line of the message's Markdown. When the daemon joins
the lines of a message, it turns a heading of the second level or below
into bold text and a list marker into `•`, and drops rules. A message of
one line stays as it is. The rows of a table end up in the same line. Clients
find it by its row of dashes with as many cells before it, and show the cells
separated by ` · `. Every other pipe is text.

Clients draw `**bold**`, `*italic*`, `***both***` and `~~deleted~~`, show
only the label of a link and remove a backslash before a marker. Everything
else is text. In particular `_` never marks anything, because a name such
as `__init__` has lost its backticks, and a number or dash starts no list.
`handlers[irq](data)` is code, because a link does not follow a word.
A marker counts beside any punctuation, unlike in CommonMark, so
`**“重点”**部分` is bold. A marker without its counterpart stays visible,
unless the length limit cut the line. The lists of
conversations and subagents show the same text without styles. A client
never makes a name or a link in it active.

The masks apply to the text without its markers. A marker between a label
and its secret changes nothing.
`emphasis` in `client/markdown.js` and `tui/src/markdown/emphasis.rs`
follow the same cases in `tests/fixtures/emphasis.json`.

### Native background commands

A shell launch can return a tool result before the command exits. Claude
Code supplies a `local_bash` task start with `is_backgrounded` set. Match
it to a parent Bash call in the same session. Keep the task, call and
run IDs private. A terminal patch or notification must match the task
and at least one of the call and run IDs. Reject any conflicting ID.
Never infer a launch or an exit from arguments, output or an interim reply.

Publish only the bounded count. Omit it if the adapter lacks this
evidence or loses track of the total. The display count cannot
authorize input. The adapter separately retains the addressed native
launch and return receipts. Going over the visible count limit hides
the count until it fits again. Keep tracking the work independently.
If the adapter loses a live handle at its private limit, close input.
Treat settlement as uncertain and disable automatic replay for that
attempt. Otherwise keep input open until both the shell and
subagent groups have returned. A correction during a background
review must match its control response. Never retire a completed
command or infer that a process stopped from that acknowledgement.

While waiting, post each confirmed, nonempty public reply to the project
conversation as soon as it arrives. Never derive it from tool output, a
finding or private reasoning. The worker names the commands it answers. The
entry carries the arrival time and an ID made from the attempt, the reply's
position and its text. It stays when another reply, a correction, a
restart, a cancellation or a failure follows. Mirror an answer to a user
command into the console as well. A background return, whose command list
is empty, stays in the project conversation and work history.

A clean question that arrives while native work continues is public at
once, with its review and its numbered choices as text. It has an unread
notice with the bare question and reaches the console like an answer to a
user command. The run keeps running and input stays open. The choices
cannot be selected until the client exits; until then the user answers in
text. The worker publishes the latest plain reply and the open question
side by side, so neither can hide the other. The daemon posts them in the
order of arrival: the question's notice replaces that of an earlier reply,
and a reply after the question keeps the question's notice. A reply to a
message sent before the question keeps the question open. Settlement turns
the same entry into the question with its answer address and does not add
another.

A posted reply and [one replaceable notice](07-event-delivery.md#attention)
are all that may appear before settlement. Only settlement can record
work, publish the final result, change a receipt, answer a question,
advance the queue or release the workspace. It adds the replies that the
daemon missed, in the order of their arrival, and skips every reply whose
ID already has an entry. A final report that is already posted gains its
status and summary and reaches console inference once. Ignore a late file
of an ended or replaced attempt.

Keep a reply as a provisional preview if it is truncated, if the worker
does not name its commands, or if it belongs to a [discussion before a
decision](07-event-delivery.md#discussion-before-a-decision), because
settlement repeats that one together with the question. Clear a preview on
cancellation, replacement or settlement. A closed channel from an earlier
worker remains closed.

### Native subagent evidence

Child activity belongs to [one architect attempt](07-event-delivery.md#run-diagnostics).
It never changes a parent answer, acknowledgement, context size or usage.
An adapter can report native children regardless of whether Aeolus
executor jobs are enabled.

After a quota interruption or unreviewed exit the private worker receipt can retain a
bounded array of child ID digests in slot order. Pass it only to the next
attempt resuming the same run, adapter and native session. Match slots as
children reappear, even out of order. No matching row means no evidence
of activity. These hints never authorize execution or become model input.
The native client owns child transcripts and decides which can resume.

Claude Code starts a row for an `Agent` or `Task` call. Match task events
using the tool call and task IDs. Accept task progress, updates and final
notifications, and the associated tool result. An asynchronous launch
receipt leaves the child running. An Agent call or matched local task
can supply a short display title.
Only a matched `task_progress` summary is a live caption. Never treat
the notification report as a progress summary. Nested tools can change
the displayed step. Keep private thoughts and child messages out of the
parent. A later tool confirms that preceding public text was interim.
A shell task or an unrelated message cannot identify a child.

On session restore, mark a matching local agent stopped as
`unfinished_at_resume` with `previousSession: true`. Ignore its empty,
unaddressed zero-turn result. For the optional title, verify the project
directory and session in the first 32 KiB of the parent transcript.
Read only the named child's metadata file (up to 8 KiB) and filter
its description like a new task title. Omit it on missing, changing,
linked or unverified data. Never extract a title from a notification
report or read a child transcript for display. Correlate
`SendMessage` with a new local agent run or a successful native revival
receipt. Message delivery alone does not prove revival. Clear the marker
only on confirmation. Use the original slot, clear the previous run's
counters and reject stale completion
events. If a revival receipt arrives first, bind the next run through
its call ID before accepting a run-only notification. A missing or
expired transcript requires review of partial work.

Only a matched native background start, asynchronous launch result or
confirmed revival can keep the worker's input channel open across a
reply. Foreground calls, model requests, progress rows and counts alone
cannot. The last matching return allows a final review. If the client
goes quiet after that return, the worker can send EOF after 15 seconds
to drain a client waiting for input. New tasks, review work, outstanding
commands, foreground tools already open at the last return and a
reported native retry prevent this drain. EOF never
terminates a process or releases the workspace. A new background wave
can start during the review.

A user can append or request an interrupt while only native work remains.
A correlated control success permits one correction. A notification
review can abort without a user command ID. Match it to a native run
covered by the interrupt. Never revoke a completed command. Store
distinct reviews with no command IDs separately in continuity history.

A clean background return explicitly addressed to no command can follow
a question or a staged proposal. It cannot answer the question, revoke
the proposal or consume a correction. Keep the question and its choices
or the validated proposal, and collect updated usage. A question asked
during native work can also be replaced by a later clean question, or
answered by a clean reply that names an input sent after it. The earlier
question stays in the conversation at its position and its notice goes.
A question and a staged assignment in one attempt never delegate, even if
the question was answered in between. A competing decision, unconfirmed
delivery, an unknown background state, a missing receipt or a failure
still blocks automatic delegation and success.

If the client exits before the last review, keep interim reports as
history. Mark the receipt as an error even for a clean exit. Only a
confirmed primary command and a drained process group can queue a single
review in the same run. Keep the binding, pending executor obligations
and held turns. Send a reconciliation instruction without submitting
the original input again. On a repeated interruption ask for guidance.
Cancellation, timeout, unconfirmed input, open tools, conflicting
proposals and quota failures cannot authorize this continuation.

An API failure ends the parent request. Keep accepting matching child
receipts until the stream drains. A later architect response to a task
notification with no user command IDs belongs to the background work.
Keep the report without consuming a pending input or publishing an API
diagnostic as an answer. If the parent failed and a separate result
arrived, require review before any further action.

Codex identifies children with `subAgentActivity`, receivers of a
`spawnAgent` collaboration call, or a spawned thread with an explicit
parent. Associate steps and cumulative token usage only with that child
thread and turn. Reuse the row on a follow-up. A completed spawn or wait
does not establish that every receiver finished. Display only explicit
commentary, the last public reasoning summary and an active plan step
from the matching turn. Retire transient captions when a new child turn
starts, even if the previous end was lost. A wait spanning several turns
can only settle receivers still on the observed turn. Match child item
IDs before showing a caption.
A recognized command action can show a read or search even without a
readable command. Neither agent paths nor spawn prompts are titles.

Antigravity CLI can offer `invoke_subagent` through ACP. Each entry in
the call's `Subagents` array starts one row. A rejected initial tool call
starts none. A successful launch alone leaves the result unconfirmed.
Use structured child IDs to match later `manage_subagents` receipts, even
if their order changes. A client that supplies only text or context
occupancy provides no child token count. Never parse text or inspect a
child trajectory to fill in missing fields.

Aeolus also advertises the [ACP subagents capability](https://agentclientprotocol.com/protocol/v1/subagents).
The handshake alone provides no evidence of child activity. A
`subagent_update` on the known parent registers a child session. When
native batches arrive first, wait for matching conversation IDs before
attaching ACP fields. When announcements arrive first, use those for
identity and accept only addressed native usage. An exact receipt can
also identify a distinct native launch. Never attach by title. Hold
unmatched root announcements only while root batches await their IDs.
Nested announcements belong to their immediate parent. Retire the
interrupted prompt's launch IDs before processing a correction.
Patches can replace or withdraw a title. An unreported state, an
unrecognized state or an idle state without a reason is unconfirmed.
Only an explicit running state can resume a stopped child. A child
plan's active step and known tool kinds can supply progress. Match
[tool updates](https://agentclientprotocol.com/protocol/v1/tool-calls)
by child and open call ID. Apply changes to kind and input independently.
Missing or null input keeps the previous command label. A replacement
without a readable line clears it. Child messages, private thought chunks,
sender references, working directories
and context occupancy never supply progress or parent answers. Aeolus
does not prompt a child. Clients that omit structured child updates can
show a running row without a caption or token count.

## A quiet step

`architect.idleTimeout` in `config.json` sets the quiet interval for an
architect turn, including startup and pauses between tools. The default is `10m`. Use the same duration syntax and range as
[executor inactivity](15-execution-supervision.md#settings), from `10s`
through `7d`. Leave explicit hard limits unchanged.

At the deadline reconcile the attempt before attaching one reminder to
the running attempt per step or uninterrupted period of silence. Show
the tool, quiet interval and command summary when available. With no open
tool, report the last known background count or closed input if observed.
Silence alone cannot distinguish reasoning from a stalled client.
Do not infer an idle model from incomplete activity.
Retire the review on progress, completion, cancellation or replacement.
When several tools overlap, track the latest open step. A new observation
retires the notice and restarts the quiet interval. Keep each step's
warning marker until it ends. A restart, read or dismissal never duplicates
the notice. The daemon leaves inspection, retry, cancellation and routing
to the user.

## Delivery while running

The daemon owns each request ID, its delivery state and its position in
the subject. Distinguish acceptance by the daemon, acknowledgement by the
native client and evidence of consumption. Never replay an uncertain write.

| Key | Pending display | Delivery |
| --- | --- | --- |
| Enter | Queued · read after the current step | Append to the native conversation at the next step |
| Ctrl+X | Interrupting… | Interrupt the step, then deliver one correction |
| Ctrl+E | Waiting for this turn to finish | Hold for the next turn, in submission order |

A live worker publishes an attempt-bound `.closed` marker when it
closes native input. Older interrupt-capable workers may have a completed
receipt and no remaining socket. Advertise `inputClosed` in either case.
Withhold `canInterrupt` and keep late live input in the editor. Only
the terminal receipt can settle the run and release queued turns.
Keep execution and input availability separate. A closed channel alone
cannot change Running or Reviewing into Waiting for client exit. Use that
label for a matching stop offer or a stop in progress. Keep explicit
waits, background commands and confirmed reply previews distinct.

Advertise `canStopAndSend` only for an owned, closed architect with
confirmed input and an ordinary, nonempty public reply. The worker
publishes the attempt ID in a private `.stoppable` file at EOF. Questions,
staged assignments, unresolved work and errors prevent this offer.
New work or a later reply revokes it by replacing the ID with `null`.
Older workers without this proof still support queuing, cancellation and
[ending the turn](#ending-a-closed-turn).
Neither a preview nor a completed input receipt authorizes a stop.

This separate Ctrl+X action requires the displayed run and attempt.
Persist the stop and a held correction together. Check the proof on
submission and again before requesting the signal, including on restart.
Only the worker may signal its process group. It checks the proof and
its current result again before doing so. A ready result wins the race.
Revocation leaves the correction first in the queue for natural settlement.
A question arriving during the stop still requires an explicit answer.
Keep the choices and any preceding review. Never use held text as an answer.

Confirm receipt and group exit before resuming the session with the
correction ahead of other held turns. Normal cancellation rejects
the queue and an uncertain exit retains it for verification. Older
readers can show the ordinary held turn. Older daemons may leave it
queued until natural exit. Never convert a rejected native interrupt
into a signal.

### Ending a closed turn

A closed attempt can run for hours without a stop proof. An older worker
never publishes one and new work after EOF revokes the current one. Offer
`canEndAndSend` for that attempt independently of `canStopAndSend`. It
means: cancel this attempt with its background work and run my message
next. Require a top-level running architect whose `inputClosed` matches
the attempt and whose session, generation and run still own the
conversation. Exclude cancelled and already stopping runs, batches,
staged assignments and pending interrupts, discussions, directions and
handoffs. Neither input receipts nor a stop proof is required, because
the user accepts the loss of unfinished work. Clients ask for a second,
explicit confirmation. The console can never use this mode.

Store the intent with the attempt and the held message in the transaction
that accepts the request. New text goes to the front of the queue. A
request without text releases the oldest held turn and changes no order.
The daemon then requests the ordinary worker cancellation, also after a
restart, for as long as the intent matches the attempt, the first held
turn and the closed input. Never mark the run cancelled. That would
reject the queue.

| Worker outcome | Result |
| --- | --- |
| Confirmed cancellation | End the run as `cancelled` and promote exactly the first held turn on the same native session. Record confirmed replies once. |
| Result or failure that was ready first | Keep it and promote the held turn through the normal queue. |
| Question during the stop | Ask it. Keep the message held until the answer settles. |
| Unconfirmed exit, surviving process group, lost worker or changed session | Mark the run uncertain and keep the message held. |
| Ordinary cancellation afterwards | Cancel the run and reject the whole queue. |

Wait up to two seconds for killed helpers before reporting a surviving
process group. Older workers check only once and can report a slow helper
as surviving. They also report a cancelled question as an error. Restore
it when they return its raw form. When they confirm a reply but withhold
its text, keep the run uncertain, since it can be a question.

The run fields `closedEndAttempt` and `endForInput` are optional and use
the schema 8 guard of the held queue. An older schema 8 daemon preserves
and ignores them. Before the cancellation is written, it leaves the message
queued until the natural exit. Afterwards it records the cancelled attempt
as failed and still promotes the held turn once. An unconfirmed exit stays
uncertain with either daemon.

When the parent advertises `queueAfterReview` during delegation or
queued review, bind Enter and Ctrl+E to the parent's queue. The console
and ordinary subject sends use the same queue. Preserve console notification
per message through promotion. Neither the executor nor the review receives
held text. During delegated execution Ctrl+X can instead request an
[immediate decision](15-execution-supervision.md#user-directed-decisions).
Use `mode: redirect` with `expectedRun`, `expectedAttempt`, `expectedJob`
and `expectedJobAttempt`. Require a live matching child. Never convert a
failed redirect to a queue submission or native interrupt.

Reserve both control keys for sending. Require an eligible subject, a
nonblank INSERT draft, no selection and support for the requested mode.
Explain missing native interrupt support. Ending a closed turn takes two
presses and also works with an empty draft when a message is held. Ignore ineligible keys without
changing the editor or dismissing a panel. An interrupt records the actor and time. It neither
cancels the run nor suppresses later input. Never signal the process group
to interrupt a step.

Claude Code acknowledges a stream-JSON `control_request` of subtype
`interrupt`. Match its response ID and distinguish the interrupted result
from the next command's result. Codex uses `turn/interrupt` for the exact
thread and turn. Check both the response and the interrupted terminal event
before starting the correction. A successful steering response alone does
not prove that Codex read the input before the interruption.

Antigravity sends one ACP `session/cancel` notification for a single
outstanding prompt without steers. Wait for that prompt's matching
`cancelled` result before sending the correction on the same session.
Discard partial answer text and retain reported usage. A normal finish
wins the race. A timeout rejects the correction even if cancellation
arrives later.

An adapter refuses overlapping controls. Codex also refuses an interrupt
while awaiting evidence of consumption for an earlier steer. Time out
a missing control acknowledgement after 15 seconds and leave an unsent
correction rejected. Preserve ambiguity if the command stopped without a
matching response. The worker never resends a native write.

After an interrupted command and a confirmed correction start, the worker
records the command ID and start time in an attempt-local `.timeline`.
If the earlier command completed while background work kept the client
alive, mark its replacement segment `superseded`. Keep the completed
receipt intact. Each confirmed replacement retires any older preview.
For an older worker missing a segment, the snapshot may use submission
time as an approximate start only for a started or completed interrupt
on the same subject, run and attempt. This fallback never changes storage
or authorizes delivery.
A matching successful reply and completed receipt permit a temporary
preview while the client exits. Limit the preview to 32,768 UTF-16 units.
Do not preview errors, decisions, delegation requests or unconfirmed
delivery. The preview grants no permission and never enters the transcript
ledger, project context or inbox. Reconcile it after restart. Remove it on
settlement, cancellation or loss of the worker. While draining, hold new
turns in the queue and refuse additional native writes. Only the normal
terminal receipt can release work. Older workers omit timeline data.

A held turn survives a terminal close and daemon restart. Release one at a
time when the previous turn finishes, including any delegated work and
questions. Cancelling the run visibly rejects outstanding held turns.
Show `You · queued` only until execution starts. While running, show work and pending receipt separately. On receipt update the same
message. Retain the text and show delivery failures.

## Questions and history

Offer a [reply preview](03-mainstage.md) for an eligible waiting question.
Otherwise a console dispatch to a waiting project explains the wait,
quotes up to 160 characters of the redacted question and offers `Space n` and
`answer <questionId> <text>`. Leave the question open and create no input.
Preserve any ignored reminder. Reconcile a completed worker before this
check. A routing proposal cannot answer on behalf of the user.

Group each run with the entries of its turn and the children linked by
parent ID. Collapse finished turns by default. Only the run selected
with Enter expands. A job has its own card and report. Keep older details
with the original turn, and preserve navigation and full text.

On the first successful start with turn history, record the time in the
[ownership transaction](01-runtime-and-control.md). Label a run
`Recorded by an earlier version` only if its positive start timestamp
precedes this boundary and it lacks structured activity on the run and
all attempts as well as supervision on the run. `activityAt` alone is a
timestamp. An equal or missing start time gets no label.

For a labeled run with `issue: "timeout"` and no recorded explicit hard
limit, explain that the 15-minute limit no longer applies. Never infer
the cause from a message, elapsed time or current settings.

## Sequential decisions

Request one independent decision per question, with the decision first
and concise context. For a known checklist retain the source item ID
and show review progress. Treat these as authoring instructions. The
terminal displays the actual text and never fabricates a total from
message counts. Follow-ups and additional context preserve existing
constraints unless the user explicitly changes them.

## Declared external waits

An architect can use the attempt-local `report_wait` tool independently
of assignment permissions. Start once with an enumerated reason and a
duration from 10 seconds to seven days. An optional check interval
describes the client's plan. End the wait explicitly. Neither operation
schedules a command, grants a new permission or changes the session key.
The worker directory holds a private, exclusive declaration and an end
marker. Old clients without this tool keep ordinary inactivity checks.
