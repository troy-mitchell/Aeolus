# Native client

The mobile app is a client of the private HTTP and WebSocket listener. It
draws native controls through React Native. It never embeds a web page.
The app and the browser render one set of components. The browser runs an
[export of the app](#browser-client). The [client design](../development/client-design.md)
defines surfaces, color, typography, state marks and motion.

The requirements below apply to Android and iOS. Only Android is tested and
released. The iOS code is **untested**, and no workflow builds it.

## Layers

| Directory | Owns | Must not contain |
| --- | --- | --- |
| `client/` | Connection, snapshot merging, commands and retry identity, eligibility rules, read coverage, grouping, labels and theme tokens. Plain ES modules without a build step. | DOM, React, storage, `fetch` or platform globals. The caller injects them. |
| `ui/` | Translations shared with the terminal and setup | Logic |
| `app/` | Expo project, components, screens and platform adapters | Decisions that another client would need to repeat |
| `web/` | The browser client that `pnpm build:web` exports from `app/`. Git ignores it. | Anything written by hand |

The terminal shares the API and the translations only.

The daemon, not a client, owns durable work, routing and permission
checks. A client hides an action the snapshot does not advertise.

## Connection

The browser and the app follow the daemon through `client/connection.js`.
Each supplies its platform in an adapter. Both read the snapshot first,
follow the event socket and reconnect in the same way. They differ in the
background: a hidden browser tab keeps its socket and reads the snapshot
once on return. The rest of this section describes the app on a phone. A
browser [signs in](#sign-in-of-a-browser) at the address of its page.

A lost connection changes the status immediately. After a brief
interruption the client also offers **Reconnect**. A manual retry leaves
an existing snapshot read to finish. Otherwise it retires the stream
and its timers and reads a snapshot now. It leaves writes in flight and does nothing after
close or during a background pause. If the read fails, automatic recovery
continues.

One saved connection holds a host, a port and the primary token. The first
start shows the setup screen and saves only after an authenticated snapshot
succeeds. **Settings → Connection** edits it with the same check. A failed
edit keeps the working connection. A
[trusted listener](../guide/web.md#temporary-network-access) accepts requests
without a token. The form cannot know that, so it checks an empty token too
and asks for one only after a 401. The storage format is a versioned object
with a list of connections, although this version uses exactly one.

- Accept the addresses the listener accepts: IPv4 loopback and
  100.64.0.0/10. Explain a rejected address before sending the token. Take
  the full-width digits and signs of a Chinese keyboard for the same address.
- Keep the token in the Android Keystore or iOS Keychain. Never put it in
  a URL, log, crash text, backup or ordinary preferences.
- Send `Origin: http://host:port` on writes and on the event socket. It is
  the listener's own origin, so the listener needs no wider policy.
- Permit cleartext HTTP in both platform manifests. The private network
  encrypts the traffic. Never follow a redirect.
- Distinguish an unreachable host, a refused token (401), a refused origin
  or host (403) and an unexpected server. Do not discard a token because of
  a network failure.
- Close the socket in the background. On return read the snapshot before
  resuming the stream. Unconfirmed messages and answers keep their request ID
  across process death.
- Keep drafts, [messages on their way](#messages-on-their-way), unconfirmed
  answers and [reading positions](#reading-position) in the app's private
  storage under the daemon's origin. Changing the connection or signing out
  drops the old state from the screen and leaves them for the same daemon. The
  [deletion of a conversation](#delete-a-conversation) ends those that belong to
  it.

## Sign-in of a browser

The listener that serves the page is its daemon, so the page asks for no
address. An export contains the form of the phone only when it is built with
`EXPO_PUBLIC_AEOLUS_ADDRESS=1`, for the scenarios of that form.

| Stored | Where | Until |
| --- | --- | --- |
| The primary token, `aeolus.token` | The tab's session storage | The tab closes, someone signs out or the daemon refuses it |
| A device proof, `aeolus.device` | Local storage, useless without an HttpOnly cookie | 30 days, sign-out or revocation |
| Drafts, answers and messages on their way, `aeolus.*` | The tab's session storage, with a copy in local storage if the browser keeps them | The tab closes or signs out. The copy: any tab signs out or the daemon refuses the device. Both: their conversation is deleted |
| Reading positions, `aeolus.places` | Local storage if the browser keeps them, else the tab's session storage | As above |
| `aeolus.theme`, `aeolus.language`, `aeolus.left` and `aeolus.right` | Local storage | Changed |

A browser keeps drafts if it is remembered or if the page needs no sign-in. A
tab with the token alone shares nothing and never reads what others share.

These names are a contract with every page that a browser still has open or
has used before. Keep them, or a user is signed out or loses a draft.

- Save the token after the first authenticated snapshot. To remember a device,
  exchange the token for a proof first and never store the token.
- Only a 401 ends a session. A timeout, a failed network, a redirect or an
  unexpected answer keeps the credential and offers **Retry**.
- Show the progress of a restored tab, never the form.
- Signing out closes this browser at once and then revokes the device. Without
  a confirmation say so. Every tab that uses the device returns to the form,
  and a tab with a token of its own stays.
- An open question or message goes with the session that showed it.
- A tab reads its own drafts first. Without one it shows the copy and follows
  the tab that changes it. A tab that sends or clears a draft removes the copy
  too, unless another tab has written its own text there. That tab keeps it.
- A [message on its way](#messages-on-their-way) belongs to the tab that sent
  it. Only a tab that loads takes over what the browser keeps, never one that is
  open already. Its request ID is the same in both, so the daemon runs it once.
- An unconfirmed answer keeps its request ID in every tab as well.
- Signing out in any tab, a refused device and a revocation erase drafts,
  answers, messages on their way and positions in every tab. Remove the proof
  first, so that no other tab adds to the copy. A page that asks for a sign-in
  without a credential erases what an older page has left.
- [Deleting a conversation](#delete-a-conversation) erases what belongs to it in
  every tab and in the copy, whichever tab wrote it. An
  [archived conversation](12-session-management.md#archive) can be
  restored and keeps its local data.
- A browser can refuse to store a value or anything at all. Keep it in the page
  then and leave no older one behind. Only a sign-in reports the failure.
- A page marked `data-tailnet` needs no sign-in. It drops a stored token, sends
  none and offers no sign-out.
- An address in a private network is no secure origin. Use no browser function
  that needs one, such as `crypto.randomUUID()`.

## Interaction

Below 600 points one bar stands above every view, always at the same place.
Its tabs are Projects, Console and Activity. The round button beside it opens
New, the composer or History. The view that leaves and the one that arrives
cross in the order of the tabs, and each keeps its place. No swipe changes the
view, because the edges of a phone belong to its own way back. On Inbox and
Settings the bar folds into a round return button at the lower left. It gives
way to the keyboard and to the open composer.

Content runs below the bar to the edge of the screen and keeps room for it at
its end. A row that shows only below the bar was not seen and does not count
as read.

The bar opens the composer of a phone with the keyboard. Closing it preserves
the draft and sends nothing, and the button then names the draft. The way back
hides the keyboard first and closes the composer next. An empty one closes
together with its keyboard. While it is closed, only a press or the key for
writing opens it. The focus never moves there by itself, neither with the tab
key nor as a sheet closes. On wider screens the composer stays open. The
project name opens its settings. A window with drawers places the arrow in the
header. A wide browser has a close button and keeps Activity alongside the
page. Only a project conversation filters that panel to its own work.

The project panel shows separate counts for decisions and unread replies.
Opening a group lists the notices inline. A count of 0 keeps its row, which is
then text and not a control: it takes no press and no focus. A group closes when
its count falls to 0 and stays closed when the count grows again. The Inbox
heading opens the page at any count. One more row counts the running work and
opens Activity, unless that is beside the list.

The conversations follow in the groups of the [project list](#project-list),
each with a separate target for its first notice. A question takes precedence
over an unread reply. Both the inline entry and the shortcut verify the question
identity again at the time of a press.

A project in a window with drawers has a back arrow in the header. Dialogs are
sheets and the composer stays above the keyboard. Pressing the recipient
below the message field restores the insertion point. From 600 points a swipe
from the edge opens a drawer and a swipe back closes it. A table or code that
fits on the screen leaves the swipe to the drawer, and wider code scrolls
instead. A swipe down closes a sheet. From 800 points of width a sheet is a
dialog, and the actions open below their button. The left panel stays open from
800 points of width and the right one from 1110. Render untrusted Markdown as
native text nodes. Open only `http` and `https` links, in the system browser.

An open message follows CommonMark with one exception, because Chinese has no
spaces around emphasis. `**`, `***` and `~~` also count between punctuation and
a letter if a Chinese, Japanese or Korean character or a curved quote is beside
them, so `**重点。**下面` is bold. A single `*` keeps the strict rule, because it
is often part of a path. `loosen` in [one module](../../client/markdown.js) and
in the [terminal](../../tui/src/markdown/emphasis.rs) follow the same cases in
[a shared file](../../tests/fixtures/replies.json).

The user must see that something waits without opening the left panel.
`outstanding` in [one module](../../client/navigation.js) counts the open
decisions and the unread replies of the [inbox](07-event-delivery.md#attention),
without what the user ignores. The inbox in the panel, the button of the
panel and the title of a browser window all show this number.

- The button shows it on its corner, up to `99+`, while the panel is closed. It
  is amber if a decision is among them and gray for replies alone. The name of
  the button says both numbers in words. The mark takes no press and moves
  neither the button nor the title beside it. In a project the arrow back has
  the same mark and says the same. On a phone the tab of the projects has it
  while another view is shown.
- The title begins with the number, as in `(3) Field notes · Aeolus`, and the
  icon changes to `mark-waiting.svg`. That is a file of its own, because the
  content security policy refuses a `data:` address.
- They follow the snapshot that the client has and ask for nothing. An offline
  client keeps the last number. Nothing shows one before the first snapshot
  or after signing out.

The way back closes the topmost question or sheet first, then a
[floating project](#a-project-above-the-console), an open composer of a phone
or a drawer, then leads through the places the user came from. [One
module](../../client/trail.js) names the places and keeps the way:

- The system back action of a phone and the arrow of a page follow it. Each
  place is on it once and the console is its root. Choosing the console ends
  the way, a link to one of its messages does not. The back action leaves the
  app only from the console.
- Projects and Activity are views of a phone, no places. What opens from one
  of them, above it or as a page, ends there again at the same line, in the
  app and in a browser. The way back then leads to the console. A link to a
  message of the console leads there at once. Nothing on the console is read
  meanwhile.
- A browser uses its own history with one step for each place. Its address is
  empty for the console, `#inbox`, `#settings` or `#project/` with the ID. The
  listener never receives it. What covers the screen is one more step, which
  disappears when it closes. A press on back that arrives while the page takes
  this step back counts for the place below it.
- The usage had the address `#usage` while it was a page. The page still opens
  the console with the usage above it for this address and replaces it at once,
  before a form or a sheet adds a step to it.
- A page that is loaded again opens the same place, also when the daemon refused
  its token in between. Signing out or another daemon starts at the console, and
  so does an address whose project is gone.
- A page to which the user returns continues where they left it. A conversation
  does so [however it is opened](#reading-position).

### A project above the console

The console is where the user works. Looking at a project does not leave it: the
project floats above the console, which stays where it is. `floats` in
[one module](../../client/trail.js) decides this for every press that leads to a
project. Those are the card of a turn, a folded turn, the name at a request, the
activity panel, the list on the left, the inbox, the search, a new conversation,
**Open conversation**, **Restore and open** and the **Undo** of an archived one.

- A project floats above the console, the inbox and the settings. Inside a
  project in full a press changes the project. A second one never floats above
  the first. It takes its place.
- On a phone no project has the place. An address, the way back or a window that
  becomes narrow can still give it to one. The console takes it before anyone
  sees it there, and the project floats above it. A sheet that is open closes
  first.
- The press opens the conversation at the place that the
  [rules below](#reading-position) name. In that conversation the card of the
  turn opens its details. A subagent, a job and the activity history lead to the
  details everywhere, and a question to its sheet.
- What floats is the same conversation as in full, with its composer and its
  buttons. Its heading has the name, which opens the settings, the state of the
  turn that is not over, **Open fully** from 600 points of width and the button
  to close it.
- On a phone it has the whole width and leaves a strip of the console at the
  top. From 800 points of width it stands in the middle of the window, up to 760
  points wide and 860 high, with the console around it. The console is dimmed
  and takes no press.
- On a wide window of a browser it comes out of the row or card that was
  pressed and goes back into it when it closes. A key counts as a press on the
  row that has the focus. Without such a row on the screen, with reduced motion
  and in the app it fades. A second press on the way turns it round. Another
  project takes its place without any of that.
- The button, Escape, the back action, a press beside it and a swipe down on the
  heading close it. The console is at the same line, and in a browser the focus
  returns to what was pressed.
- It is no place of its own. The address stays that of the page below, and a
  page that is loaded again shows only that one.
- **Open fully** makes it the place. The line on the screen, the folds, the
  draft and the cursor stay, and each frame shows one of the two completely. The
  way back then leads to the console.
- The keyboard changes the space for the floating project alone. Even
  when the console is only a few points above the end, it returns to that
  line. The covered reader ignores new snapshots, sends no requests
  and marks nothing as read. The project above it reads
  and marks like any conversation, and the list on the left goes on.
- The heading appears in the first frame and the messages after it, however long
  the conversation is. An outline stands for them while it moves.

### Reading position

A client remembers where the user stopped reading each conversation. Reading
continues there after a visit elsewhere, a reload or a new process, and in a new
tab of a browser that [keeps drafts](#sign-in-of-a-browser).
[One module](../../client/position.js) decides where a conversation opens:

| When | Opens at |
| --- | --- |
| A message was asked for by a link, the inbox or the search | That message |
| The first visit on this device | The heading of the first unread reply, else the end |
| Nothing is new | The same line, or the end if the reader left there |
| Something is new and the reader had left at the end | The first new message, or the end if all of them fit on the screen |
| Something is new and the reader had left further up | The same line |
| The remembered message is gone | The last message that was seen, else as on a first visit |

- A position names a message, never a card, a folded line or a temporary row.
  It holds the distance from the upper edge and, for a message that begins
  above it, the fraction that is out of sight. The fraction leads to the same
  line after the width or the size of the text has changed.
- An open conversation follows the same rule when the phone turns, the window
  gets another size or a panel appears beside it. The reader stays at the line,
  also through several changes, until they scroll or send a message. A reader at
  the end stays at the end, and one further up never becomes one, however near
  the end comes.
- A message is new if someone else wrote it after the newest one the reader has
  seen, by the daemon's time. A card that changes is not. What the reader has
  not reached is new again at the next visit.
- **New since your last visit** stands above the first of them. The line is set
  when the conversation opens and stays for that visit, so it never moves the
  text.
- Further up, the round button counts the new messages below. A press leads to
  the first of them and the next one to the end.
- A position changes no receipt. Opening at the first new message leaves the
  ones below unread.
- One value, `aeolus.places`, holds the newest 100 positions of a daemon. Write
  it after the scrolling, on leaving and when the app is hidden. A detached
  conversation keeps its position and a [deleted](#delete-a-conversation) one
  loses it. Ignore whatever is damaged or foreign. Nothing of it goes to the
  daemon.

A list at its end follows it. A finished message that would lose its beginning
that way goes to the upper edge instead, once, and the list stays there. The
growing text of a running turn is followed until it is finished. A reader who
has left the end is never moved.

A conversation begins with its last page. Older messages appear above it by
themselves, because the client has all of them already:

- Add a page as soon as less than a screen is left above the reader. Do the same
  while the rows do not fill the screen and that reserve, because such a list
  never scrolls. A conversation is full before anybody sees it. Stop then, or at
  the first message.
- Add at most one page for each drawing. Add none before the list has reached the
  place where it opens, while it goes to a message or folds turns, and none to a
  conversation whose place another one takes. Look again once the list stands
  still.
- The text on the screen stays where it is, also below a finger or in a fling.
  The first row of a page therefore has the line and the date above it that it
  will have with more messages there. Older messages do not fade in.
- No control asks for a page. A screen reader or the tab key that goes on above
  the screen scrolls the list, and that is enough. Only the key for the
  [previous message](#keys-of-a-browser) asks by itself, because it can be
  pressed again before the list stands still.
- Keep the pages for a reader further up and return to the last page when the
  conversation is left. A phone never leaves its console, so do the same once a
  reader rests at the end again with more than four pages. Each page makes every
  later snapshot take longer to draw.

The activity history adds the next runs in the same way before its end is on the
screen.

A sheet on a phone stands on the lower edge. When its content needs another
height, its upper edge moves there while the buttons below stay in place. A
dialog keeps its upper edge instead. A confirmation uses the same lower
edge on a phone and the center of a wide window. It pairs Cancel with
the named action and can drop its illustration for a short window. The
search gives the keyboard priority and keeps one height for any result.
The field and filters remain in place when the results scroll.

Below 800 points the drawer or the sheet above it closes before the next place
is drawn. The header names that place at once. The last one takes no press and
reads no reply meanwhile. A project that floats changes no place and waits for
nothing.

A turn that is not over has one card, on the console and in its project. The
card has one line each for the state, for the latest public update and for the
current step. The reason of a wait takes the place of the step. The lines keep
their height without a text, so what stands above or below a working card does
not move. Subagents and jobs are lines of the same card, at most four and six.
The rest is in the details, with all times, counts and limits and with the
buttons that stop, amend or redirect. On the console a press on the card opens
its project, and there the details. Only a button that settles an open
decision stays on the card. The details begin with the state and the result or
failure. The current work, the request, the facts and the history follow, with
the newest event first.

A turn that is over has one line with its state. A failure adds its reason. The
daemon's note about it takes the place of that line and is not drawn as a
reply. Say a state with a sign, a color and a word, never by the color alone.

The console's note that it passed a request on takes no room in a turn that
shows its work or a reply. Decide that from the kind of the exchange and its
run, never from the text. Every other answer of the console stays, and so does
a note that the inbox lists. A project is named once in a turn, at the request.

After an [adoption](12-session-management.md) the note previews the request
that was sent, which can be another one than the message. The exchange then has
`previewsRequest`, and the note stays beside the work. Exchanges from earlier
versions and from an older daemon lack this mark. Their note is left out like
any other.

The console at work has a block of its own, see
[below](#running-console-turns).

A folded turn uses one surface with separate request and result rows. The
second row shows the result or state with the number of jobs when known. A
folded turn of a project is one target. A press anywhere on it opens the
project at the reply, or where the reader was while there is none. Before
anything came of the request it opens the project at that request. It has no
chevron, because no press unfolds it: that is up to the key and the actions.
An answer of the console itself has no project to open. Its two rows and their
chevron unfold the turn in place. Every unfolded turn has a chevron that folds
it. All turns fold and unfold together from the actions. The first row that
begins on the screen and remains keeps its place. If one turn fills the
screen, its request moves to the top. The end stays the end.

A place that shows a message on one or two lines leaves out the marks of its
Markdown: those of headings, quotes and list items, fences, rules, and the pipes
and dashes of a table. This applies to folded turns, cards, failures, the inbox
and its notices, questions before a stop, search results and the terminal's
activity. Cells, rows, headings and items are separated by ` · `, or by a space
after punctuation. List numbers and inline code stay as written. The emphasis
goes too, except in what a user wrote, in a failure and in a quiet reminder.

A pipe marks a table only in a line that begins and ends with one, next to the
row of dashes or in a table that has begun. The text can be cut anywhere, so the
first and the last line need only one of their pipes. A pipe in prose or in code
stays. The open message shows all of it, and nothing stored changes. `flatten`
in [one module](../../client/markdown.js) and in the
[terminal](../../tui/src/markdown/summary.rs) follow the same cases in
[a shared file](../../tests/fixtures/summaries.json).

The activity panel lists the turns at work and below them those that wait, with
their reason. Its number counts only the turns at work.

A question before something stops names it. Its buttons are **Back** and the
action itself.

Without a single character in the draft the button to send stops the turn of a
project instead, whatever that turn waits for. A blank draft neither sends nor
stops. The button is not there for a turn that already stops, for one that
needs a review, offline and on the console. In a browser Ctrl+X on the empty
draft does what it does in the [terminal](05-tui.md#stopping-a-run): it runs
the oldest held message next if the client offers that, and stops the turn
otherwise. A browser has no armed key, so both ask first. Enter stops nothing.
The tips of the buttons to queue, interrupt and stop name the key that does the
same. The button to stop has none while Ctrl+X would run a held message.

The header of the console shows [what is left](../guide/web.md#see-what-is-left)
in at most two bars, one for the enabled architects and one for the executor
accounts. [One module](../../client/usage.js) decides what they show:

- A segment is what an architect or an account has left in its tightest limit.
  Of several budgets of an account the best one counts, and one that takes no
  new work counts as nothing. If a client counts model families separately, the
  windows of the pinned model count, else the tightest family.
- The average holds only known shares. Never put a source that is unknown,
  failed or without a limit into it. Never add or convert currencies.
- The next reset is the first one of a limit with 20 percent or less left.
- A pale number is one not to rely on. That is every number while the client
  is offline or has had no answer for five minutes, an account that the daemon
  marks `stale`, and an architect that the daemon could not read again or whose
  number awaits confirmation. The time of a check alone is no reason: accounts
  are read every ten minutes by default.
- An architect that is used up is not read before its reset. It stays empty and
  not pale until then. A limit whose reset has passed is unknown until the next
  answer.
- A role has no bar without a source, and no bar appears without usage checks.

The bars add no height to the header and have their room from the snapshot on,
before the first answer. Numbers that arrive move nothing. Below 360 points of
width the numbers go and the name of the console stays. With larger
text or more buttons in the header, the same can happen on a wider
screen. Reserve room for the title and status first. The bars form one
button with a full text label. They do not announce updates.

A press opens a sheet above the current place. The overview singles out
one named, measured limit. Its ring uses that limit's own fraction. At
zero only the track remains. With no usable measurement omit the ring.
A filter can focus the list on architects or executors. Compact list
restores both roles and hides the overview and filters. The list has one
line for each role and one row for each source, in the order of the segments. A
row unfolds every number of its source. List an executor platform only while
it or one of its models takes no work, and say the reason in words. A reason of
a later daemon has a general text.

The daemon keeps the choice between the overview and the compact list, so it is
the same in every browser and app. It is a
[preference](07-event-delivery.md#preferences) in the snapshot, and a sheet
opens in the right layout in its first frame. A press switches at once. It
counts until a snapshot that was read after the daemon's answer, so neither an
older snapshot nor a lost answer switches back and forth. Each press is a
request with a new ID, one at a time. A failure shows no message, and the next
snapshot decides. Offline nothing is sent, and the press counts until the
daemon is back. With a daemon that does not offer `features.preferences`, it
counts until the page or the app ends.

One reader for each connection serves the bars and the sheet. It asks for
`/v1/quota?poll=1` two minutes after the last request while the console is
visible, and after half a minute while the sheet is open. An answer without any
bar does not end this: the bars return by themselves when a source does. Hidden,
in the background or offline it asks for nothing. Back in front it asks at once
if the last answer is older than two minutes. One request runs at a time. A
failure says something only if someone pressed a button.

A live reply is an ordinary row once the daemon has posted it. Its entry then
carries the [read address](07-event-delivery.md#attention) and counts even
without a notice. Render a complete live reply that is still a preview as
a separate row above the current card. Measure from its heading through
the last line independently of the card's height. Only a displayed row
that matches the active attempt, subject, address and full text qualifies.
Keep it visible when a peer acknowledges it. Folded turns, truncated
previews and old snapshots without an address cannot send a live read.

The client sends a receipt by itself, so its failure shows no message. The
reply stays unread, and another look sends the receipt again. If the user marks
something as read that the newest snapshot no longer holds, another client was
faster and the command counts as done.

The inbox marks all replies as read with one command for each and stops at the
first failure.

A list of news says what changed. A message or a job that arrives while the
reader follows the end fades in, and so does what unfolds. The first
drawing, a row reached by scrolling and a message that arrives out of sight
do not move. A settled row of the inbox and finished work in the activity
panel fade out. In a browser the focus then goes to the next row.

The device stores the appearance (system, light or dark) and the language. Only
the layout of the usage is the same on every device.
The language follows the daemon until the user chooses one. Text follows the
system font size and movement the reduced motion setting. Android and the
browser bundle Instrument Sans for display headings. Body text uses the
system face on the phone and Geist in the browser, with system fallbacks.
When the font size changes, Android redraws the app in the same process.
It opens at the console and dismisses the previous screen's overlays.

A browser adds a mouse and a keyboard. The shared components answer both, so
no screen has to.

- Every control reacts to a mouse above it, except one that is disabled or
  already chosen.
- Only keyboard focus draws a ring. Enter and the space bar press a control,
  and the arrow keys change a tab or a choice. In a row of tabs or choices the
  tab key stops only at the chosen one.
  The arrow keys also move through the actions and through the results of the
  search. Enter in the field opens the first match. Typing on a
  result continues in the field. Keep the scope selector and clear button
  in the tab order and out of that arrow-key loop.
- Either panel can be hidden while it stays open beside the content. The
  browser keeps the choice for its next visit. The content follows the panel,
  and the focus moves to the button that brings it back. The app has no such
  choice, and a hidden panel is still a drawer in a narrow window.
- The rows of conversations keep a 44-point hit area with a mouse too. Compact
  menu controls may use a lower line with a fine pointer.
- A resting mouse shows the name of an icon and the whole of a cut text, and
  nothing for a text that is complete.
- Text of messages can be selected.
- Escape closes the topmost question, sheet, floating project or drawer and
  nothing else. An input method keeps its own Escape. In the composer the first
  one [leaves the field](#keys-of-a-browser).
- What one of them covers cannot take the focus. Closing it returns the focus
  to where it was, also to a button that was busy meanwhile. A row that moves
  to another place takes the focus along.

### Keys of a browser

[One module](../../client/keys.js) declares every key with its name and decides
when a press counts and where it leads. The sheet behind `?`, the tips and the
[guide](../guide/web.md#keyboard-shortcuts) follow it. The letters are those of
the terminal. The app on a phone has none of them.

- A key without Ctrl counts while no field has the focus, no modifier is held
  and no input method composes. Take the letter that the layout produces, not
  the place of the key. A layout without Latin letters has no letter keys.
- The topmost layer gets a key: a question or a sheet, then a floating project,
  then the page. Nothing below it answers, and no conversation below a drawer.
- A key that finds nothing to do leaves the press to the browser. So does every
  key that something else has already prevented.
- A key that was answered ignores its repetitions, also in what it has opened.
  Only the next and the previous message go on while the key is held. They take
  one step after the last one was painted and stop with the key.
- The next and the previous message stop at messages, at the card of a turn that
  is not over and once at a folded turn. The outcome of a turn, an interrupted
  command, the block of a running console turn and the line above new messages
  are no stop. At the first row, page back.
- A step that is not over yet ends when the focus goes elsewhere, such as to the
  composer. It does not take it back.
- A step counts from the message that has the focus while that is on the screen,
  else from the upper edge. It moves the beginning of the next stop to that edge
  without an animation, or as near as the end of the list allows. It is a
  movement of the reader. The reading position and the receipts follow it as
  any other.
- The stop takes the focus itself and draws a frame. It is no stop of the tab
  key. While it is marked, it is a group with the name of the message. Only a
  folded turn has its text in the name. A press with a mouse ends the mark.
- When the daemon's entry takes the place of a marked
  [message on its way](#messages-on-their-way), it takes the mark over, and the
  focus if the message had it.
- When the chevron that has the focus folds a turn of a project, it is gone.
  The turn becomes the marked stop and takes the focus.
- Fold and unfold the turn that has the focus, else the one at the upper edge.
  Go to its beginning first if that is above the edge. A second press that comes
  before the first was carried out takes it back.
- Enter on a stop does what a press on it does. A message in its own
  conversation has nothing to open.
- Restoring focus after a sheet closes respects the current editor state.
  A collapsed Write button cannot reopen the field on its own.
- Escape in the composer leaves the field and returns to the marked message if
  that is on the screen. With a selection, and with single keys turned off, it
  closes what floats.
- The key for the projects closes what floats, shows the list and puts the focus
  on the row of the open page. A long list does not draw a row that is far away
  at once. The row of the console has the focus until then.
- While the list has visible focus, move between its rows. Begin with
  Console. Continue through the Inbox heading, counts above 0 and expanded
  entries, then each project with its heading, its conversations and their
  adjacent notices. Follow with the archive
  heading and any visible archive rows, then Usage when enabled and finally
  Settings. On a phone the bar and the heading of the list hold Console, Usage
  and Settings, so the keys move through the rest. Tab reaches every control in
  display order. List navigation stops at both ends without moving messages.
  The arrow keys work regardless of the single-key preference. Scroll only
  enough to reveal the target.
- A press with a mouse leaves the focus on its row without showing it. The keys
  then belong to the conversation that the press has opened.
- A key that opens a place from a row takes the focus from the row, so the next
  key is for that place. If it was open already, its marked message gets the
  focus as after Escape. Otherwise nothing has it. The row keeps the focus if
  the press opens nothing or if the single keys are off, and gets it back from
  a sheet and from a project that floats.
- The title of the header is a live region in a browser, because the focus does
  not tell a screen reader about the new place.
- From the list the key for writing goes to the composer and closes a drawer.
  Escape closes a drawer. Beside a conversation it returns to the marked
  message, or only takes the focus from the list. On a page without a
  conversation it does nothing.
- A row that goes while it has the focus passes it on: to itself in another
  group, to another row of its project, to the next row that is left or to the
  one before it. The list stays where it is. It keeps a row with the focus
  drawn, however far the reader scrolls.
- One preference turns off every key without Ctrl. The browser stores it as
  `aeolus.keys` with `on` or `off`, and without a value they are on. It
  survives signing out. An older client ignores it and removes it when signing
  out.
- Settings offer the preference where there is a fine pointer, or once a key was
  pressed outside of a field.

## Project list

The list holds every conversation under the project that it belongs to. [One
module](../../client/grouping.js) decides the groups, their order and what tells
two equal names apart, by the same rules as the terminal.

- A project is a real directory. The snapshot's `key` groups the conversations,
  and with an older daemon `cwd` does. Its name is the last part of the
  directory. Two projects of the same name show the parent directory too.
- [General](09-workspaces.md#general) is one group, whatever folders its
  conversations have. It stands after all projects, and the
  [archive](#archive-and-restore) stands last.
- The project with the latest activity comes first. Inside a project a
  conversation that waits for the user comes before running and waiting work,
  and the rest follows by its latest activity. That is `last.at` of the
  snapshot, so nothing that an architect writes on its way moves a row. Without
  the field the order of the snapshot counts.
- A row has two lines. The first has the title, the mark of the state and the
  time since the last activity. The second has the reason of a wait, the
  current step or the last message, on one line without its Markdown marks. At
  its end it says whether the conversation can delegate, if the daemon can.
- Two conversations of one project with the same title show the day when they
  began, or their short ID if nobody knows it.
- A press on a heading folds a project. It then shows the number of its
  conversations and the most urgent mark among them, and stands for the open
  one. A device keeps that under `aeolus.folded` until the project is gone from
  the snapshot.
- The time in a row moves on by itself, without drawing the list.
- A row or a project that goes to another place leaves the visible rows where
  they are, also while it has the focus. React would move all others instead,
  and a browser then loses the row that it holds in place.
  [One module](../../client/moves.js) gives whatever has moved a new key.

### Menu of a conversation

The row of a conversation has a menu in the project list, in the search and in
Activity. [One module](../../client/menu.js) decides its entries, which have the
same names and order in the terminal: Open, Rename, Delegation on/off,
Conversation settings, Mark as read, Stop, New conversation in this project,
Archive and Delete. It leaves out what an older daemon cannot do and what does
not apply now, such as Stop without a running turn.

- A finger that stays on a row opens it, and one that begins to scroll does not.
  With a mouse the right button opens it, and so does a button that shows on the
  row below the mouse or with the focus of a key. The menu key and Shift+F10
  work on every row. A screen reader of the app offers it as an action. The
  console has no menu. The row of an archived conversation leads to its
  [sheet](#archive-and-restore) each way.
- The press that opens the menu does not also open the conversation. The finger
  is still down then, so lifting it presses nothing in the menu. The row selects
  no text. A right button inside a selected text keeps the browser's own menu.
- It is a sheet below 800 points. On a wider window it opens beside the mouse,
  the button or the row, on the other side where there is no room, and never
  beyond an edge. The way back and Escape close it before anything else.
- What opens from it stands above the list, which stays where it is, also in a
  drawer. The list is not drawn anew for that. Only Open leads into the
  conversation.
- It belongs to the ID of the conversation and not to the row. It follows every
  snapshot, and each entry acts on the state at the moment of the press. If the
  conversation is archived or deleted meanwhile, the menu closes and says so.
- Stop asks as in the conversation and sends the turn and the attempt that the
  question was about.
- Mark as read sends one request after the other for each reply that nobody has
  read and stops at the first refusal. A decision stays.
- The switch for the delegation answers in the menu, which stays open for that.
  A conversation has one switch for its menu and its settings. A change on its
  way shows in both and is not sent a second time.

### Rename a conversation

If the daemon lists [`rename`](07-event-delivery.md#rename-a-conversation), the
menu and the settings of a conversation open a small sheet with its title.
[One module](../../client/rename.js) decides what it offers.

- **Save** and Enter send the title without the blanks around it, also an
  unchanged one, which then stays. An empty field says what is missing and sends
  nothing. The field takes 80 characters.
- **Use an automatic name** shows only for a name that the user gave, which is
  `naming: "manual"` in the snapshot.
- Until the user types, the field follows the title of the snapshot. Whatever was
  typed stays when the title changes elsewhere.
- A refusal, a lost answer and a missing connection keep the text and say why
  below it. The same press again repeats the request with the same ID after a
  lost answer.
- The sheet closes once the snapshot has the name, with a message. The title in
  the list, the header and the settings comes from the snapshot only.
- If the conversation is archived or deleted meanwhile, the sheet closes and says
  so.

### New conversation

One form starts a conversation, whether it opens from the header, the bar of a
phone, an empty console, the menu of a conversation or the heading of a project.
The last two begin with that project. [One
module](../../client/project.js) decides what it offers and what is missing.

- The place comes first: General, the known projects and another folder. The
  projects stand in the order of the list. Five of them and the chosen one show
  at first, then all. The order stays while the form is open. Nothing is chosen
  by itself.
- General and a project's directory go to the daemon as they are in the
  snapshot. What was typed for another folder stays in the form and out of the
  request.
- Another folder opens a browser for the [folders of the
  daemon's computer](07-event-delivery.md#choose-a-directory). It begins at the
  typed path, or in the home directory if there is none. Leaving it keeps the
  field for the path.
- [The browser](../../client/folders.js) shows only what the daemon has
  answered. A listing stays until the next one is there, and only the last press
  counts. A folder that cannot be opened leaves the present one with the reason.
  A new folder opens once the daemon has made it. A lost answer keeps the name,
  and the same press repeats the request with the same ID.
- What is missing or refused is named at its field, and what has no field beside
  the button. The first missing part takes the focus.
- The device keeps the form under `aeolus.project` until the daemon has accepted
  it. A place that is no longer in the list becomes a typed directory. So does
  the directory that an older app has kept.
- A project that is folded unfolds for the conversation that begins in it.
- Without `general` in `features.projects` the form and the list offer nothing
  for General. Without `directories` another folder is only a field. If there is
  nothing to choose between, only that field shows.

## Messages on their way

A press on the button to send empties the field at once. The field keeps the
focus and the keyboard. The message stands where the daemon's own entry will
stand, in its final form and with a quiet **Sending…**. A message that starts a
turn has a block with the height of a card below it, which says the same.
[One module](../../client/draft.js) owns the text of a conversation from the
first letter until the daemon has it.
[Another one](../../client/pending.js) decides the rows.

- A question before something stops comes first, and **Back** leaves the text in
  the field. So does a press while the client is offline.
- Store the message under its conversation and its request ID before it leaves
  the draft. At any moment one of the two holds the text.
- Name every message that has left in each read of the snapshot. The entry of
  its [receipt](07-event-delivery.md#ask-for-receipts) takes its place in one
  frame, whether the answer or the snapshot comes first. Nothing around it moves
  and nothing fades. Never compare texts.
- If a message leaves while a snapshot is being read, read again before anything
  shows that state. It can hold the message without its receipt.
- One message of a conversation is under way at a time. The next ones stand below
  it, and each one leaves after the answer to the one before.
- The daemon refuses a message to a turn that has not begun or that waits for its
  quota. So the client keeps it until a state has the turn at work, which also
  covers a second message right after the one that starts the turn. An answer
  and a message with a mode never wait for that. A turn with `queueAfterReview`
  takes a message at any time.
- If such a turn waits for another one or for its quota, that can last for hours.
  The row then says **Not sent yet. It leaves this device when the task begins.**
  and has **Edit**. A press shows this in its first frame. The row changes its
  height once, when the message leaves.
- If the device was away or offline when the turn began, the message leaves with
  the first state after that, also in a new process and without an open
  conversation. If the turn is stopped before it begins, the message starts the
  next one.
- If the daemon refuses a message, its row goes. The text returns in front of
  what was typed meanwhile, with the reason. Several return in the order in
  which they were sent.
- If the answer is lost, read the snapshot. The row says **Not confirmed** if
  the daemon does not know the message or cannot be asked. **Send again** repeats
  it under its own ID, and **Edit** takes it back into the field and says that it
  may have arrived. The client never repeats it by itself.
- What stands behind an unconfirmed message says **Waiting for the message
  above** and leaves once the user has decided. It has **Edit** as well.
- A message outlives a reload, the end of the process and, in a browser that
  [keeps drafts](#sign-in-of-a-browser), the tab. The next process asks the
  daemon about those that had left. One that had never left goes in its turn.
- A question that it answers asks no more. While a message is on its way, the
  button never offers to stop the turn.
- It is no news, no [place to return to](#reading-position) and no unread reply,
  and nothing counts it. Another tab or device sees the daemon's entry only.
- [Archiving](#archive-and-restore) or detaching the conversation returns the
  text of what has not arrived to its draft, in the order of the messages. If a
  message is under way at that moment, its text follows once the answer is lost.
  A restore sends nothing, on this device or on another one.
  [Deleting](#delete-a-conversation) the conversation erases the text.
- An older daemon returns no receipts. A row then goes with the answer and the
  entry. If the entry comes first, both can be there until the answer.

The sheet of a question keeps the answer in its field until the daemon has it.

## Running console turns

Each message to the console without an answer has a block in the place of what
will come of it. [One module](../../client/live.js) decides what it shows. The
terminal has the same rules, and both read their cases from
[one file](../../tests/fixtures/console-work.json).

- The block has the lines of a card: the step with a sign and the time, and
  two lines for the thinking. They keep their height without a text. The card
  of the turn that follows stands in the same place from one frame to the next.
  An answer, a question, a failure or an interruption changes the height once.
  The line above the request keeps the room for the name of its project.
- The step is the `phase` of the [live record](07-event-delivery.md#running-console-turns).
  Show **Working** for an unknown phase or an older daemon. Without a record a
  queued message says **Received**. Its sign stands still.
- The time counts from the message, so it does not begin again when the daemon
  restarts. Take `since` only without a time of the message.
- Show the last two lines of `text` as they are drawn. Continue the text on the
  screen with each new end of it, so that lines keep their breaks. Hold no more
  than 4000 characters. Without a text show the count of `tokens`, rounded.
- The text is untrusted and plain. Remove terminal sequences and control
  characters again. Never draw it as Markdown or a link.
- Read `/v1/live` only while a block is on the screen with no project above it,
  the client is connected and in the foreground, and the daemon offers it. Ask
  one request at a time, 500 ms after the last answer. After failures wait up
  to five seconds and show nothing of them.
- Ignore a record whose `seq` is not higher than the one on the screen, and one
  for a message that the snapshot no longer reports as unanswered.
- Drop all records when the newest entry of the snapshot's `deleted` list
  changes, and ignore an answer to a request from before. The thinking of a
  running turn can quote the deleted conversation. The next answer brings back
  the turns that the daemon still lists.
- Keep the records in memory beside the snapshot. They cause no read of the
  snapshot, enter no draft, cache or log, and end with the answer. Draw only
  the block when one changes.
- A screen reader hears **Console is working** once. The rest of the block is
  hidden from it. Under reduced motion the sign stands still and new lines
  appear at once.

## Archive and restore

When `features.subjects` contains `archive` and `restore`, the client shows
the [archive](07-event-delivery.md#archive-and-restore). With an older daemon
it shows nothing of this section. [One module](../../client/archive.js) decides
what each part says, by the same rules as the
[terminal](05-tui.md#archive-and-restore).

- The last group of the project panel is **Archived** with its number, only if
  there is something in it. It is folded until the user opens it. The panel
  keeps that as long as the app runs and stores it nowhere. The conversation
  archived last comes first, with its directory, the time since its last
  activity and the number of unread results.
- **Archive conversation** stands directly above **Delete conversation** in the
  actions and in the settings of a conversation. It asks nothing, because a
  restore takes it back. The message about it offers **Undo** for ten seconds.
  A client that had the conversation open shows the console, and undoing it
  there opens the conversation again. One that
  [floated](#a-project-above-the-console) closes and floats again at the same
  line with the same draft.
- A press on an archived conversation opens a sheet with its title, directory,
  last activity, reason and unread results. It says that the messages are kept
  and need a restore, and offers **Restore and open** and **Delete
  conversation**. The second goes on to the sheet [below](#delete-a-conversation).
- The sheet closes when another client restores or deletes the conversation,
  and a message says which. If another client or the timer archives the open
  conversation, a message says that its draft is kept.
- The search lists archived conversations last, in a group of their own. It
  compares their titles and directories, because the snapshot has no message of
  them. A press opens the sheet.
- Send each press with a request ID of its own and store none. The daemon
  accepts a change that is already made, while the receipt of a lost earlier
  request would answer a later press without doing anything. Offline, send
  nothing and say so. Show a refusal in the daemon's words.
- Everything that the device stores for the conversation stays until a deletion.
- The settings name the limit of the timer and the setting that changes it. No
  client edits the configuration.

Translate the console's line about archived conversations and its
[questions](03-mainstage.md#archived-conversations) with their fixed choices,
and show a pressed choice in the same words. Titles, paths and the user's
request stay as they are. `Approve` has the danger
tone only for the question that deletes a conversation.

## Delete a conversation

When `features.subjects` contains `delete`, **Delete conversation** is the last
entry of a conversation's actions, apart from the others and in red, and the
last button of its settings. Leave both out with an older daemon and for the
console. Either opens one sheet that reads the
[preview](07-event-delivery.md#delete-a-conversation) from the daemon.
[One module](../../client/deletion.js) decides its content and its steps.

The sheet shows the same facts in the same order as the
[terminal](05-tui.md#delete-a-conversation): title, directory, what is deleted
and what stays. A checkbox includes sessions that were opened outside Aeolus.
It appears only if there are any and is off at first.

- **Back** comes first, and **Delete conversation** never has the focus at the
  start. It stays disabled until a list has been on the screen for one second,
  so that a double press on what stood there before confirms nothing.
- With `blocked`, or if the preview cannot be read, say why and offer **Check
  again** in its place.
- After a refusal show the daemon's text and read the preview again. The
  checkbox starts again as well.
- After a lost response keep the sheet and say so. The same confirmation
  repeats the stored request with its ID, also after a restart of the app. A
  confirmation of another list or choice replaces it.
- Offline, disable the button and say that nothing was deleted, or that the
  deletion is not confirmed.
- Closing the sheet does not stop a request. Its result appears as a message.

A conversation leaves the screen with the snapshot, whoever deleted it. A
client that had it open shows the console and removes it from the way back. A
project that floats closes. The snapshot's `deleted` list also ends what the
client has stored for the conversation: drafts, messages on their way, answers,
messages to jobs, unconfirmed requests and the reading position.
[One module](../../client/stored.js) finds them. Some name only a run or an
inbox item, so it records their conversation when it writes them. Compare the list on
the first snapshot of a connection and whenever its newest entry changes, in
every tab of a browser. Write nothing for a conversation in the list. A
detached conversation is not in it and keeps all of this. The list holds the
newest 200, so a client that missed more keeps the text of the older ones until
it signs out in a browser or the app is removed.

## Builds

`expo prebuild` generates the native projects. They are never committed.
The application ID is `io.github.troymitchell.aeolus` on both platforms.
It is permanent from the first published APK on. A phone takes another ID
for another app, which gets neither the update nor the saved connection.
The icon and the splash show the shared mark in the shared colors. The splash
follows the system's light or dark mode and stays until the first screen.

| Artifact | Signing | Evidence |
| --- | --- | --- |
| `aeolus-android.apk` | A key supplied by the environment. Development builds use a disposable key and say so in the file name. | Emulator scenarios against a fixture daemon |
| iOS | None. [A script](../development/mobile-release.md#ios) can build an unsigned package. | Untested. Never published. |

A stable release fails without the production Android key. It never falls
back to a disposable one, because Android refuses an update signed by a
different key.

## Browser client

The listener serves the output of `pnpm build:web`, the same screens drawn by
react-native-web. The browser suite operates that build against a real
listener with a mouse, a keyboard and wide windows. A `.web.ts` or `.web.tsx`
file holds what only a browser needs, so a screen has one source.

The daemon never builds. The command line does so
[before a start](../guide/web.md#build-the-client-in-a-checkout). Without `web/`
the listener explains how to create it and still serves the app.
`web/build.json` names the sources and the files of a build. The daemon
compares both with the bytes it loaded, and the environment checks report an
outdated or damaged client. See
[building the browser client](../guide/maintenance.md#build-the-browser-client).
