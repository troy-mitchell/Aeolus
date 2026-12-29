# Local API and event delivery

The daemon serves HTTP on a private Unix socket at
`$AEOLUS_HOME/aeolusd.sock`. The default state directory is
`~/.local/state/aeolus`. Access to the socket allows a client to submit
project work. Keep the directory and socket private.

## Read state

| GET path | Response |
| --- | --- |
| `/v1/health` | Daemon availability and startup version |
| `/v1/environment` | On-demand local checks with stable IDs, levels, issue codes and suggested commands. No token, paths, endpoints or native command output. |
| `/v1/web/status` | Active listener, authentication mode and the public names of the client's files, or `enabled: false`. Local socket only. Never returns a token. |
| `/v1/quota?poll=1` | Shared automatic usage snapshot with per-adapter reset and retry times |
| `/v1/quota?architect=ID` | Refresh one enabled architect, including all its model groups |
| `/v1/quota?account=ID` | Refresh one configured executor account |
| `/v1/quota?platforms=1` | Read current platform health without running probes |
| `/v1/quota` | Refresh architect usage and [configured executor accounts](../guide/executor-routing.md) |
| `/v1/snapshot` | Current state and its event cursor |
| `/v1/subjects/:id/deletion` | What a [deletion](#delete-a-conversation) removes and keeps, and whether it is possible now |
| `/v1/directories?path=ABSOLUTE` | The folders in one directory, for [choosing a project](#choose-a-directory) |
| `/v1/live` | What each unanswered console message is doing. See [running console turns](#running-console-turns). |
| `/v1/runs/:id` | A single run |
| `/v1/runs/:id/activity` | Bounded activity tail of a visible architect run or delegated child |
| `/v1/events/stream` | Server-sent events after a cursor |

The health response contains `ok`, `version`, `commit`, and `dirty`. The daemon
captures this information at startup. Both `commit` and `dirty` are null
when Git metadata is unavailable.

A snapshot includes `throughSeq`, the pending `inbox`, exchanges, subjects,
inputs, runs, transcript entries, the latest 30 events, and the `mainstage`
availability flag. The optional `messageMarkerColor` is a six-digit
`#RRGGBB` value for the terminal reader margin. Missing or invalid values
use the default green. `delegationAvailable` is true when the delegation module
is enabled and the current `delegation.yaml` loads with at least one
assignment. It is false when the module is disabled, the file has no
assignment or fails to load. A metadata error or a non-regular file leaves
the rest of the snapshot usable. Availability is checked again on later
reads. Launch still validates the file and reports errors. A subject
carries `delegation: "off"` only
while its [switch](#conversation-settings) is off. The `architects` array lists enabled adapter IDs. Snapshot
runs omit the assignment policy. `deleted` lists the newest 200 deleted
conversations as `{id, at}`, oldest first, in local and browser snapshots.
Clients drop their drafts for these IDs. An archived subject is not in the
list. Its own list is [`archived`](#archive-and-restore). Treat all responses as private because they can include project text.

Local and browser snapshots say of each subject where it belongs and when
its user last wrote:

| Field | Meaning |
| --- | --- |
| `key` | The [canonical project directory](09-workspaces.md#resolve-a-target). An older daemon sends it to the terminal only. Use `cwd` when it is missing. |
| `general` | `true` for a conversation in [General](09-workspaces.md#general). Missing for all others. Check it before `key`, because each conversation there has a key of its own. |
| `last.at` | The user's latest message, answer or correction from any client or the console, in Unix milliseconds. Without one, the creation or the adoption. Model output, a settled turn and the release of a held message leave it unchanged. |
| `last.text` | How the latest completed top-level turn ended: one line of at most 160 characters without credentials. Missing before the first one. |

The daemon writes `last.text` when the turn settles, from the summary that
the architect gave for the console, or else from the first line of its reply.
For a turn of an older version it takes the first line of the stored reply.
The line is for lists only and enters no model request.

The optional `timeline` orders console and direct project requests by
submission time. Each turn contains indices into this same snapshot. An
`exchange` supplies the console prompt, `target` locates the project input,
`entries` holds visible messages in display order and `run` anchors at most
one current progress indicator. A direct request includes its input in
`entries`. Resolve indices again after each update and keep selections by
durable ID. A missing timeline selects the older console presentation.

When a correction starts, the previous turn can carry `previous` with
the run index and the index of its replacement segment in that run's
`interruptTimeline`. Show a retired card there and key the current card
by its new command ID. Keep the run and attempt IDs for operations.
Pending and refused interruptions leave the current card in place.

This view does not add transcript records or change the router's history.
Mirrors, held turns and live inputs resolve by identity. New console answers
use the existing optional exchange `inputId` to reference the project answer.
Older writers may omit that link. An unlinked answer stays beside its question
and never matches by text. No schema change or backfill is needed.

An exchange has `previewsRequest: true` when the console's note previews the
request that was sent. That is the case after an
[adoption](12-session-management.md), whose message can differ from the
request. The daemon sets it in the transaction of the dispatch. It is absent
from all other exchanges, from those of earlier versions and with an older
daemon. An older client ignores it, and an older daemon keeps it in the record.

Visible history imported with a subject can begin with an architect reply.
Group its consecutive messages within that subject before the first managed
run. It has no progress card or routing exchange. For older entries missing
IDs, the server supplies display addresses prefixed with `legacy:` for
folding and navigation only. These do not authorize inbox actions.

Browser snapshots and cursor updates expose the delegated job's bounded
`complexity` and predecessor ID (`recoveryOf`) when present. The browser
receives only `cause`, `unknownEffects` and the recovery action and change
indicator from `interruption`. Native continuation proofs, raw errors and
partial reports stay out of that object.

All quota responses can include `executorAccounts` with observations and
allowances and `executorPlatforms` with platform and model health. Each
section appears only when configured. Polling reads the daemon's executor
cache. A targeted refresh returns the full snapshot with other sources
read from cache. Unknown or combined targets are rejected before any lookup.
Manual refresh never forces a health probe.

A `waiting_quota` run includes `quotaWait.since` and an optional
`quotaWait.checkAt` in Unix milliseconds. A scheduled check cannot establish
availability. An optional `quotaWait.availability` distinguishes `unknown`
(preflight confirmation pending) and `setup` (check client setup) from
ordinary exhaustion. Older snapshots may omit this hint. On a delegated child, `quotaWait.selector` can be `pending`
while a program runs or `paused` until a requested retry. The child's
`executorTarget` and `executorDecision` describe the admitted choice.
See [executor routing](14-executor-routing.md). The UI event cursor is
independent of subject work positions and native delivery receipts.

## Running console turns

`GET /v1/live` returns `{ "turns": [...] }`, one record for each console
message without an answer. It is empty when nothing runs. The daemon offers
it when the snapshot has `features.live: ["turns"]`. The local socket and a
signed-in browser get the same response. An older daemon answers 404.

| Field | Meaning |
| --- | --- |
| `id` | The exchange ID in the snapshot |
| `phase` | `received`, `history`, `thinking`, `reading` or `dispatching` |
| `since` | When the daemon accepted the message, or found it again after a restart, in Unix milliseconds |
| `at` | When this record last changed |
| `seq` | Rises with each change of any record. Ignore a record with a lower number than the one on screen. |
| `text` | Optional. The end of the console model's thinking, at most 400 characters. |
| `tokens` | Optional. An estimate of the thinking tokens of one model request, when the provider gives only a count. |

`history` covers topic search and compaction. `thinking` is a request to the
console model. A correction or a second request returns to it. `reading`
loads a console skill or a report between two requests, so it is short.
`dispatching` applies the plan, including a check of a native session.

A phase appears at once. `text` and `tokens` change at most twice a second,
and the last words of a request still appear after its phase ended. They
stay until the next request of the turn reports something. A provider
without such data gives the phase and the times only.

**Privacy.** While a turn runs, the daemon shows the thinking of the console
model to its signed-in user. It keeps that thinking in memory and nowhere
else. It never enters the database, an event, a snapshot, the console
history, a later model request, a log or a file. The record goes away with
the answer, a failure, a cancellation, a daemon stop or the deletion of the
message. A turn that ran while a conversation was deleted is no longer
listed. Architects and executors have no part in this list.

The text is plain. Terminal sequences, control characters and characters
that nobody can see are left out. Known credentials are masked by the
[shared rules](01-runtime-and-control.md#credential-masks). The daemon
judges far more text than it shows. It holds back words that could still
become part of a credential, so the last word or the rest of a line can
arrive later. A credential without a known shape or label stays visible.

A change here creates no event. Clients poll this path while they show a
running console message, and never refresh the snapshot for it.

## Attention

Each [inbox item](12-session-management.md) carries its transcript entry
`id`, `source`, `subject`, `kind`, preview `text` and `at` in Unix
milliseconds. A console mirror shares the source entry ID. Read one
ordinary reply or failure by ID. A console report outside any turn, such
as a failed cleanup, has an entry without `run`. Only opening it reads it.
Questions, confirmations and uncertain work require their own resolution.
A snapshot, stream read or list query never acknowledges a message.
Schema 5 imports current waiting and uncertain runs and each subject's
latest failure where applicable.

A run has at most one ordinary unread notice. Its `source` is the run ID,
so the newest reply replaces an older one. While the turn is still open, a
[posted reply](16-architect-turns.md#native-background-commands) to a user
command can publish this notice. A background return with an empty command
list does not, unless it is a question asked while native work continues:
that question publishes an unread notice with its bare question and is
mirrored to the console. A reply that arrived before the question gives up
its notice to it. A reply that arrives after it does not replace its
notice while it is unread. When the question is answered, replaced or its
turn ends, its notice is withdrawn, even if the daemon missed the reply
that did so. The final report takes the notice over at settlement, even
when the last background return supplied it. When the user explicitly ends
a closed turn to send another message, its confirmed last report retains
the same treatment. A run without a report of its own, such as a cancelled
one, leaves the notice of its last unread reply in place. A question,
confirmation, review or failure of the run is never replaced by a live
reply and keeps its own resolution. Reading the notice of a posted reply
also counts at settlement. Do not reinterpret notices from earlier
versions.

A quiet architect step creates a readable `review` with source
`architect-step:<attempt>` and a distinct entry ID. It carries no
`questionId` or approval. Reading it dismisses the notice once. A new
step can publish another ID. The attempt retains its private warning
state when the terminal disconnects or the daemon restarts. The snapshot
projects this reminder only on the matching live top-level run as
`quietReview` with its ID, subject, attempt, text and timestamp. The
durable read address remains valid. The inbox excludes these reminders,
including records written by older daemons. Do not suppress other items
on the same subject or classify a notice by its wording.

A supporting daemon advertises `ignore` and `restore` in `features.inbox`.
The snapshot includes ignored decisions with `muted: true` and omits the
private decision payload. Use the exact item ID and, when present, its
`questionId`. Neither endpoint accepts answer text, choices or permission
fields. Each successful command returns `itemId`. Muting and restoring
also return the event cursor `throughSeq`. A snapshot at or beyond that
cursor can already include a later change by another client. Retry with
the same request ID and identical bytes. A new operation needs a new ID.
Clients refresh on `inbox.ignored`, `inbox.restored`, `inbox.updated` and
`inbox.removed`.

For a question, send the displayed `questionId` along with the answer.
Choices refer to the original stored labels. The inbox endpoint requires
`decision` set to `approve` or `decline` with the confirmation's question
ID. Declining an ordinary console question closes it. Cancelling a run
uses the run control endpoint. A model cannot submit a decision.

A console proposal that would send ordinary input to a waiting project
produces an addressed [reply preview or status](03-mainstage.md). It creates no `inputId`. Direct subject input still follows the
normal delivery checks.

A [report of client closure](12-session-management.md#discover-and-adopt)
arrives as a new console exchange. The daemon rechecks the selected
session before claiming the pending request. A successful claim retires
the corresponding inbox items for all clients.

## Follow changes

1. Read a snapshot and render it. Save its `throughSeq`.
   A snapshot has every change up to that number and can already have a
   newer one.
2. Connect to the event stream with that value in `Last-Event-ID`. Omitting
   the header starts at zero. The daemon rejects negative, unsafe, or
   future sequence numbers with HTTP 400.
3. Each event has a sequence ID and a JSON record containing `seq`,
   `topic`, `entity`, and `at`. Use it to refresh affected state. Skip
   records already reflected in the view.
4. Reconnect from the last applied cursor. Fetch a fresh snapshot if the
   cursor is invalid or the client lost its local state.

Events describe changes. The recent list in a snapshot is only a preview.
Starting the stream from the snapshot cursor recovers changes that occurred
between the two requests.

When the console starts processing a queued exchange, it commits the
`running` status and an `exchange.started` event together before inference.
The entity is the exchange ID. A client can observe that change even when
there are no active project runs. The next snapshot may already contain
the answer. Always render the snapshot's current status.

See [architect turns](16-architect-turns.md#delivery-while-running) for
how native delivery evidence differs from a command receipt.

## Submit commands

Send a JSON object with a unique `requestId` of 1 to 256 characters.
The `ms:` prefix is reserved. Replace `:id` with the relevant subject or run
ID. The table lists additional body fields.

| POST path | Fields |
| --- | --- |
| `/v1/mainstage/send` | `text` |
| `/v1/preferences` | One value from the [preferences](#preferences) |
| `/v1/projects/create` | Initial `text`, either an absolute `cwd` or `general: true`, and optional `title`, `profile` and `level`. See [explicit project creation](#explicit-project-creation). |
| `/v1/projects/directory` | `parent` and `name` of a new folder. See [choose a directory](#choose-a-directory). |
| `/v1/inbox/:id/read` | None |
| `/v1/inbox/:id/ignore` | The displayed `questionId` if present. Mark ordinary messages read or mute the individual reminder. |
| `/v1/inbox/:id/restore` | The displayed `questionId` if present. Restore one muted reminder. |
| `/v1/inbox/:id/answer` | `questionId` and one of `text`, `choices` (zero-based indices), or `decision` for a console prompt |
| `/v1/subjects/:id/send` | `text`, optionally `mode` with `expectedRun` and `expectedAttempt`. Only `endAndSend` can omit `text`. |
| `/v1/subjects/:id/rotate` | None |
| `/v1/subjects/:id/rename` | `title`, or `automatic` set to `true`. See [rename a conversation](#rename-a-conversation). |
| `/v1/subjects/:id/configure` | One delegation or appearance change. See [conversation settings](#conversation-settings). |
| `/v1/subjects/:id/archive`, `/v1/subjects/:id/restore` | Optional `stamp`. See [archive and restore](#archive-and-restore). |
| `/v1/subjects/:id/delete` | `stamp` from the preview. See [delete a conversation](#delete-a-conversation). |
| `/v1/runs/:id/answer` | `questionId` and either `text` or `choices` (zero-based indices) |
| `/v1/runs/:id/cancel` | `expectedAttempt` (null before launch) and `expectedStatus` from the displayed run |
| `/v1/runs/:id/resolve` | `confirmStopped` set to `true` after [manual verification](01-runtime-and-control.md#recovery) |

A stop checks the supplied attempt and status in the cancellation transaction,
before touching a child or a queued turn. A stale view gets HTTP 409. Older
callers can omit these guards. An older daemon may ignore them, so upgrade
the daemon together with clients to protect stops across clients.

Omit `mode` for an ordinary message. The snapshot advertises explicit
modes in `features.send` and a conditional stop on the run. All require the displayed top-level running
project and its exact run and attempt IDs. Reject stale or cancelling
attempts and unsupported modes with HTTP 409. Console proposals cannot
supply these fields.

A message can arrive before the worker of a new turn has opened its input
channel. It stays `sending` until then and is written once. It becomes
`rejected` if the turn ends first, or if the channel is still missing 1.5
seconds after the native client was found running.

- `interrupt` requires `run.canInterrupt`. Record `actor` and `at` in Unix
  milliseconds on the input. The correction has its own delivery receipt.
  The earlier command's `interrupted` receipt confirms consumption before
  the stop. It makes no claim about the correction.
- `stopAndSend` requires an advertised queue and `run.canStopAndSend`
  after input closes. Check ownership, delivery and the
  [worker's stop proof](16-architect-turns.md#delivery-while-running)
  before holding the correction at the front of the queue. Return
  `delivery: "held"`. Show `stoppingForInput` while waiting. The worker
  signal, proof and held ID remain private. A late decision keeps the
  correction held until the run settles. Never promote on an uncertain exit.
- `endAndSend` requires an advertised queue and `run.canEndAndSend`. It
  cancels the closed attempt with its background work, so ask for an
  explicit confirmation and prefer `stopAndSend` when both are offered.
  With `text`, hold the message at the front of the queue. Without it,
  release the oldest held turn and return its `inputId`. An empty request
  with nothing held fails with HTTP 409. The receipt has
  `delivery: "held"`. Show `endingForInput` while waiting. See the
  [settlement rules](16-architect-turns.md#ending-a-closed-turn).
- `queue` returns `delivery: "held"`. An input in state `held` has no
  worker attempt. Promotion changes it to `released` and links it to its
  new run. Follow the new run for execution. Cancellation changes held
  inputs to `rejected` and preserves their text.
- A pending answer uses the answer ID as the snapshot entry ID with
  `pendingAnswer: true`. The durable entry keeps the ID on settlement.
  When available, `answerTo` identifies the question entry in the same
  subject and run. A receipt or failure replaces the pending display in
  place even when a later correction arrived first.

HTTP 202 returns a command receipt. Follow the run or exchange to learn
its outcome. If the response is lost, retry the same URL and exact JSON
body, including whitespace and field order. The daemon stores the receipt
with a hash of the URL and raw body. A conflicting reuse of a request ID or
an invalid command returns HTTP 409. A client of the browser listener can also
learn from its next snapshot [what became of a command](#ask-for-receipts).

The administrative endpoint `POST /v1/daemon/stop` bypasses command receipts
and asks the daemon to exit. It acknowledges shutdown with `stopping`,
`pid` and the Linux process start time `birth` when available. The CLI
checks this identity before starting a replacement. For older daemons
it waits for the socket to disappear. Detached work can survive the daemon.

A queued serial child or a child awaiting route admission can carry
`slotWait`. The value `capacity` means a worker limit is full and
`account` means the selected account is occupied. The dispatcher
recomputes this display hint on each pass. Older snapshots omit it.
Clients should keep using the actual status for actions.

## Conversation settings

Conversations no longer have an icon. The daemon does not list `appearance`
in `features.subjects`, so a v0.1.7 client hides its setting and goes on
drawing what is stored. For those clients alone the endpoint still accepts
`{"requestId":"...","appearance":{"icon":"mountain","color":"azure"}}`.
Send one or both keys. Omit a key to preserve it, or set it to `null` to
restore the automatic choice. The daemon accepts only the [fixed names](../../src/core/appearance.ts)
and rejects empty patches, unknown fields and mixed settings. This command
works with delegation disabled. It has the same receipt, replay and change
event semantics as the switch below. It never changes a running attempt.

A subject that got them from v0.1.7 carries an optional `titleIcon` and
optional `appearance.icon` and `appearance.color` overrides. Only known names
appear in snapshots. The current clients ignore all of them. The daemon adds
no `titleIcon` of its own.

When `features.subjects` includes `configure`, post
`{"requestId":"...","delegation":"off"}` to `/v1/subjects/:id/configure`
to turn delegation off for that conversation, and `"inherit"` to follow
`delegation.yaml` again. A switch request may contain only `requestId` and
`delegation`. Any other field or value returns HTTP 409 with
`Unknown conversation setting`. The subject must exist and be attached.
A disabled delegation module returns `Delegation module disabled or
unavailable`. The receipt includes `subjectId` and the `throughSeq` at
which the value took effect. Replaying a request returns its original
receipt, even if another client has since changed the setting.

Repeating the current value succeeds without a change. A change stores the
subject and publishes one `subject.configured` event with the subject ID.
The setting is stored whatever is running and applies from the next
architect attempt. A running attempt declines new assignments through its
tool. Turning it off withdraws jobs that never launched in the same
transaction and publishes `delegation.withdrawn` with each job ID. A
proposal refused at collection publishes `delegation.withheld` with the run
ID when the run continues itself, or `delegation.progress_review` when a
batch review is corrected. See the [execution policy](06-execution-policy.md#conversation-switch).

## Rename a conversation

When `features.subjects` includes `rename`, post one of these bodies to
`/v1/subjects/:id/rename`. The command needs no console module and works while
a turn is running. It starts no work and changes nothing for the architect.

- `{"requestId":"...","title":"Parser notes"}` gives the conversation a name.
  The daemon removes blanks around it and accepts 1 to 80 characters on one
  line, counted in UTF-16 code units, without control or invisible formatting
  characters and without anything that looks like a credential. This name
  stays until somebody changes it. An automatic result that arrives later is
  dropped.
- `{"requestId":"...","automatic":true}` gives the name back to
  [automatic naming](12-session-management.md#naming). The current name stays
  until a new one arrives, after the next answer if there is none yet. If a
  request for a name is already running, the command changes nothing. Without
  the console module or a fast model no new name arrives. The daemon keeps the
  wish and follows it when they are available again.

`naming` on a subject in local and browser snapshots is `manual` for a name
that the user gave. Only then offer the way back to an automatic name. Any
other value belongs to automatic naming, and it is missing for a conversation
from before that. A change to or from `manual` always publishes an event. The
other values can change without one. An older daemon sends the field only in
local snapshots.

The receipt has `subjectId` and `throughSeq`. A new name publishes one
`subject.renamed` event, also when it is automatic. Giving the name back
publishes `subject.configured` if it changes anything. Any other field, both
fields or neither, an invalid name, and an unknown, deleted or
[archived](#archive-and-restore) conversation or one that is being deleted get
HTTP 409 with a sentence for the user, and nothing changes.

A new name from the user makes an open confirmation or a console message that
is being assigned to this conversation stale, because both referred to the
former name. The user is asked to review it or to send it again. An older
daemon does not list `rename` and answers HTTP 404.

## Preferences

A preference is a choice of the user that every client of the daemon shares.
When `features.preferences` includes `usage`, local and browser snapshots
carry `preferences: {"usage": "overview"}`. The value is `overview` or
`compact` and names the [layout of the usage](17-native-client.md#interaction).
It is `overview` until somebody chooses.

Post `{"requestId":"...","usage":"compact"}` to `/v1/preferences` to change
it. Any other field or value returns HTTP 409 with `Unknown preference`. The
receipt has the `throughSeq` at which the value took effect. A change
publishes one `preferences.changed` event with the name of the preference.
Repeating the current value succeeds without an event, and replaying a request
returns its original receipt and changes nothing.

An older daemon sends neither field. A client then keeps the choice to itself
and posts nothing. The terminal has one layout and ignores the value.

## Delete a conversation

When `features.subjects` includes `delete`, read
`GET /v1/subjects/:id/deletion` and show it as the confirmation. The daemon
answers from its records and starts no client. It runs Git only to check
managed worktrees.

| Field | Meaning |
| --- | --- |
| `subjectId`, `title`, `cwd` | The conversation |
| `blocked` | `active`, `uncertain`, `rotating` or `busy`. Missing when a deletion is possible. |
| `waiting` | Messages, questions and quota waits that will be discarded |
| `sessions` | Native sessions of all generations: `created` by Aeolus, `adopted` from outside, and `unsupported` when the client offers no deletion. `client` is the current client. `clients` repeats the three counts for each client. |
| `worktrees` | `path` and `branch` of each managed worktree that stays, because it has unmerged commits or local files |
| `stamp` | Identifies everything above and the state of the conversation |

Post `{"requestId":"...","stamp":"..."}` to `/v1/subjects/:id/delete` to
confirm. Add `"adopted":true` to delete the adopted native sessions too. They
stay without it. The body may contain only these fields. The receipt has `subjectId`
and the `throughSeq` of the `subject.deleted` event. That event carries the
subject ID.

- A changed conversation gets HTTP 409 and nothing is deleted. Read the
  preview again. New messages, results, a new name, another native session or
  new work in a worktree change the stamp.
- A blocked conversation gets HTTP 409 with the reason. The daemon never
  stops work for a deletion.
- The console and an unknown conversation are refused. A
  hidden or [archived](12-session-management.md#archive) one can be deleted
  without a restore.
- A conversation that is already deleted returns the same success, whatever
  the stamp. This covers a retry, a lost response and a second client. A later
  `adopted` has no effect.

The rows are gone when the receipt arrives. Files, worktrees and native
sessions follow. A console notice names what could not be removed. See
[archive and delete](12-session-management.md#archive-and-delete).

## Archive and restore

When `features.subjects` includes `archive` and `restore`, local and browser
snapshots list all hidden conversations in `archived`, oldest first:

| Field | Meaning |
| --- | --- |
| `id`, `title`, `cwd`, `key`, `general` | The conversation, with the same meaning as for a [subject](#read-state). It is missing in `subjects`, and its runs, entries and inbox items are missing too. |
| `titleIcon`, `appearance` | Optional names for v0.1.7 clients, filtered as for a visible subject |
| `at` | When it was hidden, in Unix milliseconds |
| `reason` | `age` for the daily limit, `user` for a request. Missing for a conversation that was hidden before the archive existed. |
| `lastActivity` | Its last message or run, its creation or its last restore. `0` when nothing recorded a time. |
| `unread` | The number of unread results. Missing when there are none. |

`archiveAfterDays` in both snapshots is the
[limit](02-capability-hub.md#top-level-json-fields) in days, or `0` without the timer. A client only
shows it. An older daemon sends none of these fields.

Post `{"requestId":"..."}` to `/v1/subjects/:id/archive` or
`/v1/subjects/:id/restore`. No other field is allowed except `stamp` from a
[deletion preview](#delete-a-conversation). With it, a conversation that
changed since is refused. The receipt has `subjectId` and the `throughSeq`
of `subject.archived` or `subject.restored`.

- HTTP 409 with a sentence for the user refuses an archive while the
  conversation has [work or a decision](12-session-management.md#archive).
- A conversation that already is in the requested state returns success and
  stays unchanged. This covers a retry, a lost response and a second client.
- The console, an unknown and a deleted conversation are refused.
- Every other command to an archived conversation is refused until a restore.

## Batch job controls

When `features.jobs` is present, use the parent's `group.jobs` order
and match both parent and subject. Each child has its own `member`,
optional isolation summary, dependencies, blocking reason and review
state. Treat all identifiers as opaque. A returned report can wait behind
an active review. A group may still be executing while one member waits
for capacity. No action should infer a target from list position.

For a child cancellation send `POST /v1/runs/:id/cancel` with the displayed
`expectedParent`, `expectedStatus`, `expectedAttempt` (null before launch)
and `expectedRevision` (initially zero). To add a correction before the
first start, require `canAmend` and post these guards and `text` to
`/v1/runs/:id/amend`. Limit the addition to 2,000 characters. Keep the
command ID stable for transport retries. A launch or concurrent amendment
invalidates the old selection. For a running job with `canDirectJob`, use
the subject redirect with both parent and child attempt IDs. A generic
redirect target is absent when several workers are running. The normal
parent cancellation drains the whole group.

## Run diagnostics

A queued run in a snapshot lists the IDs of current conflicting writers in
`blockedBy`. An empty list means there is no workspace conflict in that
snapshot. Resolve each ID against `runs` and then `subjects` to locate the
owner. `blockedReason` distinguishes a native session, uncertain process or
exclusive workspace. An uncertain writer retains its reservation until
reconciled. A subject's optional `workspacePeers` counts other active
conversations with overlapping keys. Omit it at zero. It grants no access
to their transcripts and does not block a launch.

Parents with delegated work may include `parallel`. It counts `running`
workers, `uncertain` reservations, `queued` jobs, `quota` waits, pending
or active batch `reviews` and `total` assignments for this run. `peak`
is the largest observed number of running workers at admission or in
the current view. It can be absent on older history. Counts exclude the
architect. `limits` lists the global, overlapping project and per-account
ceilings. A ceiling is shared with other eligible jobs.

`consecutiveSerial` counts serial proposals since the last batch on
the parent. `serialReason` is the latest stated constraint when known.
A queued child blocked by a named claim can include `resourceHolders`.
Each item identifies the resource and the visible holder's job ID.
Names are limited to the same subject. These fields are observational.
Admission and cancellation still check the current stored records.

`activityAt` is a Unix timestamp in milliseconds for the latest observed
attempt start, tool progress, sampled executor output, or result. Repeated
tool names can advance it. Silence alone cannot prove a process has stopped.
Older records may lack this field.

The snapshot may set `earlierVersion: true` on a run with a positive
`started` timestamp before the [first start](01-runtime-and-control.md)
and no structured activity or supervision. Any recorded attempt activity
excludes the run. This display hint does not change stored run state.
An explicit architect hard limit appears as `timeoutMs` in milliseconds.
For a supervised child use `supervision.hardLimitMs`.

An architect or delegated child reporting [activity](15-execution-supervision.md#activity-evidence)
also carries `activity`. It contains the current operation with its tool,
label and start, the number of open operations, `lastActivityAt`,
`lastProgressAt`, completed and failed tool counts, `retry` as `retrying`
or `recovered` and `gap` when evidence is incomplete. Times are Unix
milliseconds. Activity updates emit `run.activity` at most once per second.
The final update of an attempt includes every remaining record.

An architect can report `activity.subagents.items` with a stable `slot`,
`status` (running, completed, stopped, failed or unknown), `at` in Unix
milliseconds and optional `role`, `step`, `tools`, `tokens`, `previousSession`
and `resumed`. The marker `previousSession: true` identifies an unfinished
child reported on session restore. It requires `status: "unknown"` and
excludes `step`, `tools`, `tokens` and `resumed`. A confirmed continuation
replaces the row in the same slot with `resumed: true` and drops the
marker. Never infer it from an unknown status or absent counters.
Each total is the last observation for that child's current native
counter. Missing values are
unknown. Never add these to parent usage. The optional `truncated` flag
indicates that the adapter observed more than 64 children during the attempt.
An agent tool operation on the parent uses the safe label `Subagent`.
Child updates leave any concurrent parent request and usage sample open.
Optional `title`, `action`, `summary` and `progress` fields are display
hints. Summary and progress have their own `text` and millisecond `at`.
A later token count does not refresh their age. `activity.latest` is the
most recent public milestone. The activity endpoint returns up to 40
`notes` with the same attempt, sequence and clock as the tool tail.
`notesTruncated` indicates omitted milestones. Clients can merge by
sequence without sending those display records to the model.

The optional `architect` field identifies the adapter for the latest
attempt on a parent run and the producing adapter on a reply or console
mirror. The stored role and project title remain unchanged.

For an active parent, `reviewing` distinguishes a specific executor review
from a continuation with an earlier report. With delegation off, `takeover`
can report `finishing` (see `parallel.running`), `pending`, `review` or
`resumed`. These computed hints never change queue or dispatch decisions.

The activity endpoint returns the attempt ID, a matching executor session
ID when available, the counters and up to 40 display records. Each record
has a sequence number, a time, a kind and optionally a tool, a label
derived from the tool name or a [command summary](16-architect-turns.md#activity-and-time)
of an architect, an outcome or an error class. It never contains output,
prompts or other arguments. Runs of a detached subject return 404.

An active architect can also supply `activity.backgroundCommands`. This
optional count describes [native commands](16-architect-turns.md#native-background-commands)
with a confirmed launch and no matching end. It is independent of the
foreground tool count and the ability to accept input.

Optional `interimReply` describes the latest public reply of the matching
active attempt: the attempt, a display ID, its arrival in Unix milliseconds
and a truncation flag. Once the reply is an entry of the conversation, the
snapshot omits its text, so no client shows it twice. The remaining fields
still tell that the turn continues after a reply. A reply that cannot be
posted keeps at most 32,768 UTF-16 code units of `text`. Render that text
as a preview. Old workers may omit the field. Old readers can ignore it.

Entries keep the order in which the daemon stored them. The snapshot moves
an architect reply that was stored late to its arrival time within its run.
The stored `at` never changes.

A complete `interimReply` or `interruptTimeline.preview` may carry an
opaque `readId`. After displaying the full reply under the ordinary coverage
rules, send `POST /v1/inbox/{readId}/read`. Acknowledgement adds `read: true`
to the live reply and emits `run.preview_read` for the run. A later
reply can replace it before the receipt arrives. A posted reply uses the
same ID for its entry, its console mirror and its notice. A background
return has no notice, so its `readId` lets a client report it as read in
case it turns out to be the final report. An open question asked during
native work is the exception: it has a notice, and its entry becomes the
waiting question at settlement under the same ID. A later reply can take
the place of `interimReply` while that question stays open; its entry and
notice remain. An exact match on attempt, reply position and full text
keeps the ID at settlement, so a late read can acknowledge the same
transcript entry. A different reply gets its own ID. No preview creates an
inbox item, and no live reply resolves a decision. Skip truncated previews
and previews without a read address.

## Discussion before a decision

A project question accepting text and its console preview advertise
`replyOptions`. On the existing answer endpoint, `mode` may be `clarify`
or `supplement` with text, or with explicit approval of the preview.
Validate the recipient again on delivery. Preserve the exact user entry.
Include the non-approval instruction in the architect packet and work
history so that a handoff retains the intent. Preserve it across quota
waits. On success reissue the original form at a fresh address, even if
the architect returned a new question or requested delegation. A prior
address cannot decide the reissued question. Existing rejection and
unknown-delivery handling still apply. See the
[database guard](../guide/maintenance.md#database-versions-and-downgrades).

## Explicit project creation

A direct client can POST to `/v1/projects/create` with a request ID, absolute
`cwd`, initial `text` and optional `title`, `profile` and `level`. When
`features.projects` includes `general`, it can send `general: true` instead of
`cwd` for a conversation without a project. Both or neither are refused. The
daemon chooses the folder, see [General](09-workspaces.md#general). The path of
the General directory as `cwd` means the same. The snapshot
lists enabled profiles with their configured models and supported levels.
A level preference applies to this subject on that adapter only. An older
daemon ignores this optional preference and uses its configured effort.
The subject's `model` in the snapshot reflects the launch selection
while an architect is running or its exit is uncertain. An idle enabled
architect shows its configured model for the next turn. Producing a
snapshot cannot change the stored selection or session identity.
Send routes still reject changes to bindings.

The receipt includes `subjectId`, `runId` and the commit cursor `throughSeq`.
A snapshot before this cursor cannot establish removal. The original cursor
survives retries, including after restart. For an older receipt without a
cursor, read a fresh snapshot after creation.

## Choose a directory

When `features.projects` includes `directories`, a client can offer the
folders of the computer that runs the daemon. Both routes need the same
sign-in as the snapshot. They show folder names only, never files.

`GET /v1/directories?path=ABSOLUTE` lists one directory. `~` and `~/x` are
accepted, and without a `path` it is the home directory.

| Field | Meaning |
| --- | --- |
| `path` | The canonical directory. Send it as `cwd` to choose it. |
| `parent` | The directory above. Missing at `/`. |
| `folders` | Names in natural order, at most 500. A link counts if it leads to a folder. Hidden folders and the state and configuration directories of Aeolus are left out. |
| `truncated` | `true` if there are more, or if the search ended after 50,000 names or two seconds. |

POST `{"requestId":"...","parent":"/absolute/path","name":"new"}` to
`/v1/projects/directory` to create one folder. The receipt has its `path`. A
name has 1 to 100 characters, no slash, no control character and no leading
dot. An existing name is refused. A repeated request returns the first
receipt and creates nothing.

A directory that is missing, unreadable or reserved for Aeolus gets HTTP 409
with a sentence for the user, and an unknown query gets HTTP 400. An older
daemon answers both routes with HTTP 404.

## Browser transport

The optional IPv4 HTTP listener accepts the configured Host, a same-origin
browser and a bearer token. Mutations also require Origin and JSON. The
listener excludes daemon stop, raw run records, metrics and Unix event
streams. The public resources are the files of the browser client, read once
at startup, and the repository license. In a checkout without a browser client
every other page request returns 503 with instructions, and the API works as
usual. Only the Unix socket exposes full snapshots.

The browser-only `/v1/web/devices` endpoint is disabled in temporary
network-trust mode. With token authentication, GET lists grant IDs,
creation times, absolute expiration times (Unix milliseconds) and
whether each grant belongs to this browser. A remembered browser sees
only itself. POST with `{"action":"remember"}` requires the primary
token and issues a 30-day proof and a host-only HttpOnly SameSite=Strict
cookie scoped to `/v1`. A device sends the proof as its bearer alongside
the cookie. POST with `{"action":"revoke","id":"…"}` revokes the caller's
grant or, for the primary token, a selected grant. The listener owns
these operations. Keep credentials out of URLs and command receipts.

An authenticated WebSocket at `/events` accepts the token as its first
frame and sends the latest sequence number on changes and heartbeats.
Remembered browsers use `/v1/events` with their cookie and send their
proof in the first frame. Recheck expiration and revocation before
notifying connected clients. Close rejected sessions with code 4001.
Clients fetch `/v1/snapshot` on connect. With `?since=REVISION` they can
apply array replacements to that revision only. Expired revisions and
restarts return full state. Reconnects never resubmit a command.
Browsers that advertise gzip can receive compressed interface files and
snapshots. The listener shares the current encoded full revision in memory
and sends `Cache-Control: no-store`. Only a script or style whose name contains
the hash of its content may stay in a cache. Authentication precedes revision
lookup.

With `X-Aeolus-Text-Refs: 1`, a full snapshot can set `entryTextRefs: 1`.
A numeric value in entry `text`, run `text` or `result`, or exchange
`text` or `answer` then indexes an entry with identical literal text in
that response. Resolve these references before rendering or applying any
later patch. They cannot cross snapshots, nest or identify a conversation.
Deltas and clients without the header keep the original string format.

### Ask for receipts

A client can miss the answer to a command, or get a snapshot with its message
before that answer. It names such commands in `X-Aeolus-Requests` when it reads
`/v1/snapshot`, as their request IDs separated by commas. The answer then has
`receipts` beside `revision`, with the recorded receipt under each ID:

```json
{ "receipts": { "example-1": { "exchangeId": "..." } }, "revision": "..." }
```

- The receipts belong to the state in the same answer. That state includes the
  effect of each command, also in a delta, without a change and from the shared
  body of a revision. They are no part of the state or of its revision, and no
  other reader gets them.
- An ID without a receipt has not been recorded so far. The command was refused,
  has not arrived or never will. Reading changes nothing and repeats nothing.
- The receipts of a [deleted conversation](#delete-a-conversation) are gone.
- The listener reads the first 32 IDs of up to 64 letters, digits, hyphens and
  underscores. It ignores any other value. Without a valid one the answer has no
  `receipts`.
- An older daemon ignores the header, so its answer has no `receipts` either.
  Take that for "unknown" and never for "not recorded".

The fields of a receipt find the message in `entries`: `exchangeId` is the `run`
of a console message, `inputId` that of a message to a running turn, `itemId`
the `id` of the entry itself. A message that starts a turn has only its `runId`.
The answer to a question of a turn is the entry whose `answerTo` is the ID of
that question. Never compare texts, because two clients can send the same words.

A browser renders the same [timeline](#read-state) as the terminal. Keep
the prompt, replies and progress together across paging. Use entry IDs
for links and retain fold choices in the current client only. Skip
automatic read receipts for excerpts, mismatched mirrors and decisions.
A receipt follows the [terminal's coverage](05-tui.md#interaction) from
heading to end. Browsers animate jumps, so a row counts only after 300 ms
on screen. Opening an inbox item acknowledges that reply or informational
failure after the same interval. Other links to it still require coverage,
and coverage alone never reads a failure. A console reply counts for a
finished direct, managed or clarifying exchange with the same answer. A
write without an answer goes again after 1, 2 and 4 seconds on screen.
After a refusal, or after the third try, it waits for another display or
visit.
A browser drawer or modal prevents a receipt from the covered transcript.
Start a new visibility interval after closing it and keep the coverage
reached before it. Keep notification and execution counts independent,
including for a shared working directory.
The activity panel follows the same attempt identity and public summaries
as the inline cards. A replaced attempt retires its open details.
A project view filters by subject ID. An
interrupt on a delegated run requires the current direction target and both
attempt IDs. A browser hides unavailable send modes and checks the question
identity again on submission. A received command is distinct from delivery
to a native client.
