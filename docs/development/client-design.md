# Browser and Android design

The desktop browser, the phone browser and Android use one visual language
and the same React Native controls. Adapt to available space, the keyboard,
the pointer and the safe area. The [native client contract](../specs/17-native-client.md)
defines navigation, drafts and what counts as read.

## First connection

Place the wind mark over two slanted tiles inside a pair of orbits. Put
this illustration beside a single form on a desktop and above it on a
phone. Scale it down or drop it when the keyboard needs the space. Keep
the inputs mounted through that change. Preserve the browser password
manager fields, the explicit remember switch and the separate address and
port on Android. Never put a credential into a heading or a status label.

Reuse the mark and orbits on the first empty console. Give the user two
ways in, a solid neutral button to start work and a glass button to search.
Show real work, a conversation name or a setup instruction in preference
to this invitation.

Use one connection indicator. Let the activity footer take over from
the header on a wide screen. A project keeps its directory under its name.
If the connection stays down, add a compact notice with a manual retry.
Tell the user that work can continue on the daemon. Keep their draft
available. Never infer a stop or invent a retry time.

## Settings

Keep General, Environment (when supported) and About in one tab strip.
Preserve unsent edits while switching tabs. Show the three appearances as
miniatures, with both a ring and a check on the selection. Put language
and access in separate groups. Device cards use the short ID and dates
from the server. Keep the warning visible if a revocation is unconfirmed.

Group readiness checks by role and separate blocking findings from optional
tools. Timestamp a successful read and identify stale results on failure.
Keep the actual daemon version, source and license texts available in About.
Keep the full text selectable. A sheet that replaces a spinner with a
document needs the same reading and touch area as one that opens with
the document already loaded. On Android, keep the whole moving body
inside its frame, even when the keyboard changes the space available.

## Layers

- Draw one stationary `Sky` in the window. Each sliding side panel needs
  its own sky with independent gradient IDs. Docked panels share the
  window's background. The top blends blue at the left
  with lilac and a little rose at the right. Fade to a neutral canvas near
  the middle. Dark mode uses blue and graphite over near black. The sky
  never follows a scrolling row.
- Lay reading surfaces on opaque `paper`. Keep a single plane for a wide
  conversation. On a phone group an answer with its source and actions.
  Use a pale blue bubble on the right for the user's words. The sender
  and alignment must still distinguish a message without its color.
- Use `Glass` or `Frost` for navigation, a floating composer and quick actions.
  Leave the text sharp. Use thin glass only over the sky. A light rim and
  soft shadow separate the controls from the canvas. Browsers can blur
  the backdrop. Android and browsers without that effect increase the
  surface opacity over moving text. Never blur an entire page or its rows.
  If the browser requests reduced transparency, use solid paper for
  controls and remove the blur behind sheets. Follow changes in either
  direction without disturbing focus.
- Use solid sheets. Show a grabber on a bottom sheet and dim the view
  behind it once. A wide dialog stays centered. Anchor a short menu to
  its trigger when space permits. Keep a warning and its action close
  together, away from the usual affirmative action. Apply a light backdrop
  filter only to the foremost visible veil in a browser. A floating menu
  keeps the surrounding screen visible.

## Forms and decisions

Start conversation settings with the mark, title and directory. Keep the
architect and current work distinct from the controls that change them.
For a new project show the selected architect's model next to the choice.
Keep the first message through a failed request. Disable the controls
while waiting for its receipt.

Give a project question its source, the full question and the choices in
reading order. Offer free text only when allowed. Clear the local validation
hint as soon as the answer is valid. Editing cannot confirm delivery or
make a stale question current, so keep those warnings. Keep the action in the
footer within reach of a thumb. A short confirmation uses a centered
title, a clear verb and a way to cancel. On a short screen drop the
decorative icon before taking space from the text or actions.

When an Android sheet changes around a field, keep the current text under
the cursor. A letter can arrive before the form has published the previous
edit. Check a continuous word as well as the first key, a clear and a
replacement from the form.

## Scale and color

Read `client/theme.js` and `app/src/ui/sizes.ts` for the actual values in
both schemes. Dimensions are logical points. Use the shared components
before adding a local style.

| Element | Starting point |
| --- | --- |
| Page title | Instrument Sans semibold, 32 with a 39 line height |
| Dialog or panel title | Instrument Sans semibold, 22 with a 28 line height |
| Conversation | 16 with a 25 line height, system fallback for other scripts |
| Body and metadata | 15 and 12.5 respectively. Use tabular figures for changing numbers |
| Reading pane, sheet, card | Corner radii of 32, 36 and 26 |
| Bubble, field | Corner radii of 22 and 16 |
| Phone content | 18 at the sides, 12 between groups, 18 inside a card |
| Desktop at 1440 | 244 for projects, 802 for the conversation, 298 for activity, 24 around and between them |
| Desktop text | Center up to 706 for messages and 730 for the composer. Secondary pages use up to 790 |
| Controls | Give a finger at least 44 by 44. Let the height grow with text |

Use green for the primary action and live work, blue for navigation and
unread content, amber for attention and red for danger. Give every state
a name or a distinct shape. Keep a contrast ratio of at least 4.5 for
normal text on the reading surface, for the primary action and for labels
directly on the sky. Check each gradient endpoint in both schemes.

A conversation has a title and a colored `SubjectMark`. Use the identity
from `client/appearance.js` wherever it appears. The mark belongs to the
conversation. `AgentMark` identifies the provider. A dot, label or clock
describes current activity separately. Never use a file path or remote
image as an icon.

Preview a new mark beside the conversation title in a separate sheet.
Keep the saved mark in the workspace until confirmation. Use labeled groups
for the symbol and color. Give each group its own automatic choice and
keyboard stop. Keep Save in reach even when the grid scrolls.

## Run details

Put the project mark, title and agent beside a way back to the source.
Show reported measurements in a short strip with individual labels. Keep
the elapsed clock local to its cell. Count tool calls with a known outcome.
Output tokens exclude the incoming context. Leave a reading out if the
attempt is incomplete or its totals could span multiple commands.
Use time, a small glyph and text for a history event, in daemon order.
An attempt change removes the old measurements and controls together.

## Instructions for a job

Put the action in the sheet title and the selected job beneath it.
Keep its project, executor, state and task together above the editable
instructions. They describe the target when the sheet opened. A live
update must never attach a draft to a different job or attempt.

## Folded turns and live cards

A request and its result occupy one rounded surface. Join the edges only
for the two consecutive rows of the same turn. Keep each row measurable
on its own. The project tile and request expand the turn, the project
link opens the original message and the result opens its reply. Keep the
full project name in the link label. A request without a project has a
chevron. Use the same leading edge for that control in the open turn.

The reply excerpt is reading text. Use the body size (15) or larger and
keep ordinary replies at a contrast ratio of 10 or more on both folded
surfaces. The author, clock and status can use the smaller label size.

Keep the running card and the console block it replaces the same size.
Reserve the update and step lines while they are empty. Place a mint disc
behind the activity ring and keep the status in words next to the agent.
A completed run takes one line. Changing tools, elapsed time or preview
content must leave the reader's selection in place.

Announce a change of phase once to a screen reader. Keep the announcement
separate from the clock and changing progress lines. On Android use a
label so there is no second copy of the status to paint over the card.

On short screens share one footer row between Usage, Settings and the
theme switch. Keep full hit targets and spoken labels when only the icons
fit. Leave room to see the archive heading and the rows it opens.

Use the same project mark in the archive, search and confirmation sheets.
Show the full destination name and directory before restoring or deleting.
Group the items that stay separately from the items that will be deleted.
Keep the confirmation action outside the scrollable content.

A temporary message follows the frontmost surface. Place it above the
composer, below a floating heading or above a question, clear of the
choices. Moving it keeps its expiry and must not announce it twice.
Withdraw an undo action as soon as the corresponding archive ends,
including when another device restores or deletes the conversation.

## Usage

Put the role bars in a single glass button. Reserve the slots for the
marks, numbers and reset hints before data arrives. Draw a provider mark
only for a single known provider. Use a role mark for a mix. Keep the
individual readings in the accessible label. Deduct the visible side
panels, safe areas, controls and title before choosing a layout. Include
the buttons that move to the header when the keyboard opens. Use the
single line only if there is room for both reset hints. Keep the height
of the header constant.

Name one account or model group and one limit inside the ring. The arc
uses its remaining share with the same precision as the bar. Draw the
track alone for zero. Leave the ring out when there is no measured limit.
Keep reset times, cached states and separate budgets visible. A pair of
small tiles can show a second window and an executor budget with their
own names. At large text sizes place the figures below the ring. Offer
a compact list for comparing all sources. Changing the layout or scope
uses the same data and keeps the same refresh schedule.

## Floating conversation

Open the project above the console using the same reader and composer
as the full view. Keep it within 640 points plus any right safe area.
Use the phone's separate paper replies here even on a wide desktop.
Give it the project mark, its name, an expand action
and Close. Keep the phone dock on the underlying page. A thin green rule
in the margin locates a requested message without tinting its text.
Keep long project names from displacing the sender, time or copy action.

## Navigation

On a phone keep Projects, Console and Activity in the same order. In a
conversation the fourth space holds the composer. Give a secondary page
its own bottom return button, outside the scroll view. On a wide window
keep Activity alongside Inbox and Settings. Only an open project narrows
Activity to that conversation. Always leave a visible connection indicator
when the user hides the panel.

Keep a drawer attached to its edge when the window grows wide enough
to dock it. A previous swipe or closing animation must not move it out of
reach. When space narrows again, leave the drawer closed. Keep the
conversation at the same reading position through both changes.

Keep Write round regardless of the length of the current title. A hint
uses the same height limit as the field. Verify this both before and
after focus. Let the editor grow with the text up to its line limit,
then scroll within it. Match this height to the system text size.
The button and the first line need their full height even when there
is a recipient below the field. Keep the recipient a full touch target
throughout the turn. Pressing it focuses
the draft without moving the cursor. Queue and Interrupt occupy that same
row as the turn starts, keeping the message above it in place. Closing a
sheet can return to an open draft. Never reopen a parked editor just to
restore the last focus.

On a phone the browser can leave the page at its original height while
the keyboard covers part of it. Fit the whole app to the visible area
and follow its offset at normal scale. Keep the layout still during pinch
zoom. Keep the last usable frame while the viewport reports zero size.

Lead Inbox with separate counts for decisions and unread replies. Keep
quiet reminders and ignored entries in their own lists. Give the entire
row a target and leave its explicit actions independently reachable.

Give keyboard help a full-width settings row. Group the shortcuts by
where they work, align key caps on the right and let the label wrap.
Keep a visible keyboard outline around both lines of a folded turn. Use
the green reading guide for that outline and blue for focused controls.
Show a shortcut in the tooltip only where that shortcut works.

Keep the search field, clear button and filters above the results. Use
the same mark for a conversation and its matches. Leave room for the
keyboard. Keep the height stable as the results change.

In Activity history, keep the project mark, title and local time on one
line. Divide the list by local date and separate undated runs. Keep search
in the header. Filter in the current conversation or across the workspace
according to where history opened. Keep a way to open each attempt.

## Interaction

Keep controls in the same relative positions when a message changes, a
count increases or a connection recovers. Keep source text selectable.
Allow long titles to yield to controls. Provide the full name to assistive
technology. Respect a remembered reading position and avoid moving the
composer when a status changes.

Render the visible rows first while a conversation fades in. A browser
then fills in the rest of the loaded page for selection and Find, holding
the same text in place. Skip that staging with reduced motion. Long
histories still mount a window around the reader.

Use the shared motion helpers. Fade and slide a newly opened view, show
where a sheet came from and move the selected segment. Animate transforms
and opacity, keep identity across live updates and skip nonessential
motion when requested. A full-width drawer has no outer shadow. While
it slides, use the rim and a denser tint on the controls. Restore their
shadows and backdrop only on the surface that comes to rest in view.
Respect focus, Escape, Android back and browser
history. Keep text input and its main action in reach above the keyboard.

## Checks

Use the [browser and app scenarios](testing.md#mobile-client) and inspect
the rendered screens. Check both schemes, English and Simplified Chinese,
a narrow phone with its keyboard, a resizing desktop and larger text.
Check hover, visible keyboard focus, touch, reduced motion, offline states
and partial data. Verify a real Android export on an emulator. The browser
address-form export covers interaction but cannot verify system bars,
native font loading, system back or the Android keyboard.
