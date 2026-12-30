# Terminal reference

The Rust client connects to the local daemon. The console and newly opened
subjects start in NORMAL mode. Both sidebars start closed. A subject opens
in a preview over the current tab. Pin it to keep it visible in the tab bar.

The header shows the TUI build version when there is room next to the tabs
and counters. A `-dirty` suffix indicates tracked changes at build time.
Press `Space h` for the build revision and license, even when offline.

A daemon offering `features.environment` with `requiresConsole` requires
the main console for explicit creation and idle project messages too.
Keep the draft and its recipient when setup is missing. Existing replies
and active turns keep their own input rules. Older daemons can still
offer direct creation independently.

When another client archives a subject or removes it, discard the
corresponding preview, pins and cached editors. Return to the console in
NORMAL if the active editor disappeared. Keep other drafts intact. The draft
of an archived subject stays in its file and opens again after a restore.

## Panels and tabs

Press Space to show available actions in the lower-right corner. The menu
waits for a valid action or Esc. Unrelated keys leave it open. When the
next unmodified key is already queued, the client handles it before
drawing the menu.
For example, pressing `Space e` together draws the new panel layout directly.

| Keys | Action |
| --- | --- |
| `Space e` | Toggle the subject tree with pending counts on the left |
| `Space f` | Toggle activity on the right |
| `Space n` | Open individual [inbox items](12-session-management.md) |
| `Space u` (usage available) | Open [Usage](../guide/cli.md#inspect-architect-quota). Select a frame with `j/k`. Press `r` for the selected source or `R` for all. |
| `Space m`, `Space r`, `Space N` in Subjects | Open the [menu](#menu-of-a-row), [rename](#rename-a-conversation) the subject or start a [conversation](#new-conversation) somewhere else |
| `/` in Subjects or Activity | [Search](#search-of-a-side-panel) the rows of the panel |
| `Space h` | Show help |
| Enter on a subject | Open a preview |
| `p` in a preview | Pin the subject |
| `H` / `L` or Shift+Tab / Tab | Move between the console and pinned subjects |
| `Space b d` | Close the current pinned tab |
| Ctrl+H / Ctrl+L | Focus an adjacent visible pane or hand navigation to tmux at the edge |

Opening either sidebar focuses it immediately. Closing a focused sidebar
returns to the reader. Horizontal movement never opens hidden panels.
Ctrl+J from Subjects or Activity remembers that sidebar while the user
edits the draft. Ctrl+K returns to the same subject or run by identity,
including after reordering. Preserve the changed-subject guard when a
row disappears or its notices change. A closed sidebar, a different tab
or an intervening reader focus ends this return path. The compact
Subjects panel can regain focus on Ctrl+K while it remains open.

Narrow terminals have less space for adjacent panels. Ctrl+H and Ctrl+L
never open a hidden sidebar. Closing a tab leaves the subject and its
running work intact. Drafts survive restarts. The client persists their recipient and request ID before sending, and clears them on acceptance.

A subject marked `Waiting for quota` keeps its draft. Enter expands the
run details with the next check when known. Press `X` in NORMAL mode to
cancel the run. Use [Usage](../guide/cli.md#inspect-architect-quota) for
individual availability.

In Usage, remove each period at its own reset and retain other valid
periods, including their cache labels. Show `reset · refresh` for an
expired current measurement. A refusal for a named period without a
measurement shows `0% left` for that period only. Use inequality labels
near the ends of the scale so rounding preserves the difference between
a small remainder, an empty period and a full period.

For a live, uncancelled architect with a future `nativeQuotaRetryAt`,
show `Client quota wait` with the time until the next client retry.
Keep its active attempt, child rows and existing controls. Omit this
hint for executors, settled attempts and expired timestamps. Preserve
any concurrent external wait and its deadline.

Mark the existing Running row Quiet for the matching architect attempt.
Enter locates its supervision entry. Only acknowledge the exact reminder
once the reader locates it. Keep reply counts, cancellation and pending
questions separate. Reading it leaves the task running.

The latest turn card identifies the client and run, for example
`Architect-Codex abcdef01`. Replies and their console mirrors retain the
producing adapter. Use the current binding for an older card without it.
The step clock advances locally from the latest open tool's start time
and disappears on its matching end. Request bounded architect history on
demand from the selected activity row or an expanded turn. Display
the current architect operation before native child rows. Merge the
latest 12 visible tool events and up to 40 public milestones by sequence
within that attempt. The Activity pane limits both lists to six each.
Do not infer a review from a child completing or a tool returning.

## Running console turns

Below each unanswered message to the console stand three rows: the step with
the time since the message, and the last two rows of the console model's
thinking as the pane wraps it. A count of tokens takes the first of the two if
there is no text. Take the steps, the order of the records and the text from
[the shared rules](17-native-client.md#running-console-turns). Fit each row, so
that the block has the same height at any width. The card of the turn it begins
stands in the same rows and is never lower while the turn is unfolded. A folded
turn keeps one row with the step.

The sign moves about eight times a second and only while a row of a block can
be seen. Draw only the rows of the block again, and keep the layout of the
transcript and the reader's place. Do nothing on a timer for it otherwise, for
example behind the inbox, in another tab, during a selection or in tmux copy
mode. Read `/v1/live` under the same condition. A message that waits for its
turn has a still sign.

Leave the console's note that it passed a request on out of a turn that shows
the work, under the [rule of the app](17-native-client.md#interaction). After
an [adoption](12-session-management.md) the exchange has `previewsRequest` and
the note stays, because it previews the request that was sent. Without the
mark, as on older exchanges and with an older daemon, leave the note out too.

## Project history

Group each subject's entries by run and link children by parent ID.
Enter expands one run per reader. Resolve an entry, input receipt or
job card within its subject. Keep every other run compact. Fetch only
the selected run's activity and any separately visible Activity row.
Hold the selected run ID across snapshots, and reject responses from
an older attempt. A send clears the expansion. Enter at the tail before
the receipt appears follows the acknowledged message. A held or rejected
input has no execution to expand. Only the newest turn has a live summary.
Place held turns in queue order below that summary, child rows, previews
and expanded details. Keep their entry addresses. On release, render the
original message once with its new run. On cancellation, show its delivery
failure once. A child waiting for quota keeps its own executor label.
Preserve snapshot indices as reader addresses across regrouping.

Show the daemon's [worker counts](07-event-delivery.md#run-diagnostics)
once per live turn and in expanded details. Label serial constraints,
verification-only work and active resource holders. Omit unavailable
peaks and keep a queued or uncertain worker distinct from a running one.
A summary must not change the selected job's address.

Keep native `Subagents` separate from workers and delegated job cards.
Render the attempt's child count and one row per reported child with its
ordinal, state or current step, and observed token count. Use known roles
and tool counts when space permits. Never display native task names or
infer counts from the architect's usage. Mirror live rows once at the
last matching console dispatch, or as a project link for a direct start.
Keep older turns compact until expanded. Use the same labels in Activity.
Mark a confirmed continuation as `Resumed` when space permits. Count
only current children in `Subagents` and `Running`. Show rows with
`previousSession: true` under `Previous session` with their number,
`○ Not resumed` and optional safe title. Omit token and tool columns for
these rows. Keep each nonempty group's count when folded. A confirmed
restart moves the same slot to the current group. Keep an unmarked
unknown child in the current group as `? Unconfirmed`.
Prefer a fresh native summary, then an explicit public progress update.
Show the [names](16-architect-turns.md#names-in-public-progress) in them as plain text
and leave out the markers of [emphasis](16-architect-turns.md#emphasis-in-public-progress).
The latest update and the history draw the emphasis, also where they wrap.
Both expire after two minutes, even if token counts keep changing.
Fall back to the display title and command summary, then a known
operation, then Running. Drop optional fields and shorten captions by
terminal cells while preserving the status and token count.

Show `Recorded by an earlier version` when the snapshot marks a run
with `earlierVersion`. Apply the [historical timeout rule](16-architect-turns.md#questions-and-history)
in full details, compact cards and activity. Keep unlinked legacy entries
readable. Never use message text to identify a run.

Delegated assignments and child reports carry typed provenance from the
daemon and collapse into one evolving compact card per child in the normal
subject transcript. The card shows executor/platform/model, phase, current
operation, retry or recovery state, last progress and next scheduled check.
Press Enter on a subject to inspect the full recorded assignment, full
report, absolute UTC check times, diagnostic decisions and bounded tool
history. `Space f` shows the same bounded activity details on demand and
marks cached state as stale while offline.

Show the admitted effort on the card and its effective task tier in
details. A recovery can name the preceding job, planned action and
workspace comparison. Display only reported usage, with last-response
counts separate from totals. Suppress last-response counts on a gap.
Omit absent fields for older workers.

Keep executor waits distinct from architect quota waits. Show the pending
route, model and retry time in run details. Once admitted, show the native
target, emergency use and recovery trials even when a local selector
supplies its own explanation. See [executor routing](14-executor-routing.md).

Show open batch members on the console and in project history. Resolve
each card by subject, parent and child. Use the [job controls](07-event-delivery.md#batch-job-controls)
only when advertised. Keep `Space j` drafts pinned through a reconnect,
never converting them to a parent send. On a selected project card,
`Space x` cancels one job. `X` addresses the parent.

## Usage

Group [Usage](../guide/executor-routing.md#inspect-usage) by architects,
executor accounts and executor platforms. Give each reported model group
its own header, age, state and windows. Keep Antigravity's Claude/GPT group
separate from the Claude Code card. Keep account frames visible
while scrolling and repeat the header when a detail row still fits.
Show the age of the last successful check on each account. Omit a normal
status label and hide unlimited counters without recorded use. Round
amounts only for display and distinguish small positive balances from zero.

Keep selection by adapter and group or by account ID across refreshes.
Give only the selected frame the console and input panel focus border.
Keep titles unchanged without an arrow or selection background. Dim the outer border while cards are present.
Reveal the selected frame and the next title when space permits. Page through
oversized frames without skipping rows. Capture manual refresh targets at
keypress. During a refresh ignore further refresh keys while allowing
navigation and closure. For a manual batch, query each source once with
at most four requests in flight. Show Refreshing in the affected headers
in place of the age. Merge only the requested source from each response
so a late reply cannot revert another card. Preserve failed snapshots
and show the error on the affected cards. Allow 20 seconds for polls and architect queries and 65 seconds
for full and account queries. Keep the snapshot visible on failure.

In the NORMAL reader, use `J/K` to move by visible message or card and
`j/k` to move by visual line. Keep selection and input controls separate.
Never expand folded content or count skipped rows as read during a jump.

Use the optional [timeline](07-event-delivery.md#read-state) for the
console. Show the project status in its own request, including pending
worker and session constraints. Do not append unrelated cards. Collapse
direct project turns by default. In the console reader `z` inverts only
the selected turn, retaining the choice by durable ID across refreshes.
Read excerpts, inbox rows, goals, failures and activity samples
[without the marks of their Markdown](17-native-client.md#interaction).
Keep the original entry available to Enter and the question dialog.
Display the other active session count in the project heading when present.

Count running children by their admitted platform from the live run
snapshot. Suppress activity while offline. Combine idle, healthy platforms
only when no platform or model has a block, trial or scheduled retry.

## Interaction

Use [the question dialog](../guide/terminal.md#answer-a-question) for
choices and confirmations. Enter alone must not select a default. Page
by the visible body height with one line of overlap and require the last
page before sending a selection. Bind the displayed item by identity
across refreshes. A dismissed dialog preserves its question. A custom
text answer uses the ordinary draft, preserving its original recipient.

Offer `?` and `+` only when the notice advertises `replyOptions`.
Keep the mode with the draft even while replacing its entire text.
Show the mode in the editor or confirmation heading. On a preview
require a separate `Y` after mode selection. Revalidate the address
on send and keep a stale draft for review.

Show separate decision, unread and running counts in the header and inbox.
Cycle nonempty inbox groups with Ctrl+J/K. Running rows open subjects and
cannot acknowledge notifications. A muted decision still leaves a waiting
or uncertain state visible. In the
[inbox and subject lists](../guide/terminal.md#work-through-the-inbox),
bind `i` to a single displayed revision. Open the filtered list for a
subject with several items. In the inbox, `g` toggles ignored reminders.
Preserve selection by identity and require a new selection after removal.
In the inbox, R captures unread reply IDs for the selected subject and A
captures all current unread reply IDs. Reuse individual read receipts,
exclude reviews and decisions and never include later arrivals.

Track successfully drawn foreground rows by reply ID, surface and width.
A console reply must match its source and a finished direct, managed or
clarifying exchange with the same answer. A console mirror must
match the original project entry by ID, run, owner and text. Require
continuous coverage from heading to end with the final interval stable
for at least 300 ms. Skip clipped tails, selections, covered readers,
unfocused clients, offline snapshots and hidden or copy-mode tmux panes.
Check pane visibility off the input thread. Never auto-read a decision
or a review. Opening an ordinary item or informational failure from the
inbox keeps a visit until it is read, leaves the inbox, or the user leaves
the conversation or opens another item. Scroll to its entry once the entry
exists. The visit reads the item once a pane check confirms any recent
frame that showed it in an unobscured, focused and online view, even after
later draws or snapshots. A hidden, blurred or offline view only postpones
it. A write without an answer goes again after 1, 2 and 4 seconds while
the visit lasts, and the daemon's refusal ends it. Coverage keeps its own
rules. Opening a source link still requires coverage.
Exclude folded excerpts. A mirrored result retains its original address.
Apply the same coverage rules to a complete live reply with a daemon
read address, even when the inbox is empty. A posted reply is an ordinary
entry of the conversation. Render any other live reply once above the
current card in the expanded console turn and project reader. Ignore
stale attempts, truncated previews and already acknowledged addresses.

## Reading and copying

Ctrl+K from the draft returns to the transcript unless the user came
from a sidebar. Mark the current message with a configurable green bar
in its existing margin and emphasize its heading. Preserve status colors,
body styles and empty space. Only the cursor and an explicit selection
add backgrounds to the text. Moving down at the last line keeps focus
in the reader.
The reader operates on rendered text, including wrapped Markdown lines.
Keep a scrolled viewport anchored when the draft gains focus, while
typing and on incoming replies. An unseen transcript or one already at
the tail follows the latest reply. Returning to the reader preserves
the visible text and keeps the cursor on screen. Both views use
the same line breaks, and copying a line omits soft wraps.

On supported terminals, a full-width console or pinned reader can move
whole rows as it scrolls. The client restores the margins and updates
exposed rows, selection and cursor in the same frame. A floating preview
or a reader beside a sidebar uses the cell diff so scrolling never shifts
the surrounding content, even briefly. The cell diff also handles unknown
terminals, resizes, overlays, large jumps and changes cheaper to redraw.
Both paths use the same visual rows and read receipts.

On terminal families that support region scrolling, the client requests
synchronized updates (DEC private mode 2026) for each nonempty repaint.
This keeps the top and bottom of a sidebar change together even when a
large update arrives in several reads. Terminals that ignore this mode
can still show partial updates. Unknown terminal types receive the
ordinary cell diff without synchronization commands.

| Keys | Action |
| --- | --- |
| `h j k l` or arrows | Move the cursor |
| `w b e` | Move by word |
| `0` / `^` / `$` | Go to the beginning, first character or end of the line |
| `gg` / `G` | Go to the first or last line |
| `f` / `F` followed by a character | Find a character forward or backward |
| `v` / `V` / Ctrl+V, motion, `y` | Copy a character, line or column selection |
| `yy`, `y0`, `y$` | Copy the line or copy to a line boundary |
| `yiw`, `yi(`, `ya(` | Copy a word, the inside of parentheses, or the enclosing pair |

A column is a rectangle of screen rows and cells. Include every grapheme
it touches, so a wide character is never cut in half. Copy one line per
screen row, empty where the row is shorter. `$` extends the column to the
end of each row until the next horizontal motion. `j` and `k` keep the
wanted cell across shorter rows.

During a selection, keep the displayed logical lines, message
addresses and clock values fixed across motions and resizes. Rewrap the
same text to fit. Drain the event stream and keep only the latest accepted
snapshot. Honor sequence checks within each connection and reset the
sequence floor on disconnect. Capture the selected text before applying
the update on `y`. Esc resumes without copying. A frozen reader cannot
send commands against stale targets.

Suppress automatic redraws and read receipts during draft selection.
Keep recipient and removal checks current. Suspend background redraws
while tmux reports a pane in copy mode and resume on exit. Leave native
mouse selection to the terminal.

Copying uses OSC 52 or the tmux buffer. Clipboard forwarding depends on the
terminal and tmux settings. The client limits a single copy to 1 MiB.

See the [architect turn acceptance cases](16-architect-turns.md) for step
clocks, dedicated send keys and grouping by run identity.

## Writing and controlling work

Ctrl+J moves from the reader to the draft in NORMAL mode. Press it again to
enter INSERT mode. Use `i` or `a` to start typing, Alt+Enter for a newline,
Enter to submit, and Esc to return to NORMAL. A terminal must distinguish
Ctrl+J (line feed) from Enter (carriage return).

NORMAL in the draft follows vim for the [documented commands](../guide/terminal.md#read-and-reply).
An unfinished command such as `d` appears beside the mode and owns the
next key. An unsuitable key breaks it off without another effect. A
global shortcut, Enter or Esc cannot act through it. Motions rest on
characters. After Esc or a restart the cursor can rest after the last one.

Keep up to 100 undo steps for each draft in memory. Each step holds the text
with its recipient and unconfirmed send. Undo can then neither redirect
an answer nor repeat a lost request under a new identity. A sent message
and an explicit new recipient end the history. Undo stores the draft
like any other edit.

Show the mode twice. A filled label at the bottom left has one color for
NORMAL, INSERT and selections. The client draws a block cursor in NORMAL.
In INSERT it shows the terminal's own cursor as a steady bar at the
insertion point, which also places input method windows. Hide that cursor
under overlays and outside the draft. Restore the user's cursor shape on
exit, on errors and after a panic.

In a running subject with a nonblank INSERT draft and no selection, Enter
appends at the next step. Ctrl+E holds the message for the next turn and
Ctrl+X interrupts the current step to send a correction. For closed
input, show **stop & send** only on a matching `canStopAndSend` offer
and submit the distinct guarded mode. Otherwise a matching `canEndAndSend`
offer shows **end turn & send**. It can discard unfinished work, so the
first Ctrl+X arms and the second submits `endAndSend`. Keep ordinary Enter in the editor.
Check `features.send` and the current worker's `canInterrupt` flag. Offer only
supported actions in the editor and help. Consume both keys before editor and overlay
handling. Outside these conditions, including addressed inbox replies,
preserve the text, selection, clipboard and cursor. Ignore repeats and
releases. Keep End and NORMAL `$` for end-of-line movement.

### Stopping a run

Every stop sends one `runs/{id}/cancel` with a fresh `requestId`, the
observed `expectedStatus` and `expectedAttempt` (null before launch). The
target is the subject's unsettled batch parent, otherwise its active run
by the usual priority, so a delegated run stops through its parent.
Send nothing while offline, without a target or for an `uncertain` run,
which needs `Space r` first. Closing a tab or the client never stops work.

- `X` in the reader or draft of an open conversation in NORMAL stops with one
  press. `R` in the reader rotates its session. In Subjects and Activity
  neither key does anything, because the selection there can be another
  conversation than the open one.
- Ctrl+X in a preview or pinned conversation, in the reader or the draft,
  stops with one press when the draft contains no characters and nothing
  is selected. Line breaks count as text and retain the draft recipient
  across restarts. A whitespace-only draft neither sends nor stops.
- With a `canEndAndSend` offer and a held message, Ctrl+X on that empty
  draft releases the oldest held message instead. Two presses send
  `endAndSend` without text. While the turn is ending, further presses do
  nothing. If a queue receipt arrives before its input row, keep empty
  draft Ctrl+X inactive until the matching snapshot arrives. A stop
  would reject the message. `X` still stops the run.
- `x` without modifiers on the selected subject in the Subjects panel, or
  on a selected row of the inbox Running group, arms a stop bound to the
  subject, run ID, status and attempt. A second `x` stops only while these
  still match and otherwise arms the new target. Any other key, Esc, loss
  of focus or connection, an overlay change or a snapshot that changes the
  selection or target disarms it. Esc only disarms. A refreshed Subjects selection
  requires a new selection first.
- Ending a turn with Ctrl+X uses the same armed state. It is also bound to
  its purpose, sending the draft or releasing one specific held message.

### Conversations by project

The Subjects panel groups conversations by project. Subjects with
`general: true` belong to **General**, the others to the project in `key`.
With an older daemon the `cwd` is the key. A subject with neither stands
above the projects without a heading, and so does the console while one of
its notices is open.

- The heading is the name of the folder. If two headings would read the same,
  show the parent folder too.
- Order projects by the newest `last.at` of their conversations. General
  comes after all projects and **Archived** after General.
- Within a project put conversations that wait for the user first, then those
  with other work, then the rest by `last.at`, newest first. The order of the
  snapshot decides between equal or missing values.
- A heading is a row. Enter on it, or `z` on it and on the rows below, folds
  and unfolds the group. It shows the number of its conversations, and while
  folded also what waits for the user, is unread or runs. Folding is a view
  state. It lasts until the client ends and is stored nowhere.
- Above the projects one line repeats the counts of the header without the
  zeros. Use its short form where the words do not fit.

A conversation takes two lines. The first has the title and at the right end
its open decisions, unread messages and a mark while it runs, or else the
time since `last.at`. The second has the open question, the running step or
the state of the work, or else `last.text`. At its right end it says whether
the architect can hand work to Aeolus executors: **Can delegate**,
**No delegation**, or **Finishing jobs** while delegation is off and earlier
jobs still run. Without assignments there is no such label. Leave out the
second line if it has nothing to say. The left text gives way to what stands
at the right end, measured in terminal cells. If a project has the same title
twice, add a short ID to both.

Bind the selection to the row and keep it when a snapshot moves the row to
another place or group. If the row disappears, take the next one that is
left. Opening the panel selects a conversation, not the heading above it.

### Menu of a row

`m` without modifiers in the Subjects panel opens the menu of the selected
row. An entry does exactly what its key does in the panel, with the same
confirmation. List an entry only while it applies and the daemon offers it.

| Row | Entries in this order, with their keys |
| --- | --- |
| Conversation | Open `Enter` · Rename `r` · Delegation on/off · Conversation settings `c` · Mark as read `i`, only with an unread message · Stop `x`, only while it can be stopped · New conversation in this project `n` · Archive `a` · Delete `d` |
| Archived conversation | Open `Enter` · Restore `a` · Delete `d` |
| Project and General | New conversation here `n` · Fold or Unfold `z` |
| Archived | Fold or Unfold `z` |
| Console | Open `Enter` · Mark as read `i` |

**Delegation on/off** has no key. It shows the current value, opens the
settings and changes the switch there, where the result appears. Leave it out
when there is nothing to turn on. Delete has the danger color.

The arrows or `j` and `k` select an entry, Enter or its key runs it. Esc or
`q` closes the menu. Every other key does nothing. The menu belongs to its
row. Keep the selected entry when others come and go, and return to the first
one when it is gone. Close the menu when the row leaves the list, so that no
other row receives the action.

### Search of a side panel

`/` in Subjects or Activity opens a line of text above the rows. While it takes
the keys, every letter and Space belong to the text. Ctrl+H, J, K and L still
change the pane. The panel shows only rows that contain the trimmed text,
without regard to case.

- Subjects matches the title and the last folder of `key` and `cwd`. A text
  with a slash matches the whole path, which no row shows in full. A
  conversation in General matches the name of the group and never its folder.
  Folded projects and the archive take part.
- During this search headings name the group of a match and count its matches.
  They cannot be selected, and nothing folds.
- Activity matches the state, the request, the architect and the executors of a
  run. In the console tab it also matches the title of the conversation.
- The arrows move the selection while typing. Enter gives the keys back to the
  list and keeps the matches. An empty line closes instead.
- Esc, from the line or from the list, shows all rows. Another Esc goes to the
  reader.

Keep the selection on its row when the text changes, else take the first match.
A row that is folded away after the search leaves its heading selected. A match
that a snapshot removes counts as a changed subject, so the next one never
receives its key. Each panel has its own text. It outlives a preview and a visit
to the draft, ends when the panel closes and is stored nowhere.

### Conversation settings

When snapshot `features.subjects` contains `configure`, `c` without
modifiers on a selected subject in the Subjects panel opens the
**Conversation settings** overlay for that subject. A refreshed Subjects
selection requires a new selection first. An older daemon offers neither
the key nor its hint. The overlay shows the title and one **Delegation**
row: `On` when the subject has no `delegation` field and follows the
global policy, `Off` for `delegation: "off"`. When the snapshot reports
`delegationAvailable: false` and the switch is not off, the row reads
`Not configured` and the toggle is disabled. A switch that is off can
always be turned back on. One effect line follows the value. With
delegation off it reports delegated work in flight: a top-level run of
the subject with status `delegated`, or a child run with a `parent` whose
status is `running`, `queued`, `waiting_quota` or `uncertain`. Running
jobs then finish, unstarted jobs are withdrawn and the architect takes
over.

Space or Enter sends one `subjects/{id}/configure` with `requestId` and
`delegation` (`off` or `inherit`). Esc or `q` closes it. Every other key
is ignored and leaves the overlay open. Send nothing while offline. The
overlay shows `Saving…` and ignores further toggles until a snapshot
reaches the receipt's `throughSeq`. Display that snapshot's value even
if another client has changed it again. With older receipts, wait for
the requested value. A daemon rejection shows its text and keeps the
value. After a lost response, reuse the same `requestId` and body on
retry. Clear the retry prompt as soon as the snapshot shows the requested
value. The next press then starts a new change. The overlay
closes without a request when the subject leaves the snapshot. Closing
after turning delegation off with work in flight repeats the effect line
in the status row. The [row of the subject](#conversations-by-project)
names the state in words. Native subagents do not alter it.

### Rename a conversation

When snapshot `features.subjects` contains `rename`, `r` without modifiers on
a selected subject in the Subjects panel opens the **Rename** overlay. With an
older daemon `r` asks for an update and sends nothing. The console, a heading
and an archived row have no name to change.

The overlay has one line with the current title. If `naming` is `manual`, the
choice **Use an automatic name** stands below it, and Tab and the arrows switch
between them. Enter sends one `subjects/{id}/rename` with `requestId` and
either `title` or `automatic: true`, then closes the overlay. Esc closes it
without a request. A pasted line break becomes a space. The row changes only
with a snapshot.

- Refuse an empty name with a hint.
- A refusal of the daemon or a missing connection keeps the text and shows
  the reason in the overlay.
- After a lost response, Enter repeats the request with the same `requestId`
  as long as the choice and the name are the same.
- Close the overlay when the subject leaves the snapshot, or when the
  automatic name is selected and `naming` is no longer `manual`. Enter would
  otherwise save the text that the user had left.

### Delete a conversation

When snapshot `features.subjects` contains `delete`, `d` without
modifiers on a selected subject in the Subjects panel opens the
**Delete conversation** overlay and reads `subjects/{id}/deletion` in the
background. With an older daemon `d` asks for an update and sends nothing.
The console cannot be deleted.

The overlay shows, in this order, the title, the directory, what is deleted
and what stays. Deleted are messages, runs and results, waiting messages and
questions with their number, and native sessions with their client and
number. The project directory and its Git history always stay. For a
conversation in General the line names its folder instead, which
[goes if it is empty](12-session-management.md#archive-and-delete). So do
sessions opened outside Aeolus, sessions that their client cannot delete and
worktrees with local work, each with its path and branch. Leave out a line
that has nothing to say. If there are sessions from outside Aeolus, `a`
includes or excludes them. They stay unless the user includes them.

Only a capital `Y` confirms, and only after the last line of this preview was
on the screen. It sends one `subjects/{id}/delete` with `requestId`, `stamp`
and `adopted`. `N`, Esc and `q` close the overlay. `j`, `k`, PageUp and
PageDown scroll it. Every other key does nothing, also `d`, `y` and Enter.

- With `blocked` the overlay names the reason and the way out. `Y` does
  nothing and `r` reads the preview again.
- After a refusal show the daemon's text and read the preview again. Every
  choice starts again with it.
- A held key arrives as separate presses. Ignore a `Y` within one second of
  the one before, so that it never confirms a preview the user has not seen.
- After a lost response, `Y` repeats the request with the same `requestId` as
  long as the preview and the choice are the same.
- One deletion runs at a time. Closing the overlay does not stop it. Its
  result appears in the status row.

The row stays until a snapshot no longer has it. The deletion then closes the
tabs, previews and drafts of the conversation and leaves the user in the
panel. The row that moves up is not selected for `d`. The user has to select
a row with `j` or `k` first, however often `d` is pressed.

### Archive and restore

When snapshot `features.subjects` contains `archive` and `restore`, the last
group of the Subjects panel is **Archived** with the number of rows in
[`archived`](07-event-delivery.md#archive-and-restore). Hide the group when
the list is empty, and hide everything below with an older daemon. The group
is folded when the client starts. It folds and unfolds like a
[project](#conversations-by-project).

List the conversation archived last first. A row has the title, the time
since the last activity, the number of unread results and the directory,
shortened from the left to fit.

`a` without modifiers sends one `subjects/{id}/archive` for a listed subject
or `subjects/{id}/restore` for an archived one, without a question, because
either can be taken back. The row changes its group only with a snapshot. The
status row then names the conversation, and after an archive also the way
back.

- A user who archives the open conversation in the panel stays in the panel.
  Otherwise follow the rule for a subject that another client archives.
- Show a refusal in the daemon's words in an overlay titled **Not archived**.
  If the user has left the panel, show it in the status row.
- Ignore an `a` within one second of the one before on the same subject. A
  held key must not archive and restore in turn. Like `d`, the key needs a
  new selection after the selected row has moved.
- The console cannot be archived. Offline, send nothing and say so. After a
  lost response the next snapshot shows the result, and `a` can be repeated.

Enter on an archived row opens the **Archived conversation** overlay. It
shows the title, the directory, the last activity, why the conversation is in
the archive and the number of unread results. For the timer the reason names
the days without activity, for a user the time. Leave the reason out if the
daemon sends none. The messages are not in the snapshot. Say that they are
kept and that a restore shows them.

`a` restores the conversation and opens it once a snapshot lists it. `d` goes
on to the overlay above. Esc, `q` and `N` close the overlay. It also closes
when another client restores or deletes the conversation, and the status row
says which. A restore requested before closing still happens and opens
nothing.

Translate the daemon's line about the number of archived conversations and
its [questions](03-mainstage.md) about an archived one with their fixed
choices, also in the inbox and in a folded turn. Do the same with its question
for the place of new work and the choice **General**. A pressed choice reads the
same in the transcript. Titles, paths and the user's request stay as they
are. The deletion question alone has the danger color. All clients share
these rules through `tests/fixtures/archive.json`.

### New conversation

When the snapshot lists `profiles`, `n` and `N` in the Subjects panel start a
conversation. Both pin the console draft to `projects/create` with a place,
switch to the console and enter INSERT. A console draft with text, or with
another recipient than a new conversation, stays unchanged and the status row
asks to send or clear it first.

- `n` without modifiers takes the place from the selected row: the `cwd` of a
  subject or the directory of a project.
- General is a place without a directory. Every conversation gets its own
  folder there, so `n` on General or on one of its subjects sends
  `general: true` and never the folder of the selected subject.
- `N` opens the overlay **New conversation** with a line of text and a list.
  Without a path the list has General and the known projects whose name or
  path contains the text. General needs `general` in `features.projects`.

Text that starts with `/` or `~` is a path. When `features.projects` contains
`directories`, read `directories?path=` for the part in front of the last name
and list the folders that begin with that name. Read a directory once while
the user types in it, in the background, and ignore the answer for any other
directory. Tab completes to the only match, to the selected one, or as far as
all matches agree. On a project Tab continues with its path. The arrows select
a row. Enter takes the selected row, or asks the daemon for the typed path and
uses the directory in its answer. A refusal stays in the overlay with the
text. An older daemon completes nothing and receives the path as typed.

The editor title reads **New conversation in** and the place. A directory is
shortened from the left to fit. Enter sends `projects/create` with exactly
`requestId`, `text` and either `cwd` or `general`, also when the console model is disabled, then opens the returned
`subjectId`. Ignore snapshots older than the creation receipt or the latest
snapshot on this connection. A current snapshot can still retire the view.
A rejection or lost response keeps the draft, the recipient
and the retry identity. Ctrl+X and Ctrl+E do nothing for this recipient
and it never becomes `mainstage/send`. Emptying the text by editing keeps
it. Esc on the empty draft in INSERT clears it. A restored draft keeps the
place. An earlier terminal does not know a draft for General. It keeps the
text and refuses to send it. Ordinary console and subject sends never carry
`cwd` or `general`.

### Hint bar

The right side of the bottom status row shows the keys of the focused
pane, from one provider, highest priority first. It depends on focus
(Subjects, Activity, reader, draft in NORMAL or INSERT), console or
conversation, preview or pinned tab, the stop target, an armed stop,
advertised `features` and the connection. Show a hint only when its key
acts in that state. Stop hints need a stop target that is not
`uncertain` and a connection. An armed stop leads with
**x again to stop · Esc cancel** or, when ending a turn,
**Ctrl+X again to end · Esc cancel**. The status segment on the left keeps
priority. Hints use the remaining cells, measured after translation, and
drop from the lowest priority without wrapping or overlapping it.
Overlays, prompts and the Space menu keep their own hint lines and the
bar shows no pane hints while they are open. Send-mode hints, and
Ctrl+X stop while typing into an empty draft, stay on the editor border.

Display elapsed time on architect and executor cards in whole seconds.
Add minutes at 60 seconds, hours at 60 minutes and days at 24 hours.
Keep lower units even when zero, as in `1d 0h 0m 0s`. Scheduled check
countdowns and quota resets use their own rounding rules.

Show Last progress in running architect summaries and details, including
reviews. Use only `activity.lastProgressAt` from the current turn. Show
unknown when evidence is absent or predates a confirmed correction.
Keep delegated work on the executor card.

Match external waits by attempt. Show the reason and UTC deadline in the
project and Activity, and once per linked console run. Update remaining
or overdue time locally. Route the overdue form through its inbox address,
including custom drafts, independently of the native input channel.

Use the matching attempt's interrupt timeline to split the summary at
each confirmed correction. Show interrupted time above the new input.
Time the correction separately from client shutdown and retain total
time in details. Render a provisional reply only while the same worker
is finishing. With no timeline retain the original run grouping.

During delegation or queued review, offer Enter and Ctrl+E for the
next turn only with `queueAfterReview` and queue support. Keep a draft
on an older daemon that cannot accept the delegated send.
During delegation offer Ctrl+X only with interrupt support and a
`directionTarget`. Warn that the job may stop. Pin the child ID and
attempt as well as the parent. Show an ongoing decision or question on
the job card and address clarification replies to the exact inbox item.

Pin the delivery mode, run and attempt with the saved request identity
before sending. Never change the recipient or mode on a lost response.
Use the [message states](16-architect-turns.md#delivery-while-running)
for live and held input. Show pending answers by run state. Project answers follow their mirrored question in the console without adding a second inbox item.
Keep the text on rejection or uncertain delivery.

Send a request with a project path from the console to start work. After
dispatch, press Enter in the console reader to open the selected linked
subject. Follow the exchange or mirrored entry ID, including older
messages. An unlinked reply cannot select a different topic. In an open
conversation use `R` in the reader to request session rotation and `X` to
request cancellation.
Esc dismisses a preview. Use Ctrl+C to quit the client. See
[recovery](01-runtime-and-control.md#recovery) if the daemon disconnects
during submission.

## Reader redraws

Keep the foreground and background layouts separate. Reuse them during
cursor movement and selection. Rebuild on width, detail, connectivity or
content changes and refresh live times locally. An inbox count change alone
does not invalidate history. Cache Markdown only for matching message ID,
source and width, within a bounded in-memory budget. Locate the first
visible row by cumulative wrap heights and start at its grapheme offset.
