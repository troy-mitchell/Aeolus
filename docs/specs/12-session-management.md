# Managed conversations and the inbox

A **subject** is a project conversation managed by Aeolus. Its title is
editable. Its identity survives a rename, native rotation and architect
handoff. A **native session** belongs to one client. Several sessions in the
same directory can have completely different histories. A **tab** is a
view owned by one terminal. Closing a tab changes no durable state.

## Attention and activity

Use one durable inbox, shared by all clients. The event stream tells a
client to reload. Advancing that stream cannot acknowledge an item.
Commit an item with its source, carry a stable message reference and
expose only pending items in the snapshot.

| Item | Producer | Leaves the inbox when |
| --- | --- | --- |
| Unread | A final console answer or top-level architect result | The user opens or acknowledges the linked reply, or a foreground reader displays the reply from start to end with a pause at the end |
| Question | The console or architect needs a response | The intended recipient accepts the answer or the request ends |
| Confirmation | A proposed change needs permission | The user accepts, declines or the proposal becomes stale |
| Review | A failure, prolonged quiet or an ambiguous outcome | An informational failure is read, progress resumes checks, the job settles or uncertain delivery is reconciled |

Keep one item per reply even when it appears in two transcripts. Preserve
the replies of several runs in one subject. Within a run, a newer reply
replaces the item of an older one.
Progress, tool events, dispatch receipts and delegated child reports belong
in activity. On upgrade preserve outstanding decisions without flooding the
inbox with old successes.

An architect can return many updates between commands. Keep background
updates in history without individual notices. An answer to a user command
is eligible when it arrives, and the final report replaces it. Reading the
complete public reply while the client is still running also counts if
the same reply settles unchanged. A correction, another answer with the
same words or a request for approval remains independent.

Use `requiresResolution` for safety reviews. These reviews, questions
and confirmations count as decisions. Show a quiet architect reminder
with its active attempt under Running. Other informational reviews and
ordinary replies count as unread even during subsequent work on the
same subject. Ignored decisions retain their original ID,
revision, private action and answer address. Store only the optional
`muted` flag on the item. Only a literal JSON `true` hides it. A new ID
starts visible. Retirement also invalidates dependent send previews,
including ignored previews. On restart, link a legacy paused review to
its transcript only if the same child attempt is still paused. Preserve
its ID. Retire stale reviews when the attempt has ended.

- `Space e` groups managed conversations and shows attention counts.
- `Space n` lists individual items, including console items. Opening the
  list leaves them pending. Open a result at its source or respond to the
  selected question. Reading a question cannot answer it.
- `Space f` shows activity. `Space b d` only unpins a tab.
- `i` in either list acts on one item. A subject with several items first
  opens its filtered list. Use `g` in the inbox to reopen ignored decisions.
- A console inbox query omits muted reminders and cannot clear items.
  Ignoring a selection cannot authorize an implicit session switch.

## Questions and confirmations

A question has a stable identity, issuer, prompt and reply address. A
response carries the question identity. Support text, one choice, several
choices and optional custom text. Keep older plain architect questions
valid. Bound prompts and options. Validate selections against the stored
question. Show the full prompt before accepting a decision.

Bind console clarifications to their source exchange. Preserve the
[directory answer checks](03-mainstage.md#routing-rules). An architect
answer belongs to the waiting run. Keep existing explicit commands and
restore the same question on rejected delivery. Do not hold a worker,
workspace or model request open while awaiting input. Other subjects and
independent console exchanges can continue.

The fast model can **propose** a target for natural language. Never let
model text supply approval, change the response or fabricate a target.
Use an explicit, addressed user decision for sensitive actions. Recheck the
target, available choices and current state inside the commit. Duplicate
submission, stale prompts, restart and two competing clients must have at
most one effect. Dismissing a view leaves the decision pending.

## Discover and adopt

Discovery begins only with a console request for an existing conversation
in an explicitly named project. Check the literal directory against the
request, canonicalize it, then ask the enabled adapter for a bounded list.
Never enumerate native histories at startup, on a timer, while routing
ordinary work or on opening a panel. Exclude child and archived sessions.
Keep unbound candidates outside the subject catalog.

An exact match to a visible subject's current resumable binding links
the console to that subject. Check the adapter, native ID, profile,
directory and workspace. A directory alone cannot identify a session.
Keep hidden, retiring, parked and rotated bindings reserved. Never
offer a bound session for adoption. The same holds for a session whose
[deletion](#native-sessions) is pending or failed.

If several sessions match, present one menu that distinguishes managed
conversations from external candidates. Recheck the selected binding
before saving the link, including after a restart. A stale choice cannot
select a replacement. Linking sets the focus for follow-ups even in a
fresh console. It imports no messages, creates no subject or run and
never sends the lookup to the architect.

Show the directory, architect and distinguishing information. Include
open sessions and mark a busy client separately from an idle one. Show
the terminal or tmux pane when it can be identified. Recheck its location
if the client is still open. Keep these details local to the search.
A user can review an open session and close the other client before
confirming. Aeolus never closes it for them.

With one pending selection, the fast model can interpret a follow-up
without receiving the native identifier. Retain the lookup exchange ID
separately from the work request. Asking again about availability leaves
the selection and any saved work intact. Reject a replay of the original
lookup as project work even if inference proposes it.

Bind new work to its console exchange ID. Replacing the request invalidates
its previous approval prompt. Keep the latest request in the inbox across
restarts and console compaction. Remind the user to close the client.
Never poll, interrupt the client or start a worker while waiting.

When the user reports closing that client, recheck the selected ID,
profile, workspace, ownership and activity. Resolve which work to send
before opening the native history.

- A new project question or instruction in the same message takes
  precedence. Validate a unique literal excerpt, excluding the closure
  report. If the excerpt is missing, rewritten or ambiguous, ask for a
  separate request. Never fall back to older work on a failed extraction.
- A closure report alone can release the saved request. A single pending
  project question can supply it when the model links that question to
  the selection. Claim both notices together only when using that question.
- An availability question or a reply with no work leaves the selection
  available for review.

If the client is still open, keep the request pending. Store an excerpt
as a half-open range of UTF-16 code units in its original exchange.
Previews, retries and dispatch use that same range. An absent range
denotes the whole request, including on older records. A competing
reply, decline or invalidation prevents delivery.

A client may append records on exit. A fresh report of closure can
accept growth of the same file. A replacement, truncation or revision
change without growth requires review. Older previews lack a file
fingerprint and depend on the verified native identity and update time.
A revision change on the original manual confirmation still requires
fresh review. Local metadata cannot prove the absence of an external
writer on another host.

Create one subject bound to the original native ID. With a request,
enqueue the original user text in the same transaction. Never send the
closure report as the task. Show a short preview of the sent request
separately from the subject title. The console's note carries it. Mark the
exchange with `previewsRequest`, so that every client keeps this note beside
the progress of the turn. Manual confirmation without a saved request
only adopts the session. Retain only bounded visible conversation evidence,
excluding private reasoning, tool data and internal prompts. Keep it out of
the global routing history. After confirmation, those visible messages
participate in [local topic search](13-subject-retrieval.md). Later routing
can expose bounded subject labels and terms to the fast provider.
Resume that identity on the first request.
Surface a failed first resume without silently substituting a fresh
conversation. Subsequent work follows [task continuity](11-task-continuity.md).

## Naming

Use a provisional label immediately. Request a short title from the fast
role once there is useful content, using a bounded sample of the goal and
result. Keep title inference independent of routing and dispatch. Exclude
tool traces, private reasoning and unselected candidates. Do not backfill
every historical subject on upgrade. Keep the existing title on failure.

Handle explicit rename and regeneration requests through the console.
A manual name wins over a late automatic result. A rename changes the
Aeolus display label only. Keep native IDs, history and draft addresses.

The same fast request may suggest an icon. Its direct answer is a JSON
object containing a title and an icon name. A single plain title from an
older provider still works. Keep a valid title even if the icon is unknown.
Both the automatic request and explicit regeneration update the suggestion
only when their title still applies. An explicit [appearance choice](07-event-delivery.md#conversation-settings)
always wins. Never pass an icon, color or other presentation hint to routing
or include it in a project instruction. Do not spend a model request to
decorate an older conversation.

## Archive and delete

Initiate both operations in console language, or
[archive](07-event-delivery.md#archive-and-restore) and
[delete](07-event-delivery.md#delete-a-conversation) a selected subject
through the local API. In the
console ask for a target when several subjects match. Show the target,
project and exact consequences before confirmation. Refuse mutations of
active or uncertain work, recheck the identity on commit and invalidate
stale proposals.

- **Archive** hides a subject until the user restores it. Retain local
  history, bindings and drafts. See [archive](#archive).
- **Delete** removes the subject's local records, links and drafts. In the
  console, keep the original native session by default. A separate, explicit
  native scope must name the affected session and require confirmation. A
  direct deletion covers [native sessions](#native-sessions) as well. Fail
  closed for unsupported targets or ambiguous effects. Never delete a
  client profile, a project directory or its Git history. Never replay a
  native delete on recovery.

Deletion also covers the console's copies. In the transaction that
removes the subject, erase the text and answer of each linked console turn,
its transcript entries and its open reminders. Follow the links between
turns, because a request can precede its dispatch. Keep the row, its ID and
the request receipts. Overwrite the text instead of hiding it, so that an
older daemon cannot show it. A turn that another subject also received
keeps what belongs to that subject. The turn that confirmed the deletion
stays.

Record the ID, the time and the title of the deleted subject. Refuse the ID
permanently and clear the title after 30 days. A repeated deletion changes
nothing. See [console history](03-mainstage.md#deleted-conversations) for
the rules on model input.

A direct deletion discards waiting work with the subject: queued messages,
open questions and quota waits. It refuses a running, delegated or uncertain
run, also of a child, a pending rotation and a deletion by the console that
has started. It accepts an archived subject, while the console asks for a
restore first. The console refuses any open work, because its confirmation
does not list it. Both use the same transaction and leave the same local
state.

The same transaction records the files that are left, by exact ID, in a
journal. The dispatcher finishes them, with or without the console module,
and starts again after a restart until nothing is left:

- Per-attempt worker files, launch instructions, drafts, scratch
  directories and the private logs of executor sessions. Accept only a
  regular file or socket of the same user with one link, below a real path.
  An unsafe path found before the transaction refuses the deletion. One
  found later is reported once and retried at the next start.
- A worker can write after its result. Repeat the sweep while the recorded
  worker or its process group is alive.
- [Managed worktrees](09-workspaces.md#deleted-conversations) without work
  of their own. The rest stays and one console notice names path and branch.
- Keep an executor session that a job of another subject also uses.

Refuse a deletion while Git creates or removes a managed worktree. Usage
and quota records stay. They hold run IDs and no text.

### Archive

The archive is a mark in Aeolus. No client starts, and native sessions,
worktrees and files stay as they are. `archived` on the subject holds the
time and the reason, `age` or `user`. It only counts together with
`detached`, which hides the subject from lists, inbox, routing and commands
and which older versions know. A subject that has `detached` alone was hidden
before the archive existed. List it as well, without a reason.
The [terminal](05-tui.md#archive-and-restore) and the
[app](17-native-client.md#archive-and-restore) list the archive in a group of
its own, folded at first, and show what the snapshot knows about a
conversation. Its messages are not part of it, so no client promises them
before a restore.

The dispatcher archives a subject after `archive.afterDays` days without
activity, 30 by default. A message, the start, end or answer of a run, the
creation, an adoption and a restore count as activity. Opening, reading,
renaming and settings do not.

Never archive a subject with any of these, and name the reason when a user
asks for it:

- A run that is queued, running, waiting, delegated, uncertain or waiting for
  quota, or a held message.
- An open question or confirmation, or a reminder that needs a decision.
- A pending rotation, a deletion, or a worktree operation in progress.
- A managed worktree with unmerged commits or local files.

Unread results do not count. The timer also spares a subject that an open
decision of the console names. A user who archives it withdraws that
decision.

Archive nothing in the first seven days after the first check, after more than
seven days without a check and after a clock that ran backwards. The same
holds after switching the timer on again. An update, a long
absence or a wrong clock therefore never hides everything at once. When
a check has archived something, add one line with the number to the console.
Create no inbox item.

If an older version restores a subject and leaves the mark, the current version
removes the mark at its next start and counts this as a restore.

### Native sessions

A direct deletion also deletes the native sessions that Aeolus started for
the subject, in every generation and client. The preview counts them. An
adopted session belonged to the user before, so it stays unless the request
says otherwise. Discovery can offer it again. A client without the
[removal capability](04-module-system.md#local-session-discovery) keeps its
sessions.

- Collect the IDs from the bindings, runs and attempts of the subject. A
  client can report an ID that never became a binding. Leave out a
  placeholder that no client knows and a session that another subject has
  used.
- Record each session in the journal, in the transaction that deletes the
  subject. Start after its files, workers and worktrees are finished. Ask for
  one session at a time.
- Compare the profile, the directory and the workspace with the record. Look
  up the exact ID and refuse an open session.
- Write `sent` to the journal before the request. Send one request for each
  session. After an error or a restart only look whether the session is gone.
  A daemon that stops waits for the answer to a request it has sent, for at
  most 20 seconds.
- Local deletion stands if a native one fails. One console notice names the
  client, the title, each session ID and the reason. It has no text from the
  session or the client. Keep the ID reserved, so that discovery and adoption
  refuse the session.

The console deletes only the current native session, before the local
records, and only with its own confirmation. A failure there keeps the
subject.

Console text without a link to the subject stays, as do existing backups.
Removing a subject cannot recall information already sent to a model.

## Verification

Exercise each boundary with isolated state and synthetic records. Include
clients opening or closing between discovery and confirmation, missing
terminal metadata, restart, stale selection, duplicate delivery, disabled
adapters, conflicting directories and lookalike titles. Verify actual
terminal keys and native resume against a loopback server. Keep paid model
tests [separate](../PROBES.md#live-fast-model-routing).
