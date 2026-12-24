# Main console

The main console holds one conversation across projects. It has no working
directory. Starting Aeolus inside a checkout does not select that checkout.
Use an absolute path or a path beginning with `~/` for new work. Quote paths
containing spaces. For example, ask `Review "~/projects/example app" for
startup failures`. Follow-ups can refer to earlier tasks without repeating
the path. A subject ID disambiguates related tasks in the same directory.

The console can resume a subject through its existing Aeolus binding.
For a request to use a separate native conversation, use
[explicit adoption](12-session-management.md#discover-and-adopt).
A directory narrows a search. Only a confirmed native ID can identify
the session to resume.

The console sends turns, summaries and titles through the
[model service](10-model-providers.md). A shared set of strict schemas
defines proposal tools and validates their returned arguments. The
router still checks the current exchange and workspace before dispatch.

## Console instructions and skills

The mainstage discovers the [console profile](02-capability-hub.md#agent-profiles)
after handling local commands. Include the instructions, skill descriptions
and tool schema in the context estimate before selecting history. A model
can propose `load_console_skill` for one advertised name and the current
exchange ID. Validate the selection locally. Reject a replaced or edited
file even if its description stayed the same. Recheck the size of the
original snapshot with the selected instructions before the next call.

Only that exchange receives the skill body. The second call uses the same
fast provider and the original routing tools without the loader. An invalid
selection, a missing file or cancellation has no dispatch effect. Neither
the selection nor its contents become history, project input, title input
or summary input. Each exchange produces at most one final proposal.

## Concurrent exchanges

1. The daemon records each incoming message as an exchange. Ordinary
   messages go to Pi, including status requests and follow-ups. Explicit
   control commands use local state directly.
2. For inference, a turn gets a private snapshot of available history,
   subject candidates, and outstanding questions. The Pi call uses the
   `fast` role with a 60-second timeout. It cannot read project files or run
   shell commands.
3. Pi can answer directly or propose one action. The router validates the
   proposal against the original text, the snapshot, and current state.
4. The daemon records the outcome against the source exchange. A slow first
   request does not block a second one. Each reply remains attached to its
   own request even if the second reply arrives first.

While a turn runs, the daemon can tell its signed-in user what the turn is
doing. Each step reports a phase, and the console model's thinking can be
shown as it arrives. See [running console
turns](07-event-delivery.md#running-console-turns). This lives in memory
only. Never put it into an exchange, an entry, an event, the history, a
summary or a model request. Bind each report to one model request of one
turn, so that a late one changes nothing.

These temporary contexts do not create additional user sessions. Concurrent
turns cannot assume that the other turn has finished. A project result can
arrive after the console has already acknowledged dispatch.

## Routing rules

Pi interprets natural language in one turn. It can answer directly or
issue one structured proposal. The daemon verifies the proposal against
the exchange snapshot. It has no vocabulary of task verbs, approval
phrases or project path suffixes. History compaction remains independent
of routing.

| Proposal | Daemon behavior |
| --- | --- |
| `dispatch_to_subject` | Validate the exchange ID and exactly one of `subjectId` or `newTopic`. Forward the original text. |
| `clarify_target` | Ask for a project directory, list possible subjects or flag an unfinished dependency. |
| `manage_subject` | Resolve a label change against visible subjects. Require a literal new title or an explicit regeneration request. Bind archive, restore and delete to an addressed user confirmation. Require a second confirmation for the current native session. |
| `find_sessions` | Validate the named project and optional adapter. Link a managed conversation or offer an external session for confirmation. Ask the user to choose among multiple matches. Start no run. |
| `continue_adoption` | Report client closure and choose no work, saved work or current work independently for one [pending selection](12-session-management.md#discover-and-adopt). The daemon owns the recipient and validates the source text. |
| `ask_user` | Ask a question with optional single or multiple selections and a custom answer. |
| `answer_question` | Propose the original message as an answer to a visible question. Without a target show the explicit reply command. |
| `cancel_run` | Show the cancellation command for each eligible run of the proposed subject. |
| `read_report` | Retrieve one page of a visible architect reply for a text-only fast answer. |
| `subject_list`, `subject_status`, `inbox_list` | Read task state or pending [inbox items](12-session-management.md) locally. A single status shows the title, state and any pending action. A live client quota wait includes its next retry time. |

Report reading is scoped to a suggested subject, a recent subject or the
latest visible architect reply (including direct project chats) and the entries
before this exchange. It excludes child runs. The default is the latest
architect reply. Select an earlier reply by its run or by counting back
up to 99 replies. Pages start at 1 and contain up to 4,096 Unicode code
points. The second inference receives the page as untrusted history with
no tools. It cannot send project input, answer a decision or run commands.
The binding is checked again before the direct reply is saved.

A request to translate, summarize, explain or reformat a report stays
in the console. A language change alone refers to the preceding answer.
Planning from the report leaves work and pending decisions untouched.
On an explicit request to execute that plan in the same conversation,
the plan can travel as untrusted context. Only the new instruction is
project input. The earlier read-only request stays in the console.
New investigations, corrections and actions go to the relevant subject
even after its run completes. A missing
conclusion in the console history does not erase the subject's context.
An explicit status query leaves the current subject in focus and never
replays its report. The full report remains available in the transcript.

When the user names a project directory and no subject's topic fits the
work, Pi proposes `newTopic.cwd` in the same turn. A named directory shows
where work happens, not what it is about. A new question or task on a
different topic in that directory starts another subject there, even when
only one subject is bound to it. A request that follows up on a subject's
work continues it, even when it repeats the directory. When this is unclear
for the only subject in the directory, Pi continues it. The daemon creates a subject
after validation. For a follow-up that explicitly names a workspace, Pi
copies the directory into `cwd`. It can separate
a path from adjacent prose without requiring spaces. The daemon checks
literal evidence, conflicting paths, [workspace eligibility](09-workspaces.md)
and the existing subject's bound directory. A missing directory for new
work prompts for clarification. A path suggested only in model output
cannot select a project. For an explicit request to start another task in
the same project, `newTopic.sameProjectAs` references an offered subject.
The daemon uses its bound directory even if the conversation spans several
projects. Ask for clarification when the reference is ambiguous.

HTTP and HTTPS links travel with the original message. The console
excludes them from local workspace matching and validation without
visiting them. A link's path, query or fragment cannot supply a working
directory or compete with one that the user named separately. Conflicting
local directories still require clarification.

Files, diagnostic output and quoted reports may mention paths outside
the project. For an ordinary dispatch Pi can list up to 32 literal paths
in `pathReferences`, each up to 1,024 UTF-16 code units. The daemon checks
complete spans of the current message, including quotes around paths
with spaces. It treats repeated references as one and excludes verified
spans only when checking the workspace. A literal mention of the proposed
or already bound workspace stays visible to that check even if Pi lists it
among the references. The daemon never opens referenced files
during routing. A reference cannot cover a known project directory, supply
a missing workspace or release a pending directory clarification. An
unresolved conflict requires clarification. The architect receives the
original text once, including paths and line numbers.

If a follow-up still has unexplained paths, the daemon can verify a
pasted passage locally. It compares adjacent nonempty lines with the
selected subject's last architect reply before the user sent the request.
It reads at most 32,768 characters, normalizes list markers, emphasis, code
spans and table padding, and requires an instruction outside the quote.
The instruction can follow the last copied sentence on the same line.
A new path in that suffix still requires validation. Neither a
single repeated path nor a reply arriving during inference is sufficient.
This fallback cannot change recipients, override a named workspace or
release earlier work. The comparison adds no model call or report text
to the model input. If invalid path metadata blocks an independently
verified excerpt, Pi can correct the interpretation once. Only a continuation
in the same subject is eligible. The daemon checks the quote again without
model-supplied references and keeps the initial clarification on failure.

[Local retrieval](13-subject-retrieval.md) ranks topics from all visible
subjects before limiting suggestions. A named directory narrows the search
to that workspace. Remove only its verified span from the local query so
adjacent topic words survive even without whitespace. Each subject in that
directory carries `workspaceMatch` and a local `topicMatch` hint that says
whether retrieval found a shared topic. Preserve the original
request for delivery. An explicit subject ID takes precedence. A literal title
is a hint. Keep recent subject IDs in user message order for references such
as "the previous one". The model can return to older work by selecting a
retrieved subject outside this recent set. A topic match or shared
directory alone does not expose another subject's pending questions.

Offer a choice if several conversations fit. If a directory contains more
subjects than fit in the shortlist, require a distinguishing clue before
suggesting a recipient. Creation order carries no evidence of intent.
An addressed selection sends the original request without appending the
menu's ID. When there are too many possible targets, ask for a more
specific topic. A generated reference
must occur in the user's own request. Recheck visibility and manual title
revisions before sending a search hint, publishing choices or dispatching
the request.

An external session selection suspends the older implicit focus. It
remains possible to address other projects explicitly while that decision
is pending. A short reply cannot silently resume the older project.

A reply to a project or subject clarification carries its exchange ID in
`replyTo`. A free-text console question asking for a workspace uses the
same address. The fast model supplies the exact directory and sets
`directoryAnswer` for a sentence that answers the question. A separate
request or a question mentioning a path cannot authorize earlier work.
Check the single literal path against the reply, then verify the real
directory and read and search permissions again at dispatch.

Allow one correction of a malformed dispatch for the same open question.
If still ambiguous, ask again. A failed attempt stays in the transcript
and is excluded from subsequent instructions. A routing failure leaves
the previous question eligible for retry until another task takes focus.
For an existing subject with unresolved paths, the inbox offers its bound
directory as an explicit choice. Selecting it treats the other paths as
references. The daemon rechecks the binding and forwards the original
request without menu choices. The local directory selection stays out
of inference and compaction. Competing replies must claim the source
chain transactionally, so two clients cannot dispatch the request twice.
An independent request omits the link. A model can reference the previous
direct reply with `includePriorAnswer`. It remains untrusted context.

A full resubmission can retire one obsolete project reminder. The new
request must independently pass dispatch validation for a new topic.
The original must be an unbound, single-source project question. Require
the same request with just one explicit directory added at the beginning
or end, separated by whitespace. An identical full request also qualifies
when its explicit directory now validates. A bare directory follows the
addressed reply rules. Preserve quotes and the complete new text in the
worker request. Do not compile the earlier request again.
Count ignored questions when checking uniqueness. Recheck the source,
notice, transcript address and directory in the dispatch transaction.
A changed address, new ambiguity or failed handoff rolls the dispatch
back. Other open questions stay available. An addressed answer to the
original question follows the same directory and intent checks.

When a dispatch reaches a waiting project, offer a reply preview if the
question was visible to routing or the user selected its project and the
form allows text. Show the complete question, recipient and original
words. Keep directory selections, references inferred by a model and
console context out of the reply. Approval rechecks the question and
submits once. Declining leaves the original open. Reject a stale selection.
Question hints include the end of long prompts within the same size limit.

For other cases, including newly discovered questions, show a redacted
excerpt, Space n and the addressed reply command. Preserve muted reminders.
Neither a dispatch nor a directory selection answers a question.

The literal commands `answer QUESTION_ID TEXT` and `cancel RUN_ID` remain
available. The [inbox](12-session-management.md) also accepts addressed
answers. A natural language proposal previews the original reply and its
recipient for confirmation. The user can decline without closing the
original question. The daemon checks
the live question or run before committing. Other confirmations and
cancellation still require their addressed controls.

For a selected external session, the model reports whether the user says
the other client has closed (`clientClosed`) separately from the request
to send (`work`). An availability question stays in the console (`none`).
A closure report alone can release earlier work (`saved`). A new project
question or instruction takes precedence (`current`). When it accompanies
closure, `taskText` must identify the complete request and its constraints
as one unique excerpt of this turn. The daemon reads that span from the
original message. It never uses a model paraphrase as input to the client.

## History

The console transcript retains full replies. Inference and compaction use
the same smaller view of that transcript.

- Keep console requests, direct Pi replies, exchange state and routing IDs.
  When a later reply releases earlier work, link the dispatch to the
  original request by turn number without repeating its contents.
  Leave local menus, status tables and dispatch receipts in the UI.
- For a project result, keep the subject ID, run ID, state and an optional
  conclusion of at most 320 Unicode code points. A short reply can serve as
  its own conclusion. A long reply without a usable conclusion contributes
  only metadata. No extra model call is needed to process a result.
- Exclude intermediate replies, direct conversations inside a subject and
  native session histories from the global history and summaries. Per-turn
  routing hints can include up to six matching subject IDs with titles,
  project names mentioned in the request and short topic terms. Other hints
  include up to six recent IDs, the focused ID, a pending
  clarification with its ordered choices, and up to four relevant questions
  clipped to 240 UTF-16 code units each. A pending adoption adds the
  selection and lookup turn numbers, observed activity and at most 480
  UTF-16 code units of saved or unresolved work.
  Native IDs, client labels, terminals and private action payloads stay local.

The context compiler can summarize a settled prefix of the conversation.
It keeps recent exchanges and stops before unfinished work. Summary progress
and late project events are tracked separately so a late result can still
reach the next turn. Compaction changes the input to inference while the
original records remain in storage. An interrupted inference is surfaced
to the user without silently resending the request.

### Archived conversations

The console sends nothing to an [archived](12-session-management.md#archive)
subject on its own. It asks the user first. Hidden subjects without the mark
are never offered.

A live subject that the message names by ID or title, or whose topic matches,
comes first. The archive then stays out of the turn. Otherwise search the
archived titles and directory names locally and add at most three as
`archivedConversations` to the hints of the turn, with title, project label
and the date of the last activity. Paths, messages and terms stay local. Mark
the titles as untrusted, and drop them before any candidate when space is
short.

- If the model names one of them as `subjectId` or `sameProjectAs`, ask
  instead of dispatching.
- If the message contains the ID or a specific title of an archived subject,
  ask whichever recipient the model proposed. A title is specific if it has
  several words, four ideographs in a row, or letters with a number. An ID
  counts even if a live title or topic matches. A direct answer and an
  explicit management request need no question. A different project directory
  in the message overrides a title.
- `read_report` refuses an archived subject. No other tool finds it, except
  an explicit restore through `manage_subject`.

The question uses the ordinary selection, so every client can answer it by
index. It shows the title, the directory and the last activity, and it says
that nothing was sent. If several subjects match, ask first which one.

| Choice | Effect |
| --- | --- |
| Continue the old conversation | Restore it and send the original message. |
| Start a new one and delete the old one | Ask again with the facts of the [deletion preview](07-event-delivery.md#delete-a-conversation). After approval create a subject in the same directory, send the original message and delete the old subject. Sessions opened elsewhere stay. |
| Start a new one and keep the old one archived | Create a subject in the same directory and send the original message. |

The second question says in its first line that a deletion cannot be undone,
so that nobody has to scroll for it. The list of what goes and stays follows,
and the original message is last.

Each choice is one transaction with the receipt of the original message. A
crash or a second client cannot send it twice. Declining sends nothing and
leaves the message in the transcript.

Compare the subject with the question before acting. If it was restored,
changed or deleted, or its directory is missing, say so and ask again. A
deletion elsewhere turns an open question into a question for the project and
erases the title, the directory and the ID from it.

The question does not promise that the client still has the native session.
A missing one is replaced at launch as for any other subject.

Archiving resets the summary when console turns are linked to the subject.
Requests that led only to it leave the history too, until a restore.

### Deleted conversations

[Deletion](12-session-management.md#archive-and-delete), confirmed here or in
a client, erases the console turns linked to the subject, resets the summary
and records the subject ID. It does not need this module. From then on the console follows these rules.

- Leave erased turns out of every input. This covers history, summaries,
  recent subjects, saved requests and earlier answers. Results of a subject
  leave the history when its removal starts.
- Refuse a proposal that names a recorded ID as subject, question, reply
  target, report or `sameProjectAs`. Never fall back to a name match, a new
  subject or another recipient.
- End a turn that was running during the deletion as failed, whichever
  project it is for. Its model may have read the deleted text. The message
  stays visible to the user and out of later inputs. Check again before
  each request, so that a delayed lookup or compaction sends nothing. A late
  summary cannot be saved.
- For 30 days, add up to three recent titles as `deletedConversations` to
  the hints of a turn. Mark them as untrusted. Leave out a title that an
  existing subject has now, and drop the titles before any candidate when
  space is short. Never put them in the summary. No check depends on them.

Releases before this rule removed the link and kept the text. A dispatch,
an answer or a cancellation without a subject comes from such a deletion.
Keep it and the requests it used out of model input. Leave the stored rows
unchanged. An old direct answer about a report has no such sign and stays
in the history.

See [model settings](02-capability-hub.md) for the compression thresholds
and [orchestration](08-orchestration.md) for project follow-ups.
