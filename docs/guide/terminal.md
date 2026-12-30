# Using the terminal

Run `aeolus`, or `./bin/aeolus` from a source checkout. The console and new subjects
open in NORMAL mode with both sidebars closed. Press Space to display
the shortcut menu in the lower-right corner. It stays open until you
choose an available action or press Esc. Press `Space h` for help.
The right side of the bottom row lists the keys that work in the focused
pane. It changes with the focus, the mode and the selected run. When the
row is narrow, the least important hints are dropped first.

## Start and follow work

If the console is disabled, run `aeolus setup console` in a shell and
check `aeolus doctor`. Restart the daemon when idle. The terminal keeps
drafts for new projects and idle conversations while setup is incomplete.
Use the inbox for questions attached to an existing turn.

Press `i` in the console and send a request. The
[console](configuration.md#configure-the-main-console) sends it to the
subject that it belongs to. If none fits, it creates one and starts work
with the configured architect:

- In a project that Aeolus knows, call it by the name of its folder, for
  example "Add a dark theme to example app". In a new project, give the path.
- Work that needs no project's files goes to
  [General](configuration.md#conversations-without-a-project), such as a
  look at another machine, a one-off script or some research.

You can include a review link alongside the directory. The architect
receives the link with the request.

**Console · Received** means the daemon has saved your message. Until the
console answers, three lines below the message show its
[current step](web.md#watch-the-console-work), the time since you sent it and
the end of what the console model is thinking. Some models give only a count
of tokens. The thinking is kept nowhere and leaves the screen with the answer.
The console can answer directly while the project **Running** count stays at
zero.

After dispatch, the progress of the project takes the place of these lines.
Press Ctrl+K and Enter to open the selected message's project. Select an
earlier dispatch, direct message or mirrored reply to revisit that turn. Read
the status below the request to tell whether work is queued, running or
waiting.

```text
Review "~/projects/example app" and explain how it loads settings.
```

You can send a second request while the first is running. The console keeps
each reply with its request. You can refer to an earlier task in your own
words, even after discussing another project. For example, ask "Why does
that parser still reject empty files?" You can omit the path. Open the
subject to choose the recipient yourself when several tasks sound alike.

You can paste a table, log or stack trace into a follow-up. For example,
ask "Why does the preview still fail? Compare /tmp/preview.log with
../logs/server.log." The console can keep working in the same project.
If a path might refer to a different project, open the question with
`Space n` and Enter. Review the suggested directory. Press Space then Enter to send
the original request there, or `N` to decline and start a separate request.

When the console asks where to work, open the question in `Space n` and
choose one of the offered projects or **General** for work without project
files. The console then sends your original request there. You can also type
a reply, here or in the console:

- the name of a project that Aeolus knows
- one directory, such as `~/demo` or `Use ~/demo for this task`. Quote a path
  containing spaces.
- `~` for your home directory, or its name in your own words

If another conversation has taken focus, answer the original question in
`Space n`. A separate question
about a directory does not confirm the earlier request. You can also
resend the full request with the directory at the beginning or end.
When that starts a new task, the matching reminder closes if it is
unambiguous. This also works if you repeat the complete request after
its directory becomes available.

The console displays the full report for work it routed. For future
requests Pi keeps the task reference, status and a short conclusion when
available. Ask the console to translate the last reply, explain a section
or outline a plan without starting work. It can retrieve a page of the
original report on demand. If the report does not contain what you ask, the
console sends your question to the architect of that conversation. Say so if
you do not want that. Ask for the next page of a long report or name
the conversation if several replies fit. To check the current project
again, ask for fresh verification. A status check shows the current state without repeating the
report. Ask "How are all my projects going?" for an overview: each
conversation with its state, its last result and when you last wrote. Open the subject to choose the recipient explicitly. The console
shows these messages as folded turns and can later find their topics
using [local retrieval](../specs/13-subject-retrieval.md).

In the console reader, press `z` on a message or its progress row to expand
or fold that turn. The console lists requests in submission order. Late
replies and activity stay with the request. A folded preview shows a table or
a list as plain words and leaves the reply unread. Expand it to read the full
text or press Enter to open the source. The console editor still sends
through the router.

For example, suppose two conversations in one checkout cover a drawing
editor and a report generator. After discussing the editor directly, ask
the console "Why does clicking a shape still select the wrong layer?"
You can refer back to the report later without repeating the directory.
When the console asks which conversation you meant, open `Space n` and
choose the recipient. Aeolus sends the original request once.

A topic match can be wrong. Check the dispatch label and open the subject
directly when a specific recipient matters. If the console cannot tell which
project a new task belongs to, it asks.

Ask for a separate task to start an independent subject in the same
directory. If either a new or existing subject would work, say so.
Pi chooses a target and Aeolus checks it against the supplied directory.

Use the [inbox](#answer-a-question) for a waiting architect. The console
can also propose an answer for confirmation. To address a run or question
directly, enter `cancel RUN_ID` or `answer QUESTION_ID TEXT` with the
displayed ID. The [CLI controls](cli.md) accept explicit IDs too.

## Adopt a local session

Name the project in the console. You can search while the external client
is still running.

```text
Can you use my existing Claude session in ~/projects/example?
```

If you see **Already managed**, Aeolus found the original conversation.
Ask your next question directly in the console, or press Ctrl+K and
Enter to open it. The lookup starts no work and sends no message to
the architect.

If several sessions match, open the request with `Space n` and Enter.
Select **Managed** to continue an existing conversation or **External**
to review a session for adoption.

For an external session, follow these steps.

1. Open the confirmation with `Space n` and Enter.
2. Check the directory, client, time and native ID. **Busy** means the
   client reports active work. **Open** means the client still has the
   session open. When available, **Terminal** shows the tmux pane or
   terminal device so you can find the client.
3. If that client is open, describe the work in the console. For example,
   "Yes, that one. Check why the table stopped expanding after a refresh."
   Look for **Your request is saved**. No work starts while you wait.
   A new request for that session replaces the saved one. Check the
   displayed text before continuing.
4. Let the client finish and close it. **Reporting closure authorizes
   Aeolus to resume the selected session and send your request.** Aeolus
   rechecks the client first. If it is still open, the request stays
   pending. Tell the console again after closing it.

Asking again whether you can use the session leaves your saved work
intact. Say "I closed it" to send that work. To change the request, you
can say "I closed it. How far along is the import? Leave the files alone."
Only the progress question and its constraint go to the project. Check
**Request** under the dispatch receipt for a preview of what was sent.
The conversation title may describe earlier work.

You can also use `Space n` and Enter to review a pending decision. Press
`Y` to adopt and send any displayed request, or `N` to decline. Approving
without a saved request only adopts the session. Send your next message
from the console or the subject. If **Session changed** appears, review
the updated confirmation before approving. A failed first resume leaves
the original binding intact.

The search covers enabled clients in the requested directory. Include
the client name to limit the search to one. Aeolus shows up to twelve
recent sessions. Opening a panel starts no discovery. Activity reflects
the last lookup. For Codex, installing `lsof` helps Aeolus detect a
writer in another process that the App Server may miss. Close other
clients before confirming even when no activity is shown.
Aeolus imports up to six recent visible messages as local evidence.
The original client retains its own history. Other native sessions stay
outside `Space e`. Avoid using the same session from another client
while it is managed. See [client requirements](../specs/04-module-system.md#local-session-discovery).

## Name a conversation

A new subject has a provisional label. After its first useful report
Aeolus asks the fast model once for a short title. An adopted session
with a visible answer is eligible as soon as you confirm adoption.
The request uses short excerpts of your last messages, up to three, and of
the latest answer. It has no tools or console history. If it fails, the
existing label stays in place.

Conversations change their subject over time. After ten more answered
messages Aeolus asks the fast model whether the name still fits, with the
name, your last three messages and the latest answer in short excerpts. The
name changes only if the work has moved on. If the request fails, the name
stays and Aeolus tries again ten messages later. A label that never got a name
gets another chance in the same way. Aeolus never changes a name that you
gave.

Ask in the console to set a name or request another suggestion.

```text
Rename the current conversation to Parser investigation.
Generate a better title for Parser investigation from its contents.
```

When several subjects match, select one in `Space n`. A manual title
takes precedence over every automatic one, also one that is on its way.
Labels change only in Aeolus. The project, native session and draft stay
associated with the same subject ID.

### Rename a conversation yourself

Select the conversation in the Subjects panel (`Space e`) and press `r`. Edit
the name and press Enter. Aeolus then keeps your name. To let Aeolus choose
the name again, press `r`, then Tab for **Use an automatic name** and Enter.
This choice appears only for a name that you gave. Esc leaves everything as it
was. If the name cannot be saved, the dialog shows the reason and keeps your
text.

## Archive and restore

Aeolus [archives](configuration.md#archive-old-conversations) a conversation
after 30 days without activity. To archive one yourself, select it in the
Subjects panel (`Space e`) and press `a`. It happens at once, because you can
undo it.

The archive hides the conversation, its pending results and its open tabs in
all clients. Its messages, your draft and the native session stay. Shared
console messages remain visible.

The last group in the panel is **Archived**. It is folded at first. Press
Enter on it, or `z` on any of its rows, to fold or unfold it.

| Key on an archived conversation | Effect |
| --- | --- |
| `a` | Restore it. It returns to the list. |
| Enter | Show its directory, its last activity and why it is archived. In this panel `a` restores and opens it, and `d` deletes it. |
| `d` | [Delete it](#delete-a-conversation) after a confirmation with `Y`. |

Restore a conversation to read its messages.

If a conversation cannot be archived, a panel names the reason. Finish or
cancel its work first, answer its questions, and merge or remove work in its
worktrees. The keys need a daemon that supports them. After an update, restart
the daemon.

You can also ask the console. Confirm the change in `Space n`:

```text
Archive Parser investigation.
Restore Parser investigation.
```

A new run or changed binding invalidates that confirmation.

If a message seems to mean an archived conversation, the console sends
nothing yet. It shows the title, the directory and the last activity in
`Space n` and asks what to do:

| Choice | What happens |
| --- | --- |
| Continue the old conversation | It returns to the list and receives your message. |
| Start a new one and delete the old one | A second question lists what will be deleted. Approve it with `Y`. A new conversation in the same directory then receives your message. |
| Start a new one and keep the old one archived | A new conversation in the same directory receives your message. |

Press `N` to send nothing. Your message stays in the console.

## Delete a conversation

Select the conversation in the Subjects panel (`Space e`) and press `d`.
Nothing is deleted yet. A dialog shows what goes and what stays:

| Deleted | Kept |
| --- | --- |
| Messages, runs and results | The project directory and its Git history. Without a project: its folder in General, unless that is empty |
| Waiting messages and questions. They end without an answer. | Sessions opened outside Aeolus, unless you include them with `a` |
| The native sessions that Aeolus started | Sessions of a client that offers no deletion |
| | Worktrees with unmerged commits or local files, with path and branch |

Press a capital `Y` to delete, or `N`, `q` or Esc to go back. Other keys do
nothing, so a second `d` or Enter confirms nothing. Scroll a long list to its
end with `PageDown` first. A deletion cannot be undone.

- If work is in progress, the dialog says how to end it. Press `r` to check
  again.
- If the conversation changed in the meantime, nothing is deleted. The dialog
  shows the new state and asks again.
- If the answer is lost, press `Y` again. Aeolus deletes the conversation
  only once.
- If a native session cannot be deleted, a console message names it. See
  [recovery](maintenance.md#session-removal).

Afterwards select another row with `j` or `k` before the next `d`. The key
needs a daemon that supports it. After an update, restart the daemon.

### Ask in the console

Ask in the console and check the confirmation in `Space n`. Press
`Y` to approve, `N` to decline or Esc to leave the decision pending.
An ordinary chat reply cannot approve deletion.

```text
Delete the Parser investigation conversation.
```

The default removes local subject history, run records, saved bindings
and its draft. It also removes the linked messages and answers from the
console, temporary files and the histories of its executor sessions. It
keeps the project, its Git history and every native architect conversation.
A worktree with unmerged commits or local files stays. A console message
then names its path and branch, so that you can review and remove it.
`Space b d` only closes a pinned tab.

The console no longer uses the deleted conversation as context. A console
message that is being processed during the deletion fails and says so. Send
it again if you still need it. For 30 days the console model is told the
titles of up to three recently deleted conversations, so that it does not
continue them. To work on the topic again, ask for a new conversation.

Aeolus finds console messages by their link to the conversation, not by
their words. A general question or a follow-up that only mentions the project
stays visible and can still reach the console model. An overview that listed
the conversation loses its text.

To remove the current native conversation as well, say so explicitly.

```text
Delete Parser investigation and its current native session too.
```

1. Confirm the target to request a native check. This step deletes nothing.
2. Close other clients and review the second prompt. Verify the project,
   client and exact native ID before confirming permanent removal.

Claude Code removal covers the transcript and the other files that the
client keeps for this session. Codex removal requests deletion of one
thread. Older generations, other clients and backups have separate lifetimes.
If verification fails, local history stays available. Check the native
client after an interrupted deletion.
See [recovery](maintenance.md#session-removal) for details.

## Find a conversation

| Keys | Use |
| --- | --- |
| `Space e` | Toggle the subject tree and focus it on opening. |
| `Space f` | Toggle activity and focus it on opening. |
| `Space n` | Open Needs you, Unread and Running. |
| `Space u` (usage available) | Check [architect usage](cli.md#inspect-architect-quota) and [executor accounts](executor-routing.md#inspect-usage). Select a frame with `j/k`, page through long frames with `PageUp/PageDown`, refresh the selection with `r` or all sources with `R`. |
| `j` / `k`, then Enter | Select an item and open its preview. |
| `/` in Subjects or Activity | [Search the panel](#search-subjects-and-activity). |
| `p` / Esc | Pin a preview as a tab or dismiss it. |
| `H` / `L` | Move between pinned tabs and the main console. |
| `Space b d` | Close the current pinned tab. Its work continues. |
| `m` in Subjects | Open the [menu](#read-the-subjects-panel) of the selected row. |
| `r` in Subjects (daemon offers it) | [Rename the selected conversation](#rename-a-conversation-yourself). |
| `c` in Subjects (daemon offers it) | [Configure the selected conversation](#configure-a-conversation). |
| `n` in Subjects (daemon offers it) | [Start another conversation in the same directory](#start-another-conversation-in-the-same-directory). |
| `N` in Subjects (daemon offers it) | [Start a conversation somewhere else](#start-a-conversation-somewhere-else). |
| `a` in Subjects (daemon offers it) | [Archive the selected conversation, or restore an archived one](#archive-and-restore). |
| Enter or `z` in Subjects | Fold or unfold a [group](#read-the-subjects-panel). Enter works on its heading, `z` also on the rows below. |
| `d` in Subjects (daemon offers it) | [Delete the selected conversation](#delete-a-conversation) after a confirmation with `Y`. |

Return to NORMAL mode before using shortcuts. Pin or dismiss the preview
before opening a sidebar. Ctrl+H and Ctrl+L move between visible panes.
At an outer edge, Aeolus can pass navigation to the adjacent tmux pane.

From **Subjects** or **Activity**, press Ctrl+J to visit the draft and
Ctrl+K to return to the same panel and selection. This also works after
typing. If you close that sidebar or switch tabs, Ctrl+K goes to the
current reader.

### Read the Subjects panel

Conversations stand below their project, which is the directory they work in.
The project you wrote to last comes first. **General** holds conversations
without a project and follows after all projects, then **Archived**.

```text
│ Needs you 1  Running 1       │
│ ▾ parser 2                   │
│   Choose a grammar        ? 1│
│   Which gramma… No delegation│
│   Parser investigation     2h│
│   The check is … Can delegate│
│ ▸ website 3        1 unread ●│
│ ▸ Archived 4                 │
```

The first line of a conversation has its title. At the right end `?` counts
decisions for you, `unread` counts messages and `●` marks running work.
Without any of these you see the time since your last message. The second line
says what the conversation waits for or does, or how its last answer ended.
**Can delegate**, **No delegation** and **Finishing jobs** tell whether its
architect can [hand work to executors](#configure-a-conversation).

Press `m` for everything the selected row can do now. Choose with the arrows
or `j` and `k` and press Enter, or press the key shown behind an entry. The
same key works in the panel without the menu. Stopping and deleting still ask.

In a project, conversations that wait for you come first, then those at work.
A folded project still shows its decisions, unread messages and running work.
All projects are unfolded when you start the client. If two projects have the
same folder name, their headings include the parent folder. Two conversations
with the same title in one project also show a short ID.

### Search Subjects and Activity

Press `/` in either panel and type. The panel shows only the rows that contain
the text, and case makes no difference. The arrows select a row while you type.
Press Enter to return to the list, where every key of the panel acts on the
selected row and another Enter opens it. `/` changes the text. Esc shows all
rows again and keeps the selected one.

- **Subjects** searches the titles and the folder names, also in folded
  projects and in the archive. Type a `/` within the text to search whole
  paths, as in `work/site`.
- **Activity** searches the conversation, your request, the state and the names
  of the architect and the executors.

A search ends when you close its panel. It does not look into messages.

## Work through the inbox

The header counts individual decisions under `Needs you`, ordinary messages
under `Unread` and actively running subjects under `Running`. In very narrow
windows `?` and `▶` stand for the decision and running counts. A subject can
have both a decision and several unread messages.
Each reply appears in the project as soon as it arrives and stays there
while the task continues. A task has at most one unread message. The newest
reply to one of your messages replaces the earlier one, and the final report
replaces both. Updates about background work appear only in the project and
do not count as unread. A question the architect asks while background work
continues is the exception: it appears at once with its choices as a
numbered list and counts as unread. Answer it in text while the task runs;
the choices can be selected only once the client exits and the question
moves to **Needs you**. A later question replaces it. A reply to a message
you sent before the question leaves it unread.

Open `Space n` for three panels. **Needs you** lists decisions, **Unread**
lists replies and failure reports, and **Running** lists active subjects
once each. A quiet architect gets a **Quiet** label in **Running**.
An unread reply from an earlier turn stays visible in **Unread** while
the next turn runs. Projects waiting only for a worker or account
slot stay out of **Running**. The executor card identifies the wait. Use `Ctrl+J` and `Ctrl+K` to cycle through
nonempty groups, and `j` or `k` within a group. Enter opens the selected
message or running conversation. Short windows show the active group.
Opening the list leaves everything pending. All clients share the same inbox.

| Context | Key | Effect |
| --- | --- | --- |
| Inbox or focused Subjects panel | `i` | Mark one ordinary reply or informational failure read, or mute one reminder. With several items in a subject, choose one in its filtered list. |
| Inbox | `R` | Mark ordinary replies for the selected subject read. |
| Inbox | `A` | Mark all current ordinary replies read across subjects. Later replies stay unread. |
| Inbox | `g` | Switch between pending items and ignored reminders. |
| Ignored | Enter | Open the original decision without restoring its reminder. |
| Ignored | `i` | Restore the selected reminder. |

Batch actions skip questions, confirmations, reviews and ignored reminders.
Muting a decision leaves it unresolved. It cannot grant permission, stop
a running job or release a workspace. A new decision has its own reminder.
Waiting and [review](maintenance.md) states remain visible. These shortcuts
require a daemon that supports individual reminders. In a draft or a
question dialog, `i` keeps its text entry behavior.

Ordinary replies become read in the console, preview or pinned tab once
you have viewed the message from its heading through the end and paused
there for at least 300 ms. You can scroll through long replies. Jumping
past unseen rows or briefly scrolling over a reply keeps it unread.
A project report and its console copy share one receipt. You can also
open a specific reply in `Space n`, which reads it once the terminal has
shown it in front, or mark it read with `i`.
Decisions and reviews still require explicit attention.
Activity and delivery receipts stay out of the inbox.

## Answer a question

When an architect ends a review with a question, the review appears
first. Open the question below it with Enter or find it in `Space n`.
Both views address the same decision, even after a restart.

An older **Completed** reply can also show a question and numbered
choices. Those choices are part of the transcript. To continue, send
your decision in words in the original project.

You can ask for an explanation or add a reference in the console. If a
project question accepts text, review the suggested reply in `Space n`.
Check the project, question and original wording. Choosing a directory
only selects the workspace. Approve the reply with `Y` or decline with `N`.
A changed question requires a fresh reply.

To keep a project decision open, use `?` for an explanation or `+` to add
context. In a project question, type the message and press Enter. In a
console confirmation, check the heading and press `Y` to send the proposed
text in that mode. Press the same shortcut again to clear the mode before
sending. After a successful discussion, the explanation appears with the
original question and choices. Review them and give your decision separately.
These shortcuts require a question that accepts text. They are unavailable
for session management and job inspections.

Review the [downgrade notes](maintenance.md#database-versions-and-downgrades)
before first use. The architect is asked to avoid changes during discussion.
Aeolus blocks new delegation from that response. Native tools still run
with the permissions of the configured client.

If the console cannot offer a reply, it shows **This project is waiting for your answer** with a short excerpt
and a command containing the question ID. The project has received no
new input. Review the full question in `Space n` and answer it there, or
replace `<text>` in the displayed command with your reply. For an ignored
reminder, press `g` in the inbox.

Open a question from `Space n` or press Enter on its transcript message.
For a plain architect question, type in its subject draft. In a question
dialog, use `i` for text when available. A console reply keeps the original
question as its recipient, even after another conversation advances.

| Key | Action |
| --- | --- |
| `j` / `k` | Select a choice or move the cursor in a multiple selection |
| Space | Select the current choice or toggle a multiple selection |
| Enter | Send the selected answer |
| Page Up / Page Down | Scroll a long question or confirmation |
| `Y` / `N` | Approve or decline the displayed confirmation |
| `N` on a console question | Dismiss the request |
| Esc | Leave the question pending |

Single choices start unselected. Use Space to choose the first item.
Page through long prompts before sending a choice or pressing uppercase
`Y` to confirm. Enter never approves a confirmation. A proposed natural language
answer shows the recipient, the full question and your original message. Declining the proposal leaves the original question open.
Cancel a waiting project run with `X` in its subject.

The console also shows answers to mirrored project questions with their
destination. **You · queued** means waiting for scheduling. **Working ·
receipt pending** means the project is running, but the client has not yet
confirmed the answer. Wait for the receipt before considering a retry.
A receipt clears the pending label in both views. **Not delivered**
keeps the original wording so you can correct a rejected answer. If you
see **Verify answer delivery**, check the original session before you retry.

## Read and reply

From the regular draft, press Ctrl+K to focus the transcript. Move with
`h j k l` or the arrow keys.
A green bar follows the current message even when its heading scrolls
out of view. You can [change its color](configuration.md#message-marker). Its heading is bold. The cursor marks one character and
visual selection highlights the text you choose.
Use uppercase `J` and `K` in NORMAL mode to jump to the next or previous
visible message or card in the console, a preview or a pinned tab. The
reader places its heading at the top when there is enough text below it.
Lowercase `j` and `k` move one visual line. In the reader, arrow keys and
wheel events sent by the terminal follow the same bounds. `G` reaches
the last visible line, including live architect and subagent progress. Consecutive reader motions can
share a screen update. Moving past the last line keeps focus in the reader.
With a single collapsed status heading, `G`, `j` and Down stop on the final
reply. When there are additional progress rows, you can reach the last one.

Press `v` to select characters, `V` to select whole lines or Ctrl+V to
select a column, then move to the end of the selection. A column covers
the screen rows you see, so a wrapped line counts as several rows. `$`
extends it to the end of every row. If your terminal pastes on Ctrl+V,
remove that binding to use column selection. Live text and timers such as **Last progress**
pause in the console, previews and pinned tabs. You can move the cursor
or resize the window while work continues in the background. Press `y`
to copy the displayed text or Esc to cancel. Either key brings the view
up to date. Use `yy` to copy one line or `yi(` to copy the contents of
a pair of parentheses.

Press Ctrl+J to focus the draft in NORMAL mode. A scrolled conversation
stays in place while you type, even when a new reply arrives. Ctrl+K
returns to the same lines. Use `G` in the reader to follow the latest
replies again. This works in the console, previews and pinned tabs.
Press `i`, `a`, or Ctrl+J
again to start typing. Alt+Enter inserts a newline. Enter submits the
message. Esc leaves INSERT mode.

The badge at the bottom left shows the mode: blue for NORMAL, green for
INSERT and purple for a selection. The cursor is a block in NORMAL and a
thin bar in INSERT. A terminal without cursor shapes keeps its own shape
in INSERT.

NORMAL mode in the draft understands these vim commands:

| Keys | Action |
| --- | --- |
| `h j k l` or arrows, `0` `^` `$`, `w b e`, `gg` `G` | Move the cursor |
| `f` / `F` followed by a character | Find a character in the line |
| `i` `a` `I` `A` `o` `O` | Start typing at the cursor, at a line end or on a new line |
| `d` `c` `y` with a motion, `iw` or `aw` | Delete, change or copy, for example `d$` or `ciw` |
| `dd` `cc` `yy` | Delete, change or copy the line |
| `x` `D` `C` `s` `S` | Delete or change characters, the rest of the line or the line |
| `u` / Ctrl+R | Undo or redo one command or one typing session |

`I` and `A` also work from the reader. `y` copies to the clipboard. Paste
with your terminal, since `p` pins a preview. Esc leaves the cursor after
the last typed character, so `i` continues there. Undo also restores the
recipient of the text and ends when the message is sent.

If Ctrl+J sends the message unexpectedly,
check that the terminal sends line feed for Ctrl+J and carriage return
for Enter.

## Send during a project turn

Open the running subject and type in INSERT mode. With a nonempty draft
and no selection, choose when the architect should read the message.

| Key | When the message reaches the architect |
| --- | --- |
| Enter | After the current step. Look for **Queued · read after the current step**. |
| Ctrl+X | Interrupt the native step and send a correction. **Interrupting…** lasts until the client starts or refuses it. |
| Ctrl+E | Start a new turn after this one finishes. **Waiting for this turn to finish** includes any delegated work and questions. |

During delegation and while the review is queued, Enter and Ctrl+E both
hold your message for the next architect turn. A console dispatch to the
same project also waits and returns its result to the console. The executor
does not receive these messages. After a change of attempt, review the draft before sending.

After a confirmed interruption, the previous command shows **Interrupted**
above the correction. If the command had finished while background work
continued, the card shows **Superseded**. The correction uses its own ID
and timer. A **Reply
preview** can appear while the client finishes background work. The workspace
remains occupied. Use Ctrl+E to queue your next request. The final reply
replaces the preview. Expanded details retain the total run time.

**Workers** shows running executors for the current turn against the
lower global or project ceiling. **Peak** tracks observed overlap.
The account limit and jobs on other projects can reduce availability.
Expand the turn to see all three limits. **Serial** shows the consecutive
single assignments and the architect's latest reason. A verification job
shows **Verification only**. **Blocked by** on a resource wait identifies
the shared resource and the holder. The Activity panel also shows worker
counts and claims.

For a batch, press Enter on the console progress row to open its project.
Select a job card with `J` or `K`. In the preview or pinned project, Enter toggles full
details. With the card selected in NORMAL, use `Space j` to address it.
For a queued job, type the addition and press Enter before launch.
For a running job that supports direction, type the correction and press
Ctrl+X. This also works while the architect reviews another job. The
draft stays bound to that job and attempt. If the job changes,
review the draft before clearing it. Use `Space x` to cancel only the
selected job, or `X` to cancel the whole project turn. These actions are
available when advertised by the daemon. Ordinary project drafts still
queue after the parent finishes.

When the draft shows **Ctrl+X ask architect (may stop job)**, use Ctrl+X
to ask for an immediate decision during delegation. The executor keeps
running while the project's Claude Code or Codex architect considers the
message and a short progress summary in a separate tool-free call. This
call cannot inspect files or see the entire native conversation. It can
answer, keep the current assignment or ask a question. Open the question
in Inbox and press `i` to reply or `N` to dismiss it.

**Ctrl+X authorizes a stop for this job without another confirmation.**
If your correction conflicts with the assignment, the architect can
stop the executor and review partial work before taking over or assigning
the remaining work. Changes already made stay on disk. The project
session resumes for review after the executor exits. If the decision fails,
the daemon restarts mid-call or the job finishes first, the message
remains available for review. No automatic retry occurs. Use Ctrl+E
when you want to leave the job alone or the shortcut is unavailable.

The draft shows the available shortcuts. Claude Code, Codex and Antigravity support
native interrupts. Antigravity requires a single outstanding prompt and
waits for confirmed cancellation. Older workers may lack that capability. Check `Space h` in NORMAL mode. Ctrl+X and Ctrl+E are reserved
for sending. With a completely empty draft, Ctrl+X instead
[stops the run](#stop-a-run) or, once the client has closed its input,
[releases a queued message](#end-a-turn-that-no-longer-reads-messages). An unavailable key does nothing, including
in the console, over a selection, with a whitespace-only draft or in an
overlay. Even a single line break counts as text and prevents a stop. Use End or NORMAL `$` to move to the
end of the line.

You can close the terminal while a message waits. The daemon starts held
turns in order, one at a time. Interrupting a step keeps them. Cancelling
with `X` marks the remaining held text **Not delivered**. An interrupt
cannot undo effects that already occurred. If a send lost its response,
check the transcript and use the same key on the unchanged draft to
retry the original request while the same attempt is active.

Before sending during delegation or first using Ctrl+E or Ctrl+X, review the
[database upgrade and downgrade procedure](maintenance.md#database-versions-and-downgrades).

## Manage a subject

Open the subject and move to its reader before pressing `R` to rotate its
native session or `X` to request cancellation. In Subjects and Activity these
two keys do nothing. A rotation requested during active work waits for
the subject to become idle. Unsent console and subject drafts
are stored as private plaintext files under `$AEOLUS_HOME/drafts`. Reopen
the same editor to continue. Restarting never submits a draft. If another
client changed the draft, copy your edits before reopening the client.
Accepted requests clear the draft. Clear stale answers before replying to a
different question.

See the [terminal reference](../specs/05-tui.md) for more motions and
clipboard behavior, or the [CLI guide](cli.md) for scripted operations.

### Stop a run

Stopping cancels the architect's work, a delegated run with its executor,
a whole batch, a waiting question or a quota wait. The bottom row shows
the stop key whenever the selected conversation has something to stop.

| Where | Key |
| --- | --- |
| Subjects panel | `x` on the selected subject, then `x` again to confirm |
| Inbox, Running group | `x` on the selected conversation, then `x` again |
| Open conversation, NORMAL | `X` stops at once |
| Open conversation, empty draft | Ctrl+X stops at once, in NORMAL or INSERT, unless it can [release a queued message](#end-a-turn-that-no-longer-reads-messages) |

After the first `x` the bottom row shows **x again to stop · Esc cancel**.
Another key, a change of selection, status or attempt, loss of focus or
a disconnect cancels the confirmation. If another client advances the run
before the stop reaches the daemon, review the updated run before trying again. A draft containing text, even only spaces, keeps Ctrl+X for
[interrupting](#send-during-a-project-turn). A run that needs review is
not stopped. Open it and press `Space r` first. Closing a tab or the
terminal never stops a run.

While a subject shows `Waiting for quota`, open it and press Enter for
the next scheduled check. Press `X` to cancel the wait. Aeolus keeps
drafts unsent until the [wait ends](configuration.md#when-all-architects-are-exhausted).
Waiting for availability means a transfer still needs confirmation.
Check the next retry time and any sign-in or setup warning.

`Client quota wait` means the current architect is still open and has
scheduled a subscription retry. Its countdown and UTC time refer to
the next request. A period such as `5h` or `7d` identifies the reported
limit. A separate period's reset does not set this countdown.
In `Space u`, a period with a confirmed limit and no reported percentage
shows `0% left`. A dash means the remaining amount is unknown. Each
period disappears at its own reset until a fresh observation arrives.
Other native children can still make progress. If the client exits with
a confirmed limit, Aeolus can [check availability and continue](configuration.md#when-all-architects-are-exhausted).

For a delegated task, `Selecting executor` means a local program is
choosing a target. `Waiting for executor` means the program requested a
pause or no target qualifies. Expand the details to see the requested
route and model, then the admitted platform and actual model. Emergency
capacity and recovery trials appear separately from any selector note.
Use [Usage](executor-routing.md#inspect-usage) to check the account
and platform status.

### Configure a conversation

Select a subject in the Subjects panel and press `c` to open
**Conversation settings**. Space or Enter switches **Delegation** and
saves the change at once. Esc or `q` closes the dialog. Other keys do
nothing. While `Saving…` appears, wait for the new value before toggling
again. If the daemon refuses, its message appears and the value stays.
After a connection failure, press Space to retry only while the retry
prompt is visible. It clears when the requested value arrives.

Delegation controls Aeolus executor jobs. Turning it off leaves the
architect in charge and lets it use [native subagents](delegation.md#turn-delegation-off-for-one-conversation).
In the Subjects panel **No delegation** means that executor jobs are off.
**Finishing jobs** means that they are off and earlier jobs still run.
Unstarted jobs are withdrawn. Open conversation settings with `c` to see
the full state. Without assignments in `delegation.yaml` the row has no label,
and the switch reads **Not configured** and cannot be turned on. The key and its
hint appear only when the daemon supports conversation settings.

### Start another conversation in the same directory

To start a second conversation in a directory that already has one,
select that subject in the Subjects panel and press `n`. The console
draft opens in INSERT with the title **New conversation in** and the
directory. Type the first request and press Enter. Aeolus creates the
conversation in that directory directly, without console routing, and
opens it. This works even when the console model is disabled. If the
console draft already has text, Aeolus leaves it alone and asks you to
send or clear it first. Press Esc on the empty draft to return to an
ordinary console request. Ctrl+X and Ctrl+E do not apply to this draft.
On the heading of a project `n` uses the directory of that project. In
**General** every new conversation gets a folder of its own.

Separate conversations can work in the same directory at once. They have
independent histories and share files, the Git index and build outputs.
Assign different areas or use separate worktrees when edits overlap.
Stopping one conversation leaves the others running. See
[workspace coordination](../specs/09-workspaces.md#coordinate-writers).

### Start a conversation somewhere else

Press `N` in the Subjects panel to choose where the conversation works:

- **General** needs no project. Use it for questions and errands.
- Type a part of a name to find a project that has conversations.
- Type a path that starts with `/` or `~` for any other directory. The list
  shows the matching folders. Tab completes the path, as in a shell.

Select a row with the arrows and press Enter, or press Enter after a complete
path. The draft then opens as with `n`. If the directory does not exist, the
dialog says so and keeps your text. Esc leaves without a change.

With an older daemon **General** and the completion are missing.

## Follow an architect step

A subject card names its client and short run ID. For example,
`Architect-Claude abcdef01` can show `Bash · running 7m 12s · make -j32 ARCH=riscv`.
The clock starts when the tool opens. It advances independently of the
turn clock. The text after it is the first line of the command, with `***` in
place of a known credential. `…` marks a longer line or more lines. Scripts,
patches, output and prompt text are never shown. Steps of an executor show
only the kind of tool.

Use `Space f` to inspect recent tools and their outcomes. Open the subject
reader and press Enter for longer history. A missing result leaves a gap.
Each new reply keeps the client that wrote it, including in the console.

For a delegated job with request events, `Requests` includes retries.
The model clock includes network time. The tool clock counts overlapping
calls once, including waits inside commands. `between` measures intervals
outside both, such as retry delays. Totals run from the first observed
request through the latest event. A live step has its own clock.
A gap freezes the totals and marks them partial.

The executor card shows the selected effort when the route specifies it.
Expand the card or open `Space f` to see the bounded complexity, previous
job reference and recovery action. A response limit can interrupt work
even when the worker exits successfully. Compare the latest response's
output and reasoning counts with the attempt totals. These counters can
overlap. Missing observations stay blank.

Pi also reports two counts in job details. **Repeated failures** counts
another failure with identical tool inputs, even after an intervening read.
For writes and edits, the same error on the same file also counts if the
generated content changes. A successful call clears the corresponding match. **Large rewrites** counts
additional native write attempts of at least 8 KiB to the same target.
Blocked writes count because the model already generated the content.
A rewrite can be intentional. Neither signal stops or replays work.

## Read project history

A turn includes your request, follow-ups, replies and any delegated
jobs. Finished turns start collapsed. Focus the subject reader with
Ctrl+K. Move to your message, the reply or a job card with `J` or `K`.
Enter expands just the associated run. Select a different message and
press Enter to switch, or press Enter on the same run to collapse.
The bottom card belongs to the newest turn. While a message is queued,
its execution details become available once it has a run of its own.

**Recorded by an earlier version** marks older runs without structured
activity or supervision. A historical timeout with no recorded limit
also explains that the 15-minute limit no longer applies. An explicit
`timeoutMs` still stops a new attempt at the configured limit.

**Last progress** on a running architect card shows how long ago Aeolus
observed effective progress, such as a tool completing. A new request
can update **Last activity** without advancing this clock. **Unknown**
means the current turn has no recorded progress. Background work may
continue without sending events. A quiet architect warning does not
cancel the run.

While the architect works, look above its subagents for the last public
update and current tool. Enter in the project reader shows the selected
attempt’s public statements, plan steps, client-provided reasoning
summaries and child events alongside tool history. Times use UTC.
**Subagent call** marks a tool invocation. Numbered events track the
child itself. A child can finish while others continue. Look for a later architect
update or tool start to see when the parent acted again. A completion
alone says nothing about review. Private reasoning stays hidden.

**Subagents** lists the architect's native helpers. The console shows the
live list once per run. Open the conversation or `Space f` to follow each
numbered child. The latest turn shows one line per child. On an older
turn, press Enter to see the individual lines. A narrow pane preserves
the state symbol and token count before the optional role and tool count.
The caption uses a live client summary or public progress update for
up to two minutes. Otherwise it shows the task title with the command
when available, then a tool category such as Reading, then Running.
Public updates show names, paths, addresses and commands as the client wrote
them. `***` stands for a credential and `…` for text beyond the length limit.
Aeolus masks the known shapes of credentials only. One without such a shape,
for example a password as a plain word in a sentence, can appear.
[Optional Claude summaries](configuration.md) can consume extra usage.

`●` means running, `✓` completed, `✗` failed, `■` stopped and `?` unconfirmed.
`Resumed` or `↻` marks a child the client has continued.
`—` means the client supplied no token count. Zero is a reported value.
Some clients only report usage when a child finishes. These numbers are
observations and may already be part of the parent's usage. A `+` after
the count indicates that the list reached its display limit.

**Previous session** lists helpers the client says were unfinished when
it reopened the session. A row marked **○ Not resumed** keeps its number
and a verified title when available. It has no current usage and counts
toward neither **Subagents** nor **Running**. If the client confirms a
restart, the same number moves into **Subagents**. A child that started
this turn but never reported an outcome stays **? Unconfirmed**.

**Background commands** counts commands the client launched in the
background and has yet to report as finished. A tool can return as soon
as it launches a command. The command may keep running for much longer.
The count is separate from the native subagent list.

A matched background command can keep input open after a reply. The reply
is part of the conversation and the card shows **Background work** below
it. Read the reply in an expanded console turn, project preview or
pinned tab. If it turns out to be the final report it stays read on every
device. Folded replies do not count. A later answer keeps its own
read status. A very long reply appears as a truncated **Reply preview**
until the task ends, and so does the answer to a question about a pending
decision. Ctrl+X requests a native interruption when
available. Check the next response before assuming the command stopped.
A declared external wait supplies its own deadline. A background command
by itself supplies no deadline. A question asked during background work
keeps input open, so you can answer it in text right away. Your answer or
a later question takes its place without stopping the task.

**Input closed** describes message delivery. A client can still run tools,
review results or start new work after it stops taking input. The card
keeps its execution status and shows **Background work** for confirmed
background commands. **Waiting for client exit** requires a confirmed
stop offer or an accepted stop in progress. Restarting the daemon leaves
an existing worker's channel unchanged. Enter keeps the draft. Ctrl+E queues it
for the next turn. In a preview or pinned tab, queued messages appear
below the current activity, including expanded details. They move into
the next turn when it starts. When the draft says **Ctrl+X stop & send**, Ctrl+X
with text authorizes stopping the client and its process group. After
a confirmed stop the architect resumes with your correction first.
Earlier queued messages keep their relative order. When stopping could
lose unfinished work, or an older worker lacks the evidence for this
offer, the draft can say **Ctrl+X end turn & send** instead. Without
either offer Ctrl+X with text keeps the draft. If a question arrives during a stop, answer
it separately. Your correction stays queued. A failed native interrupt never
triggers a stop. Cancelling the run discards queued turns. A rejected
message is never resent automatically.

### End a turn that no longer reads messages

A client can close its input and keep working in the background for a long
time. Your messages then wait for the turn to end. To go ahead now, end
the turn. **This cancels its current and background work.** Changes already
made stay on disk.

- With text in the draft, press Ctrl+X. The status row asks for **Ctrl+X
  again to end**. The second press sends the draft as the next message.
- With an empty draft and a queued message, Ctrl+X twice runs the oldest
  queued message next. Nothing new is sent and later messages keep their
  order.

Esc, another key or a change of the run cancels the confirmation. After
the client exits, the same session continues with your message. Replies
the client already completed stay in the conversation. If its result was
ready first, that result is kept. If it asked a question, answer it first.
If the exit cannot be confirmed, the run needs review and the message
stays queued. `X` still stops the run and discards the queue.

This also works for a turn that started before you updated Aeolus. Its
older worker needs a review more often: when a helper process is slow to
exit, or when it confirms a reply without passing on the text, since that
can be a question. Check the session, then press `Space r`. The queued
message runs next.

**Waiting externally** shows a reason, an absolute UTC deadline, the time
remaining and any planned check interval reported by the architect. The
interval is not a heartbeat. The project still counts as Running.

When the deadline passes, open **Space n → Needs you**. Choose **Continue
waiting** to check again in ten minutes, or **Stop task** to cancel and
discard queued turns. Press **i** to queue instructions for the next turn
and defer the reminder. A configured hard timeout still applies. For
immediate input, close the question and use the project's live controls
while available. No decision resends a previously rejected message.

## Inspect a delegated task

The subject shows one card per delegated job. It follows the executor,
current operation, retries and next check through completion. Use
`Space f` to inspect recent activity. A gap or truncation warning means
the history is incomplete. Cached activity can be stale while offline.

**Waiting for model** measures time since the executor reported a model
request. A timeout appears separately. **Retrying** requires a new request
and **Recovered** requires a completed tool or reply. These indicators do
not change supervision deadlines or trigger a resend.

Focus the subject reader with Ctrl+K, select the job card and press
Enter to expand the recorded assignment, original report, diagnostic decisions and UTC check
times. Move to an older job's details to load its available tool history.
Use the reader to select and copy report text even when the activity
panel is too narrow. Press Enter again to return to the compact view.

## Diagnose a delay

Open a subject, focus the reader with Ctrl+K and press Enter to expand
run details. A workspace wait lists the blocking subjects and directories.
Check their status before starting another task in the same checkout.
The tool timer measures time since that operation started. A quiet tool
may still be working.

Expanded details and browser cards separate observed model and tool times
for this attempt from quota waits for the run. Parallel tools share one
clock. **Beyond idle limit** measures quiet time past the executor's idle
threshold, excluding planned waits. It overlaps tool or model time and
cannot prove a hang. A gap freezes the affected timing estimates. Earlier
versions lack historical wait counters.

After [ten minutes by default](configuration.md#configure-the-architect)
without new activity during an architect turn, open `Space n` and press
`Enter` on the **Quiet** row under **Running**. The reader jumps to the
supervision message. Viewing it there dismisses this reminder and keeps
the project running. New activity, cancellation or the end of the turn
also clears the reminder. Silence alone cannot tell you whether a client
has stalled.

## Display language

The terminal follows [the daemon language](configuration.md#interface-language)
when it receives a snapshot. Menus, control hints, activity labels and
usage status use the selected language. Key sequences, native tool names,
user and model content, and raw diagnostics retain their original text.
Elapsed times use compact units and absolute wait deadlines use UTC.
