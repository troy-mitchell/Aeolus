# Browser workspace

The desktop and phone views share the terminal's daemon. Closing a browser
leaves work running. Open **Projects** on a phone to find a conversation,
or pick one from the sidebar on a desktop.

An empty console offers **New project** and **Search**. You can also
type your first message directly. A connection indicator stays in the
activity panel or beside the conversation. If the connection drops,
the browser keeps trying. Choose **Reconnect** to try sooner. It checks
the current state without repeating a command.

The sidebar counts **Needs you** and **Unread** separately. Select either
count to expand its notices in place or **Inbox** for the full list,
including ignored decisions. Beside a project, select the question mark to
answer a question or the blue dot to visit an unread reply. A project keeps
its place in **Running**, **Waiting** or **Idle** while it has notices.
A new reply and work in progress can belong to the same conversation.
On short screens, **Usage**, **Settings** and the light or dark mode switch
share a row. When only their icons fit, hover to see their names.

From the console a project
[opens above it](#look-at-a-project-from-the-console). Inside a project the
sidebar takes you straight to the next one.

The right **Activity** panel follows all active projects in Console, Inbox and
Settings. In a project it shows that conversation alone. Select a run to open its conversation, or its details if you are
there already. Select a native helper or worker to inspect its current attempt.
Its details can also stop or redirect the work and lead to its conversation.
The clock at the top of the panel and **Actions → Activity history** open older
runs. It starts with the latest 20. **Earlier runs** shows more of them. Use
Ctrl+K or Command+K to find a title, directory or message. The search begins
with the projects you used last. After typing, choose **All**, **Projects**
or **Messages**. The arrow keys move through the results and Enter in the
field opens the first one. Clear the search to return to recent projects.

The browser's Back and Forward buttons move between the places you opened, and
a conversation [continues where you left it](#continue-reading). Back closes an
open dialog, project or drawer first. The address names the place, so you can
reload or bookmark it.

On a wide screen, hide either panel with the button in its upper corner to
give the conversation more space. The browser remembers it. The same button
in the header brings the panel back.
On a phone, switch between **Projects**, **Console** and **Activity** at
the bottom. The round control beside them starts a project, writes a
message or opens the history. Tap **Write** to type. The down arrow folds
the composer without sending. Tap **Draft** to pick up where you left off.
While writing, the panel buttons move to the header. Tap the selected
panel tab again, swipe back or press Esc to close it. A project, Inbox and
Settings have a back arrow. A sheet, a panel covering the conversation
or a text selection pauses automatic reading. The interface respects
reduced motion.

While the left panel is closed, its button shows how much waits for you: the
open decisions and the unread replies in one number. In a project the arrow
back shows it. It is amber while a decision is among them and gray for replies
alone. Above 99 it reads `99+`. Ignored decisions do not count. The browser tab
shows the same number before its title, such as `(3) Aeolus`, and an amber dot
on its icon. Both go when nothing waits and when you sign out. While the
connection is lost, they keep the last number.

Open **Settings → Environment** to see the running daemon's local checks
for Fast, architects and optional executors. A check that failed names its
repair command. The checks never start an inference or refresh a login.
Use **Refresh** to check again. A failed refresh keeps the previous results
with their update time and a warning. Use `aeolus doctor` on the host to
check settings for the next start.

The browser loads Instrument Sans, Geist, Geist Mono and Lucide assets locally, including
in the Linux package. Open **Settings → About** to read their licenses
under **Third-party licenses**, separately from the Aeolus license.

## Start on loopback

The Linux release includes the Web UI. After [setup](setup.md), run
`aeolus web enable` for loopback, or `aeolus web enable 127.0.0.1:8769`
with a chosen local port. To turn it off use `aeolus web disable`.
These commands update the settings for the next daemon start. They
leave the current listener and token alone.

[`aeolus web status`](#check-the-web-ui) shows what the running daemon
really serves. Setup (including `--check`),
`aeolus web enable` and `aeolus doctor` check the existing token file
and can detect a conflicting IPv4 listener on Linux when procfs is
available. You can keep a port already used by the current daemon.
The address is only reserved when the daemon starts.

In a source checkout the next start also
[builds the browser client](#build-the-client-in-a-checkout). You can also
edit these keys in the configuration directly.

```json
{
  "web": { "enabled": true, "listen": "127.0.0.1:8769" },
  "ui": { "language": "en" }
}
```

Web access is off by default. The default listen value when enabled is
`127.0.0.1:8769`. Check `./bin/aeolus status` for active work, pending inputs,
unresolved runs and queued exchanges. Wait for idle and pause new submissions
before restarting.

```sh
pnpm install --frozen-lockfile
./bin/aeolus daemon restart
./bin/aeolus web status
cat "${AEOLUS_HOME:-$HOME/.local/state/aeolus}/web.token"
```

Open <http://127.0.0.1:8769/> on that machine. Enter the token in the
**Connect to Aeolus** form. The eye button reveals what you typed.
Remembering the device is off by default. Keep the token out of URLs, terminal recordings, screenshots and logs.
A token holder can read conversations and submit work with the daemon user's
permissions. Treat this as private single-user access.

Select **Connect** once. The button stays disabled while the daemon
checks the token. **Loading conversations…** means the browser has begun
receiving the workspace. A tab with a saved credential checks it directly.
If the daemon is unavailable during startup, **Retry** keeps that credential
and reads the workspace again. **Use another token** clears this tab's
session, and in a remembered browser that of every tab. An invalid token
returns to the login form with an error.

The server accepts IPv4 loopback and an explicit address in 100.64.0.0/10.
For remote use, select only a local interface on a trusted, encrypted
private network. Restrict incoming traffic to your own devices. The address
range alone supplies no authentication or encryption. The server uses
HTTP and WebSocket without TLS. Use the configured IP and port directly.
Wildcard addresses, foreign origins and other Host values are rejected.
An unavailable address or port prevents startup. Disable Web access or
correct the address before restarting.

The daemon generates a random token in the private state directory. It
survives restarts. To revoke access, stop at idle, move `web.token` to a
private backup outside the state directory and start again. Connect with
the new token. Do not reuse the previous credential.

## Build the client in a checkout

A source checkout with Web access enabled builds the browser client when it
is missing, damaged or older than its sources. This happens before a daemon
starts, whether you run `./bin/aeolus`, `daemon start`, `daemon restart` or
`daemon` in the foreground. A release contains the client and never builds.
Neither does a checkout with Web access disabled or with a matching client.

After you update the sources, run `./bin/aeolus daemon restart`. A daemon
that already runs keeps the client it loaded. Opening the terminal or
running `daemon start` neither builds nor restarts it.

| Situation | What happens when the build fails |
| --- | --- |
| No daemon runs | A warning shows the last lines of the build. The daemon starts with the earlier client, or the page explains that there is none. The terminal, the mobile app and the API work. |
| A daemon runs and you restart it | The restart is cancelled with an error. The daemon keeps running and serves the same client as before. |

If you need the new daemon more than the new client, stop the daemon and
start it. That start only warns.

The first build downloads the locked dependencies of `app/` and can take a
few minutes. You can also
[build it by hand](maintenance.md#build-the-browser-client) beforehand.

## Check the Web UI

`aeolus web status` compares the saved settings with the running daemon.
Then it requests the page and every file of the client from the address, like
a browser. The files on disk do not count, because the daemon serves what it
read at its start. Each request ends after five seconds.

| Client | Meaning | What helps |
| --- | --- | --- |
| `current` | Every file arrived intact and matches the sources, or the installed release | |
| `outdated` | The sources changed after this client was built | `aeolus daemon restart` |
| `restart` | The matching client is built, but the daemon still serves another one | `aeolus daemon restart` |
| `missing` | The daemon started without a client | `aeolus daemon restart`, or reinstall a release |
| `damaged` | A file is missing, empty or changed since the build | `aeolus daemon restart`, or reinstall a release |
| `foreign` | Another service answers at the address. Do not enter your token there. | Choose another port with `aeolus setup web` |
| `unreachable` | The listener does not answer or stopped halfway | `aeolus daemon restart` |
| `stopped` | The daemon is not running and nothing uses the address | `aeolus daemon start` |
| `off` | The daemon has no browser listener | `aeolus web enable`, then restart |
| `unknown` | An older daemon cannot report its listener | `aeolus daemon restart` |

`aeolus web status --json` returns the same. `configured` holds the settings
and `active` the listener with its authentication mode, or `"stopped"` or
`"unknown"`. `restartRequired` tells whether the two differ. `address` is what
was checked, `daemon` has the state, version and commit, and `client` the state
above with `reason`, `action` and `build`, the digest of the sources that the
served client names. The command never prints the token or sends it anywhere.

## Remember a browser

By default, the token stays in tab session storage. Reloading that tab or
restarting the daemon keeps you signed in. A separate browser normally
needs the token. Drafts and unconfirmed messages then end with the tab.

On a private device, select **Remember this device for 30 days** before
connecting. Other tabs in that browser profile can then open the same
address and port. The browser saves a separate device credential, split
between site storage and an HttpOnly cookie. It needs both. The 30 days
start when you sign in and do not extend with use. Clearing site data,
changing the address or replacing the daemon token requires a new login.
Only use this option on a trusted, encrypted network. Sign out before
handing a device to anyone else.

A remembered browser keeps drafts,
[unconfirmed messages](#if-a-message-is-not-confirmed) and
[reading places](#continue-reading) after you close the tab. The next tab
shows the newest draft of each conversation. Once you send or clear it, it's gone
in every tab that only showed it. A text that you typed in another tab stays
there. If you repeat an unconfirmed message in two tabs, the daemon runs it once.
Signing out in one tab erases all of this in every tab, and so does a revoked
or expired device. The language, the appearance, hidden panels and the switch
for [single keys](#keyboard-shortcuts) stay.

Open **Settings → General** to see how this browser is signed in under
**Access**. Select **Remembered devices** for the short ID, sign-in time
and expiration. Refresh that list to see changes made in other browsers.
**Sign out** asks first. It revokes this browser's remembered access and signs
out other tabs using that grant. A tab signed in separately with the main token
keeps its own session. To revoke another device, sign in with the main
token without remembering it, for example in a private window. Match its
short ID and sign-in time, then select **Revoke**. If the answer is lost,
the device stays in the list with **Retry**. Check the list after
an offline sign-out if the browser could not confirm revocation.
Up to 32 unexpired grants can coexist. At the limit, sign in without
remembering the device and revoke an old grant first.

## Temporary network access

Only on a trusted Linux tailnet, restrict the port to your devices first.
For one daemon lifetime, set `AEOLUS_TRUST_TAILSCALE` on the restart command
to the exact configured IPv4 address and port. The address must belong to
`tailscale0`. An absent or mismatched value keeps token authentication.
In this mode every reachable peer in the Tailscale IPv4 range can read and
control projects without signing in. Host and origin checks still apply.
The browser keeps drafts on this page too, and there is nothing to sign out of.
Clear a draft or the site data to remove it. Restart normally to require the
existing token again. Keep the variable out of shell profiles and service
settings.

## Work with conversations

- **Console** sends requests to the configured fast model. A block below the
  request [shows what the console does](#watch-the-console-work) until it
  responds. The card of the project takes its place after dispatch. The console
  also shows direct project messages in submission order. Each request keeps its
  replies and progress, even when a newer request finishes first.
  A [card](#follow-a-turn) shows the work of a turn until it is over. Then
  one line gives its state and duration. A failed turn is red and says why.
  Project turns start folded. Each card shows the request above its
  result or current state and job count. Select the icon to expand it.
  The project link shows the title. Its tooltip and accessible name
  include the folder. Tables, lists and headings in a preview appear as
  plain text. Press the request or use **Expand turn** or **Fold turn**
  to change one turn in this tab. The pressed row stays in place. Press
  the result to read the whole reply in its project. **Actions → Fold all** and
  **Unfold all** change every turn on the page and keep your place. Select
  the project name beside the request to open the original message. Reading
  a folded excerpt leaves its reply unread.
  If you're reading at the bottom, the last message stays visible when
  the window resizes or text arrives. A new reply that is longer than the
  window shows its beginning. Scroll up to stay where you are. The
  round button returns to the latest message. A divider marks each day.
  Messages show their local time where available. On a desktop, hover
  or focus a message to show Copy. Hover a preview for the full text.
  Existing console
  management operations, such as renaming or archiving a conversation,
  still follow the daemon's confirmation rules.
- **New project** requires a directory on the daemon host and an initial
  message. Below the field it offers directories that already have a
  project. Select an architect to see its configured model. Choose a
  supported reasoning level or keep the configured default. Later sends
  cannot override the model. The editor shows the running model or
  the [next configured model](configuration.md#per-architect-models) when
  idle. The actions menu shows it too and can request session rotation.
  Multiple conversations can run in the same checkout. The project editor
  shows the number of other active conversations sharing that workspace.
  Coordinate edits to shared files or use separate worktrees.
- **Send** uses the normal project input path. The field is empty at once, and
  your message stands in the conversation with **Sending…** until the daemon has
  it. You can write and send the next one meanwhile. They arrive in your order.
  With a mouse or a touchpad, Enter sends and Shift+Enter inserts a newline. On
  a touch screen Enter inserts a newline and Ctrl+Enter or Command+Enter of an
  attached keyboard sends. Queue and Interrupt appear only for
  eligible turns. In a project, selecting the recipient under the field
  returns to the cursor in your draft. Ctrl+E queues and Ctrl+X interrupts
  with a nonempty focused draft and no selection. While a project works and the draft is
  empty, the send button stops the turn. It asks first and names the task.
  Ctrl+X in the empty draft does the same, or runs your oldest queued message
  next if the client offers that. Text of any kind, even a space, keeps both
  from stopping, and Enter never does. The console has no such button. A
  delegated interruption asks the architect to decide whether to stop the
  child. If the client has closed input and **Stop and send** appears, that
  action or Ctrl+X authorizes
  stopping the client and its process group. The correction runs first
  after a confirmed exit. If a question arrives during shutdown, answer
  it separately. The correction stays queued. **End turn and send** appears
  when stopping could lose unfinished work. After a confirmation it
  [cancels the turn with its background work](terminal.md#end-a-turn-that-no-longer-reads-messages)
  and runs your message next. A queued message offers **End turn and send
  now** instead of a new draft. **Queue** leaves the client running. With **Input closed**,
  ordinary Send is disabled and Enter preserves the draft. The activity
  panel keeps showing current work separately from input availability.
  Once a correction starts, its activity card uses a fresh timer. The
  earlier card stays with its message as **Interrupted** or **Superseded**
  if the earlier command had already finished. Queued requests wait below
  the live work in the project view.
- **Activity** shows runs, delegated jobs, observed progress and declared
  waits. Turns that wait stand below those at work, with their reason. The
  number in the heading counts only turns at work. The **Background
  commands** count can stay visible after a launch tool returns. Read the
  [timing breakdown](terminal.md#diagnose-a-delay).
  Open a card inside its project for the assignment, result and bounded tool
  history.
  The figures in **Run details** show elapsed time, tools that finished
  and reported output tokens when available. Tool failures count as
  finished calls. Open calls stay in the activity list.
  **Activity history** groups runs by local date. **Search activity** filters
  all runs in that view by project, task or agent before paging the results.
  When you amend or redirect a job, check its name, project and task above
  **Instructions**. Your message stays addressed to the selected job even
  if the list changes while you type.
  The interface displays snapshots and published previews. It cannot
  manufacture token-by-token output from a client that only returns a
  final answer.
- **Inbox** lists decisions first, then reminders about quiet work,
  ordinary unread replies and ignored questions. Open a decision to review
  its prompt before approving or answering. The arrow keys move between the
  offered answers. **Mark all read** settles one reply after the other and
  stops at the first that fails. A reply
  becomes read once you have scrolled from its heading through the end and
  paused there for 300 ms in the focused tab. Jumping past unseen text
  keeps it unread. Replies appear while the task is still running and
  follow the same rule. A task has at most one unread reply: the newest
  answer to one of your messages, and in the end the final report. A
  reply that you read early stays read across devices if it is the final
  report. A truncated **Reply preview** leaves the full reply unread.
  Nothing counts as read while text is selected or a
  dialog or drawer is open. Opening a reply or a failure from the
  sidebar or this list reads it after the same pause, without scrolling.
  A failure opened any other way stays unread until you select **Mark
  read**, which also works on any reply. Ignoring a decision
  leaves its underlying work intact. A **Quiet** reminder appears on the
  running project. Open it to inspect the step or use **Dismiss reminder**
  to clear that reminder while the project continues.
- **Usage** opens from the left panel and from the
  [bars in the header](#see-what-is-left) of the console.
  The overview ring shows the first measured limit in the list. Check
  the name and period inside the ring. Each other limit has its own
  reading. Switch between architects and executors without another request.
  **Compact list** shows all sources without the overview. Select
  **Show overview** to bring it back.
  Refresh a card or use Refresh all. A provider refresh
  can update several groups at once. Missing observations are unavailable.
- **Settings** stores [browser preferences](configuration.md#browser-preferences).
  Choose **General** for appearance, language, the
  [single keys](#keyboard-shortcuts) and sign-out.
  About shows daemon version and commit, links to the repository and
  opens the root LICENSE read during daemon startup.

Reconnecting fetches the latest state and repeats no message by itself. Keep an
uncertain answer in the dialog of a question unchanged, and the daemon records
it once. A different question requires an explicit new answer. Signing out erases
drafts and unconfirmed messages.

### If a message is not confirmed

If the answer of the daemon gets lost, the browser asks for the latest state. It
usually finds your message there. **Not confirmed** below a message means that
the daemon does not know it or does not answer.

- **Send again** repeats it. The daemon runs it once, even if the first attempt
  had arrived after all.
- **Edit** puts the text back into the field. Look at the conversation before
  you send it, because the first attempt may have arrived.

Messages that you wrote after it show **Waiting for the message above** and leave
once you have decided. Aeolus never repeats a message without you. An unconfirmed
message is still there after a reload. If the daemon refuses a message, the text
returns to the field in front of what you typed meanwhile, with the reason.

### If a task has not begun

A task can wait for other work in its directory or for its quota. A message that
you write to it meanwhile says **Not sent yet. It leaves this device when the
task begins.** Until then only this browser has it, and no other device shows it.

- Keep the page open. If it was closed or offline when the task began, the
  message leaves as soon as the page is connected again. Without a remembered
  browser it ends with the tab.
- **Edit** takes it back into the field.
- If you stop the task before it begins, the message starts a new one. Take it
  back first if you don't want that.

### Look at a project from the console

Press a card, the result of a folded turn, a project name or a project in the
sidebar, the inbox, the activity or the search. The project opens above the
console, at the right edge of a wide window. You read and write there as in
the full view, and the console stays where it is.

- Press **Close**, the area beside it, Escape or Back to return to the console.
  In the message field Escape leaves the field first, and the next one closes.
  On a touch screen you can also swipe down on the heading.
- **Open fully**, the arrow in the heading, gives the project the whole window.
  You stay at the same line, and your draft comes along. Go back for the
  console.
- The name in the heading opens the settings of the conversation. The mark
  beside it shows the state of the running task.
- Press the card inside the project for its details.

A project that is open above the console does not change the address. If you
reload the page, the console opens.

### Continue reading

A conversation opens at the line where you stopped, also after a reload and
at another window width. In a [remembered browser](#remember-a-browser) this
includes a new tab. The first visit begins at the first unread reply, or
at the end if there is none.

If you had read to the end and messages have arrived since, the first of them
is at the top, below the line **New since your last visit**. If you had stopped
further up, you stay there. The number on the round button counts the new
messages below. Press it once for the first of them and again for the end.

A link, the inbox and the search still open the message you selected. The
browser keeps these places itself and sends none of them to the daemon.

## Keyboard shortcuts

The letters are those of the terminal. Press `?` to see this list in the
browser. A resting mouse shows the key of a button beside its name.

| Key | What it does |
| --- | --- |
| `j` | Next message or project |
| `k` | Previous message or project |
| `z` | Fold or unfold the turn |
| `Enter` | Open the marked message or card |
| `i` | Write a message |
| `n` | Inbox |
| `u` | Usage |
| `e` | List of projects |
| `Ctrl+K` | Search |
| `?` | Keyboard shortcuts |
| `Escape` | Back to the messages |
| `Ctrl+E` | Queue the message |
| `Ctrl+X` | Interrupt with the message, or stop the task |
| `Ctrl+Enter` | Send the answer to a question |

The keys without Ctrl work while no text field has the focus, except for
Escape. Command does the same as Ctrl for the search and for an answer. If a
project is open above the console, the keys belong to the project. While a
dialog or a question is open, only its own keys and buttons work.

- `j` and `k` bring the beginning of a message to the upper edge and put
  a green frame around it. A folded turn and a running task card each
  count as one step.
  `k` also loads earlier messages. A message that you only pass stays unread.
  A press with the mouse removes the frame.
- Without a frame on the screen, `j`, `k` and `z` start at the upper edge.
- Enter on a marked message of the console opens its project there. Enter on a
  card inside a project opens the details. A message that is already in its
  place opens nothing.
- Escape in the message field returns to the marked message. The next Escape
  closes the project above the console. With text selected in the field, or
  with the single keys off, the first one closes it.
- `e` opens the list of projects, also a hidden one, and puts the focus on the
  open page. If a project is open above the console, it closes.
- While a row of that list has a frame, `j` and `k` move through the list, from
  **Console** to **Settings**. On phones the Console button in the dock
  still comes first. You can stop on either Inbox count and on the notice
  beside a project. The arrow keys work even with the single keys off.
  Press `i` to write. Escape closes the list on a narrow window or
  returns to the messages beside an open panel.
- Enter opens the row, and the next key is for what has opened. On the row of
  the open project it goes back to the messages. `e` leads to the list again.
  After a project above the console, you are back on its row. With the single
  keys off, the frame stays on the row.
- A project keeps the focus as it moves from Running to Idle. A new
  notice appears beside it. When a focused notice disappears, the frame
  goes to another row of the same project or to a neighboring row.

**Settings → General → Single-key shortcuts** turns off every key without Ctrl.
The browser remembers the choice, also after you sign out. Turn the keys off if
something else needs the letters:

- A screen reader in browse mode keeps single letters for its own commands, so
  they do not reach Aeolus. They work in focus mode.
- Voice control can type a word as single keys and set off several of them.
- An extension with keys like those of vi usually takes a letter first. You can
  also exclude the address of Aeolus in the extension.
- Firefox can search the page as soon as you type. It then only gets the
  letters that do nothing here. Its quick search with `/` and `'` still works.

The letter counts, not the place of the key. With a layout that has no Latin
letters, such as a Russian one, the letters and Ctrl+K do nothing until you
change the layout. Enter, Escape and `?` still work. An input method keeps all
keys while it composes text.

On a phone or a tablet the setting appears once you press a key of an attached
keyboard outside a text field. The [mobile app](mobile.md#send-a-message) has
none of these keys.

## Watch the console work

Each message to the console has a block of three lines until the console has
answered it. The first line names the current step and counts the time since
you sent the message. The two lines below show the end of what the console
model is thinking. The text only passes by. You need not read it.

| Step | Meaning |
| --- | --- |
| **Received** | The daemon has saved your message. While it waits for its turn, the sign stands still. |
| **Tidying history** | The console sums up earlier messages or looks for the topic. |
| **Thinking** | The console model works on your request. |
| **Reading** | The console loads a skill or a report. |
| **Dispatching** | The console checks its plan and passes your request on. |
| **Working** | The daemon does not say more, for example because it is older than the client. |

What you see depends on the client of the [console model](configuration.md#configure-the-main-console):

| Console model | While it thinks |
| --- | --- |
| Endpoint with an OpenAI-compatible API | The thinking, if the endpoint sends it |
| Codex | Summaries of the thinking, if the model writes them |
| Claude Code | Usually only a count, such as **about 1,200 tokens of thinking** |

Without either, the lines stay empty and the step and the time go on. The
thinking is kept nowhere. It leaves the screen with the answer, and the daemon
does not store it. Only the console's own model appears here. A project shows
its [public progress](#follow-a-turn) instead.

## See what is left

The header of the console has one bar for the architects and one for the
executor accounts. Each segment is one architect or account and is as full
as its tightest limit. The number is their average.

| Segment | Meaning |
| --- | --- |
| Gray | Enough is left |
| Amber | 20% or less is left |
| Empty with a red frame | Nothing is left, or the account takes no new work |
| Empty with a dashed frame | Unknown, needs setup or the check failed. It does not count in the average |
| Pale | Do not rely on it: the page is offline, has had no answer for five minutes, or the daemon could not check this one |

A wide window also shows the time until the first limit of a low architect
resets. An account without a limit has no segment. Without executors there is
one bar, and without
[usage checks](configuration.md#enable-built-in-modules) there is none.

Press the bars, or **Usage** in the left panel, to open the details above the
current page. Below the overview, each role shows what is left, how many
can start work and the next reset. Each row lists one architect or
account with its tightest limit. Press a row to see all its periods, budgets
and balances and to refresh only this one. **Refresh all** reads everything.
A provider refresh can update several groups at once. Executor platforms
appear only while one of them or one of its models takes no work.

The page checks by itself, every two minutes while the console is visible and
every half minute while the details are open. It never does so in a hidden tab
or offline. If such a check fails, the last numbers stay.

## Configure a conversation

Open a project and select its name in the header, or
**Actions → Conversation settings**. The dialog shows the title,
directory, architect and model. **Reasoning** shows the same level as
the composer when the daemon supplies one. A preference for another
architect stays with that architect after a handoff.

**Conversation icon** previews a symbol and color beside the title.
Escape discards the preview. Select **Save appearance** to share the result
with the app. The mark follows a conversation into the archive, search
and deletion screen. Conversations in the same directory can have
different icons. **Automatic** uses the title suggestion when available
and otherwise picks a stable default. Renaming the conversation leaves manual choices intact.

The **Delegation** switch controls
Aeolus executor jobs for this conversation only. See
[what turning it off does](delegation.md#turn-delegation-off-for-one-conversation).
Space or Enter toggles the focused switch.

The switch moves when the daemon reports the new value. Until then it
reads **Saving…** and accepts no other change. If the daemon refuses, its
message appears and the value stays. After a lost response, switch again
while the prompt is visible to retry the same change. It takes effect once.
A change from another client appears in the open dialog. The switch is
disabled while you are offline. Without assignments in `delegation.yaml`
it reads **Not configured** and cannot be turned on.

In the sidebar an amber **−** means executor jobs are off for that
conversation. **◒** means earlier jobs are finishing. With an older daemon
that has no such setting, the button and the menu entry are hidden.

## Archive a conversation

Aeolus [archives](configuration.md#archive-old-conversations) a conversation
after 30 days without activity. To archive one yourself, open it and select
**Actions → Archive conversation**, or the button in its settings. It happens
at once. Select **Undo** in the message to take it back. While a project
[floats above the console](#look-at-a-project-from-the-console), press its name
for the settings.

The conversation leaves the list in all clients. Its messages, its native
session and your draft stay. A message that has not arrived returns to the
draft, and restoring the conversation does not send it. If the conversation has
work, an open question or a worktree with changes of its own, a message says so
and nothing happens.

The last group in the left panel is **Archived**. Press it to show or hide its
conversations. Press one to see its directory, its last activity and why it is
archived:

| Button | What happens |
| --- | --- |
| **Restore and open** | The conversation returns to the list and opens with your draft. |
| **Delete conversation** | The same [list and confirmation](#delete-a-conversation) as for any conversation appear. |

The search finds an archived conversation by its title or directory, not by
its messages. Restore it to read or search them.

If a message to the console seems to mean an archived conversation, the
console [asks first](terminal.md#archive-and-restore) and sends nothing until
you answer.

**Settings → General** shows after how many days a conversation is archived.
With an older daemon the group, the buttons and this line are hidden. Update
and restart the daemon to use them.

## Delete a conversation

Open the conversation and select **Actions → Delete conversation**, or the
button at the end of its settings. Nothing is deleted yet. A dialog lists
what goes and what stays:

| Deleted | Kept |
| --- | --- |
| Messages, runs and results | The project directory and its Git history |
| Waiting messages and questions. They end without an answer. | Sessions opened outside Aeolus, unless you select **Also delete sessions opened outside Aeolus** |
| The native sessions that Aeolus started | Sessions of a client that offers no deletion |
| | Worktrees with unmerged commits or local files, with path and branch |

**Delete conversation** confirms the list. The button works once the list has
been visible for a second. **Back** changes nothing. A deletion cannot be
undone.

| Message | What to do |
| --- | --- |
| **Work is in progress.** | Stop the work or let it finish, then select **Check again**. |
| **The outcome of the last work is unknown.** | Close the dialog and review the interrupted run in the conversation, then try again. |
| **The conversation changed.** | Nothing was deleted. The dialog shows the new list. Review it and decide again. |
| **Not confirmed.** | The answer was lost. Select **Delete conversation** again. Aeolus deletes the conversation only once. |

Afterwards the conversation is gone in every client. A client that had it open
returns to the console. Each browser tab and phone also discards its drafts,
answers and unconfirmed messages for this conversation, as soon as it is
connected again. If a native session or a worktree could not be removed, a
console message names it. See [recovery](maintenance.md#session-removal).

With an older daemon the entry and the button are hidden. Update and restart
the daemon to use them.

## Follow a turn

The card of a running turn has the same form on the console and in its
project:

- Its state, as a sign, a color and a word, with the architect and the
  elapsed time. Green works, amber waits, red has failed and gray is over.
- The latest public update and how long ago it came.
- The current tool or step and how long it takes. While the turn waits, the
  reason stands here in amber.
- Up to four subagents and up to six jobs. **+2 more** opens the rest.

Each of these is one line, so the text around a card stays where it is while
the turn works. The card grows only when a subagent or a job joins, or when
the turn publishes a reply. A decision such as **Review interrupted run**
has its button on the card.

Press the card on the console to open the project, and press it there to open
the details. A subagent or a job opens its own details from both. Details begin
with the state and the result or the reason of a failure. The current work, the
subagents and the jobs follow, then the request. **Show all** unfolds a long
one. Below it are the model and tool time, counts, limits and the next check.
The history of the attempt comes last, with the newest event first. The buttons
to stop, redirect or amend are at the lower edge.

The sidebar gives the reason of a waiting project below its name. A wait for
a workspace names the conversation that uses it. A wait for quota, a worker
or a workspace ends by itself. **Waiting for reply** and **Check architect
sign-in and configuration** need you.

## Inspect a batch

Expand a console turn or open the project to see the jobs of a batch as lines
of the card. Jobs at work come first, then those that wait, then finished ones.
Tap a line for the job's request, revision, timing, tool history and review
evidence. Open **Activity history** to revisit earlier jobs. A shared resource,
dependency, account limit or occupied workspace can delay one job while
another continues. A serial assignment can also show **Waiting for
worker slot** or **Waiting for account slot**. A project waiting only
for admission stays out of **Running** until work starts.

The details of a job show the selected model and effort when available.
Interrupted jobs show the cause and recovery action. A follow-up links
back by short job ID. Compare the observed output and
reasoning counts for the attempt and its last response there. Counts can
overlap. A gap hides the latest response counters.

Tap the head of the card in the project to follow public progress updates, plan
steps, client-provided reasoning summaries and tool calls. Events use local
time, and the newest one stands first. Updates show names, paths, addresses and
commands as the client wrote them. `***` stands for a credential and `…` for
text beyond the length limit. Aeolus masks the known shapes of credentials
only. One without such a shape, for example a password as a plain word in a
sentence, can appear. The dialog follows this attempt until it closes. If the
attempt changes, open the new card. A **Subagent call** records a tool
invocation. Numbered child events track the helper itself. A child can finish
while others run. A later architect update or tool start shows when the parent
acted again.

**Subagents** shows native helpers under the architect on the conversation
card, in its details and in Activity. Each row gives the current operation
or state and the latest reported token count. The details add the child's
number. `—` means no count was reported. The row prefers a live client
summary or public update for up to two minutes. Otherwise it shows the
task and safe action, a category such as Reading, or Running. Token updates
do not extend that interval.
On small screens the interface hides the role and tool count
first. Native helpers have no separate Aeolus job controls.
**Previous session** lists unfinished helpers separately. **Not resumed**
means the client has yet to confirm new work for that helper. These rows
have no usage or effect on the current counts. On confirmation the same
number moves to **Subagents** with a `↻` marker and fresh counters.

**Client retry at** shows when the running client
will retry a subscription request. **Waiting for quota** means Aeolus
will check availability before starting work again.

**Workers** shows the running count against the lower global or project
ceiling. The details add the global, project and account limits.
**Peak** shows the highest observed worker count for that turn.
Waiting jobs and unresolved workers have separate counts. **Serial**
shows how many single assignments followed the last batch and the latest
known reason. A job marked **Verification only** runs checks. A busy
resource lists its holder under **Blocked by** in the details.

Open the details of a job to change it. Choose **Amend job** before its first
launch. **Redirect job** sends a correction to the architect when supported
and may stop only the selected job. **Stop job** keeps siblings running.
**Stop task** in the details of the turn stops the group. Both ask first and
name what will stop. **Back** changes nothing.
Check a changed job before submitting again. A queued project follow-up
waits for the parent turn to finish.
