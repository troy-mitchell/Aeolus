# Mobile and browser client

An Expo project with its own lockfile. The daemon's installation never
installs it. Read the [native client contract](../docs/specs/17-native-client.md)
and the [client rules](../client/AGENTS.md) first. The daemon serves the web
export to [browsers](#browser).

- Draw React Native components only. Never add a WebView, a DOM component
  or a web container. `@expo/dom-webview` and `@expo/log-box` come with Expo
  and stay excluded from native linking in `package.json`.
- Keep decisions another client would repeat in `client/`. This directory
  holds screens and the adapters in `src/platform.ts`, `src/storage.ts` and
  `src/access.ts`.
- The iOS code is untested. No workflow builds it. Mark what applies only to
  iOS as untested and promise nothing about it in the user guide.
- Generate `android/` and `ios/` with `expo prebuild`. Never commit or edit
  them. Change `app.config.js` or a plugin. Check the generated files after
  an Expo upgrade.
- The version comes from the root package. `version.js` derives a growing
  build number. Never lower one that was installed.
- Store the token only through `expo-secure-store`. Log no request.
- iOS ignores `NSAllowsArbitraryLoads` when `NSAllowsLocalNetworking` exists.
  The template sets the second, so `app.config.js` replaces the whole entry.
- Read signing keys from the environment during the Gradle build. A release
  build without one fails. Never generate or store a key in the checkout.
- Draw the icon and the splash with `scripts/icons.mjs` and commit the
  images. `plugins/splash.js` puts the splash into both platforms without
  another dependency.
- Shared modules outside this directory resolve helper imports through
  `metro.config.js`. Import them by relative path.
  The type check follows each import, so an imported module needs JSDoc
  types.
- Every screen also runs in a browser through react-native-web. Put what
  differs into a `.web.ts` or `.web.tsx` file beside the native one, such as
  `src/ui/platform`, `src/storage`, `src/access` or `src/screens/Setup`. Never
  branch on `Platform.OS` in a screen. Style with React Native properties only.
- A browser asks for the token and never for an address. Its form for an
  address exists only in an export with `EXPO_PUBLIC_AEOLUS_ADDRESS=1`, which
  lets a scenario operate the phone's setup.
- `scripts/packages.mjs` lists the packages inside a bundle from its source
  map. A release records their license texts.

## Browser

`pnpm build:web` in the root runs `scripts/build-web.sh`. It exports this
project to the git-ignored `web/`, which the [listener](../src/server/AGENTS.md)
reads at startup.

- `public/index.html` is the page and `public/page.css` holds only what
  react-native-web cannot express, such as the font faces, the focus ring and
  the colors before the script runs. The export copies everything in `public/`
  as it is, so keep only public files there. Bundle a font with its license.
- The listener's policy allows scripts and styles from its own files only. Add
  none to the page.
- Size the app once at the root. On a phone the keyboard can pan or
  shrink the visual viewport while the layout viewport stays put. Keep
  the editor, sheets and safe areas in that same frame. Commit a new
  width with the matching panel layout. A frame with the previous
  columns can move a reader near the end. Leave pinch zoom to the browser.
- Interpret no HTML from a message. Load no remote image and put no credential
  in a URL.
- Keep the primary token out of persistent browser storage. Remember a device
  only on request and clear only its own grant on sign-out.
- Read and write what a page stores through `src/browser.ts`. It never throws,
  and it knows whether drafts may outlive the tab. A value of a session needs a
  name with `aeolus.`, which signing out erases. Only the preferences listed in
  `client/kept.js` stay.
- A new file that decides the export and lies directly in this directory
  belongs in the list in `src/core/web-client.ts`.

Check the build with `tests/build.mjs`.

## Structure

| Path | Owns |
| --- | --- |
| `src/ui/` | Components, sizes and motion. No Aeolus state. |
| `src/session.tsx` | The connection, its state, sending, drafts, preferences and what is open |
| `src/access.ts`, `src/access.web.ts` | Signing in, staying signed in and signing out, on a phone and in a browser |
| `src/usage.ts` | The one reader of the usage for the bars in the header and the sheet |
| `src/storage.ts`, `src/storage.web.ts`, `src/browser.ts` | What stays on the device, and in a browser what its tabs share |
| `src/Shell.tsx` | Header, side panels, the page and the open sheets |
| `src/keys.ts`, `src/keys.web.ts` | Who answers a key in a browser. The app has none. |
| `src/screens/` | One file for each screen and sheet |
| `src/Gallery.tsx` | Every component in every state, for development |

## Components

Follow the [client design](../docs/development/client-design.md) for every
screen, including new sheets, empty states and setup. Put one `Sky` behind
the window. Group content on solid paper. Reserve `Glass` and `Frost` for
controls. Keep text sharp and the selected control legible with blur off.
Honor a browser request for reduced transparency without remounting a
control or waiting for a reload.
Use `Brand` for the product, `AgentMark` for providers and `SubjectMark`
for a conversation, including its folded turn, floating heading, archive
and confirmations. Share `ConversationTarget` across restore and delete.
Keep the two folded lines separate for measurement, focus and actions.
Keep shared sizes and hues in the design tokens. Inspect narrow and wide screenshots
in light and dark mode with English and Chinese text.

Import them from `src/ui`. The comments there describe the properties.

- Text: `Text` with a `kind` (`reading`, `body`, `small`, `label`,
  `heading`, `title`, `hero`), a `tone` and `lines`. `Span` styles a part
  of a text. `Markdown` draws a reply and `CopyButton` copies one.
- Marks: `Icon`, `AgentMark`, `Badge`, `Dot`, `Spinner`, `Elapsed`, `Meter` and
  `Shares`, which draws several limits as segments of one bar.
  Pair `SubjectMark` with a title. A decorative mark can repeat, and
  neither its hue nor its shape denotes the status of a run.
- Actions: `Button` and `IconButton` with a `kind` (`default`, `primary`,
  `danger`, `contrast`, `quiet`), `busy` and `disabled`. Use `contrast` for a
  neutral entry or recovery action. An `IconButton` can carry a number
  as its `badge`. Say it in the `label` too. `CompactButton` is lower and
  stands in a row or beside a text. Put what stops or refuses something last
  or at the other end, apart from the rest.
- Use `Section` with an action or counter. A `Group` places its caption
  outside one opaque surface for related settings. Inside it use `Rows`
  with `Row` or `Fact`. Reserve `Card` for separate results, `Fold` for
  details and `Empty` for a page with no entries. Keep a device's ID,
  confirmation and retry state together when the list is refreshed.
- Input: `Field`, `Switch`, `Segments`, `Options`. `Tabs` changes the page of a
  screen and looks like `Segments`. Let `Field` reflect a native edit during
  the render before `Sheet` publishes the next value. Keep the form in
  charge of clearing, replacing and submitting it.
- Above the screen: `Sheet`, `confirm()`, `toast()`, `useCovered()`. A `Sheet`
  follows the height of its content. One that is `fixed` does not, and its
  content scrolls itself. With `menu` it opens on a wide window below the button
  inside `MenuPlace`, and with `wide` it has room for two columns there. With
  `float` it is a whole screen above the one it was opened from, at the right
  edge of a wide window. What it shows keeps clear of the lower edge by itself.
  It is visible in its first frame, so draw what takes long after that one.
  `useCovered()` counts only what is above the caller, so a floating screen is
  covered by a question and not by itself. A `toast` can carry one action, such
  as **Undo**. It disappears by itself, so the same must be possible elsewhere.
  Keep a message clear of a newly opened sheet without restarting its timer.
  Withdraw an offer when it no longer applies, even on another device.
  Its position depends on what is open once it is drawn, so close a sheet and
  send the message in any order.
  Keep menu entries in keyboard order and use a divider
  between rows. Keep confirmations in the same overlay stack. Center their
  title and put the main action alongside Cancel. Draw at most one backdrop
  filter, on the foremost visible veil. Give each sliding panel its own
  `Sky` and keep its gradient IDs separate from the window's.
- Layout: `themed()` creates a `useStyles` hook from the theme's colors.
  `side`, `touch`, `bar`, `column` and `radius` are the shared sizes.
  `useBottom()` is the free room below, with or without the keyboard.
- `useBack(active, handler)` takes over the system back action, which is
  Escape in a browser.
- Anything else that reacts to a press: `Press`, never `Pressable`. It gives a
  mouse, a finger and the keyboard the same answer everywhere. Pass a plain
  `style`, name what it draws at rest with `fill`, and give a control without
  a visible name a `tip`. `Text` with `lines` shows its cut text by itself.
  `useTip()` explains any other mark. `tabKeys` moves between tabs and
  `tabStop` lets the tab key stop at the chosen one only. `rowKeys` moves
  through menu rows. `resultKeys` keeps search filters and the clear
  action out of the path from the field to the first result.
- Use `SidePage` for a full page beside the conversation. Keep its return
  target outside the scrolling content on a phone. Keep the workspace
  Activity panel available on desktop, even when the page changes.
  History restores the scroll position. A fresh visit starts at the top.
  On the web read the offset before detaching the page. A delayed scroll
  event belongs to that visit only.
- Use `UsageOverview` for a named quota. The ring, figures and detail bars
  share one reading. Never round the graphic separately or combine accounts
  in the ring. The glass button with role summaries uses the same reader.
  Reserve its space. A layout or scope change must never trigger a refresh.
- `PanelButton` opens and closes a side panel, as a drawer or beside the
  content. `usePanels()` tells which of the two it is and whether it is shown.
  Keep one position for a drawer and its docked panel. When the width
  crosses a docking threshold, check the controls on the panel itself.
  A reader with the right margins can still have a blank space beside it.
- `shortcut` on an `IconButton`, a `CompactButton` or a `PanelButton` is the key
  that does the same. Only the tip shows it. Take it from `useHint()`.
- An `IconButton` with `keepsFocus` leaves the focus in a field, for a press
  after which the user goes on writing.
- `PhoneDock` belongs to the phone layout of `usePanels()`. Keep the same
  three tabs and their positions in both panels and the folded composer.
  Keep one live `Field`, its hint and text metrics through focus changes.
  Hide the hint with its color so Android can still focus Write and keep
  the first input connection. Keep the hint within the same height limit
  on the web, including when it wraps in WebKit. Use `useFieldLineHeight()`
  for the line budget and let the input row grow from its content. A zero
  flex basis can clip the first line on Android. A panel or title change
  must not redirect a draft or mark a covered reply as read.

Take colors from `themed` or `useColors`, never a literal. Give anything a
finger hits 44 points and never a fixed height, because text grows with the
system font scale. Pass a state as `aria-checked`, `aria-selected`,
`aria-expanded`, `aria-busy` or `aria-disabled`. react-native-web ignores
`accessibilityState`. Mark the row of the open page with `currentRow`, as
`Row` does with `selected`. Pass a `testID` as `id`.

Whatever appears, disappears or changes its place says so with a short
movement, except at the first drawing of a screen. Use `Appear` for something
new, with `again` for a place whose content changes, `Presence` for something
that also leaves and `Chevron` for a mark that unfolds. Anything else animates
with `move` from `motion.ts`, which respects reduced motion. Animate only the
opacity and the transform. Both leave the layout alone and run on a phone while
JavaScript is busy. `LiveRows` does all of this for a list whose rows come and
go, and hands the focus of a row that leaves to the next one. `useDrawn()`
tells a component whether it was drawn before, for `still`.

Android differs from a browser where no scenario in Chromium shows it:

- `focus()` can run before a change that JavaScript has already made is drawn,
  also one frame later, and a field that is not editable yet ignores it. Give
  a field that gets the focus back `busy`, not `editable={false}`.
- The back action hides the keyboard and leaves the focus in the field, where
  another `focus()` does nothing. Call `Keyboard.dismiss()` first.
- A row that wraps, with rows inside that grow, takes the height of a line for
  each of them. Measure the parts and choose the lines, as `Segments` does.
- A sheet can open with a spinner and then fill the screen. Keep the
  scroll view inside its native frame while it moves. Check the text and
  the touch area after loading. The accessibility tree alone can contain
  the whole document even when the sheet shows only the first lines.

## Session

- `useSession((s) => …)` selects from `View`. It draws again only when the
  selected data changed. Select the few fields a component shows, or a view
  model from `client/`. Never return the whole state. Rows keep their
  identity by `key` or `id`, so give a list row to a `memo` component.
- A screen reads the conversation it belongs to from `usePlace()`, never from
  the session. The session already names the next one while a screen leaves.
  One whose conversation is no longer in the snapshot leaves at once, because
  it has nothing to show and its reader's place is written on leaving.
- `useActions()` returns functions that never change. `peek(subject, entry?)`,
  `go(page)`, `back()`, `show(sheet, params)` and `drawer(side)` navigate. Every
  press that leads to a conversation calls `peek()`, which decides whether it
  [floats](#floating-conversation). `open()` always changes the place. The
  way back is in `client/trail.js`, and in a browser `src/trail.web.ts` puts it
  into the browser's own history. The same file sets the title and the icon of
  the window. Something that covers the screen or the page
  takes over the back action only with `useBack`, which both ask first.
  `state()` reads the current state inside an event handler.
  `perform(request, label, danger)` asks the question of a request from
  `client/` and submits it. `submit(path, body)` sends a command once. Both
  explain a failure in a toast and resolve to undefined, in which case the
  draft must stay. A third argument of `submit` takes the explanation to a
  field instead, or nowhere for what the app sends by itself. `settle(path,
  body)` returns the whole outcome without a message, for a sheet that shows
  it, and replaces an unconfirmed request of the same path.
  `draft(id)` is the text of a conversation with its messages on their way, see
  `client/draft.js`. Only a composer changes or sends it. What the user sees of
  the messages is `sent` in the view, which belongs to the state beside it.
  `api(path)` reads and rejects with a `ConnectionError`.
  `archive(subject)` and `restore(subject, show?)` move a conversation, say what
  happened and know which one this client is moving. Restoring shows it with
  `peek()`, as any press does.
  `drafts` stores text for the connected daemon and survives the process, in a
  browser if it may outlive the tab, until the daemon reports its conversation
  as deleted. Follow a draft with `drafts.watch`, because another tab can send or
  clear what this one only shows. `places()` holds where the user stopped reading
  each conversation.
- Add a sheet to `Sheets` in `session.tsx` and to the table in `Shell.tsx`.
  It receives its parameters and `close`.
- `tr()` is not reactive. A new language draws every screen again, so call
  it while rendering and never at the top of a module.

`RunCardView` draws a turn from what `client/card.js` returns and reads no
session, so any place that shows a turn uses it. `RunCard` connects it to the
session. Keep the height of each of its lines independent of its text. The
`working` case of the conversation scenario measures that in every frame.

`WorkView` in the same file is the console at work. It has the lines of a card,
because the card of the turn takes its place. `WorkCard` connects it to
`turns` of `useActions()`, which is no part of `View`, so a report draws that
one row. `useWatching` lets the conversation ask the daemon only while such a
row is on the screen. The cases `consoleTurn` and `consoleReads` measure the
block and count the requests.

## Floating conversation

`src/screens/Float.tsx` shows a project above the console. `floats` in
`client/trail.js` decides when, and `peek()` in the session asks it. A screen
never decides that itself. `useTurn()` is the rule for a press on a turn, which
opens its conversation or, inside that, its details. `float` in the session
holds what floats. `expand()` makes it the place and `land()` closes it.

- It mounts the same `Conversation` as the page. `floating` in `usePlace()` says
  so, for what depends on the width of the window. A test ID can then be there
  twice, so a scenario looks for it inside `float`.
- `Still` stops everything inside it from reading the session. The page and the
  activity panel stand still while a project floats, and the project stands
  still while it closes. What goes on by itself, such as the reader of
  `/v1/live`, asks `useFloating()`.
- The body is drawn after the first painted frame, at once and not deferred.
  The lists animate with JavaScript in a browser, and each of those frames would
  start a deferred drawing over.
- Keep the measured viewport of the covered console through keyboard
  changes in the floating project. A reader close to the end can follow
  a new message without snapping to the end on a resize. Let the floating
  project and its full-page replacement measure their own viewports.
- `expand()` mounts the page below the project that still floats. `placed()`
  resolves once the page was painted in its place, and only then the project
  goes.

## Conversation list

`src/screens/ConversationList.tsx` mounts only the rows near the reader. A
browser first paints the reading position during entry. When the fade
finishes, it fills in the first pages for selection and browser search.
Keep those pages complete from the start with reduced motion.
The scroll view holds one child in place whenever the content
changes: the last one at the end, else a visible row. Its index counts the
head and the room above the rows, so keep the order of the children. Android
holds it itself, and iOS should (untested). `ConversationDevice.web.ts` does
it in a browser. A list that knows neither the child nor its height, like
`FlatList`, moves the text under the reader when a turn unfolds.

A row fades in if it arrives while the list follows the end, or if a press
unfolds it. The list decides that once, when the row mounts. A row that was only
out of reach is simply there.

`keep(key, change)` holds a pressed row while its turn folds. The scroll view
reports the size of its content on its own, sometimes long after the change.
Such a report never moves a held row. It only lets the list follow what comes
next if the end is near.
`regroup(change)` holds the reader while rows disappear: the first row that
begins on the screen and remains, else the request of the turn that fills it.

`ConversationPosition.ts` opens the list and writes the reader's place down,
by the rules of `client/position.js`. It belongs to one mounted conversation
and shares only the store, so several can be mounted. `ConversationVisits.ts`
holds what belongs to the conversation itself: its folds, its receipts and its
draft. A conversation that mounts while the same one is still there takes its
place. It starts with the place, the cursor and the news that the older one
hands over, and the older one writes nothing any more. `spot()` names the place
by a message, and `start` returns to it. Both measure below the line between
two turns, which the first row of a page does not have. A position is written
once the list rests, on leaving and when the tab or the app is hidden, never
for each scroll event.

The list leaves the end by itself for one reason: a new message whose beginning
would leave the screen. It then goes to the upper edge once. Decide that from
the rows that joined, in `draw()` and `commit()`, before the frame is painted.

A row may change its height at any time, in a browser also without a change of
the rows: a font that arrives after the text breaks its lines elsewhere. The
adapter then watches every mounted child, because the content itself keeps its
height for a while. The list measures the rows and holds its child before the
browser paints. Never make the list wait for a font.

Another width breaks all lines elsewhere, and four parties can hear of it first:
the browser's observer, a drawing of the rows, a scroll event and the event about
the size. Each calls `turn()`, which remembers the line at the upper edge while
the old heights are known. Until the reader moves, the list returns to that line
at every width and after a late font, and the line is also what is written down.
Never drop a measured height without measuring again in the same step. The list
would take a guess for its end and lead the reader there. A scroll event without
a movement cannot detect a reader leaving the end. If `look()` observes the
new offset before its event, use the matching viewport to update both the
line and the decision to follow the end. Keep pending jumps and changes in
row heights separate. A tab can be hidden in the very same frame.

Never scroll from a row. Whatever the list does by itself ends when the reader
scrolls, with a finger through `onScrollBeginDrag` and in a browser with the
wheel, the scroll bar or a key.

What only a mouse, a keyboard or a wide window needs in a conversation is in
`ConversationDevice.web.ts`. Its native counterpart names each part and does
nothing.

`client/keys.js` declares every key of a browser. A layer of the screen passes
what its keys do to `useShortcuts()` in `src/keys.web.ts`, which owns the only
listener. Return false if there is nothing to do, so that the browser gets the
press. `ConversationKeys.web.ts` moves through a conversation. It uses the
handle of the list and marks the row itself, because drawing the rows again for
each step would take longer than the step. `NavigatorKeys.web.ts` moves through
the list of projects while one of its rows has the focus. `rowKeys` does not fit
there, because it takes every button and begins again at the other end. A row
that leads to a place opens it through `useOpening()`, which takes the focus from
the row. The title in the header is a live region for that. The keys that work
everywhere and the sheet with all of them are in `Shortcuts.tsx`.
Keep Console first for the list keys even when it lives in the phone
dock. Include the inbox counts and each visible notice, including a
shortcut beside a project. Tab follows the physical controls. An incoming
notice must not replace the project row or take its focus.

## Verification

Install with `pnpm install --frozen-lockfile` in this directory, then run
`pnpm typecheck`. Build with `scripts/build-android.sh`, which checks the
finished file. `scripts/build-ios.sh` is untested. Exercise the installed
release build with `tests/emulator.mjs` or `tests/smoke.mjs`. `tests/stub.mjs`
mirrors the listener's checks. `tests/client-stub.test.ts` compares the two.

The gallery replaces the app when `EXPO_PUBLIC_AEOLUS_GALLERY=1` is set
during a build or an export. A normal bundle does not contain it. Work on a
layout with the web export, which takes seconds:

```sh
cd app
EXPO_PUBLIC_AEOLUS_GALLERY=1 node_modules/.bin/expo export \
  --platform web --output-dir /absolute/gallery
cd ..
node app/tests/web.mjs /absolute/gallery /absolute/screenshots
```

`tests/web.mjs` operates the components in Chromium under the listener's
content security policy and fails on any violation or warning. `serveExport`
in `tests/serve.mjs` also puts an export of the app in front of a fixture
daemon. `tests/access.mjs` signs in, restores, revokes and expires a browser
that way. The others operate the phone's form and need the export with
`EXPO_PUBLIC_AEOLUS_ADDRESS=1`: `tests/settings.mjs` the setup and the
settings, `tests/activity.mjs` the activity, history and usage and
`tests/projects.mjs` the project drawer, the inbox, questions and the search,
`tests/navigation.mjs` the header with what waits, the way back and the
browser's history, `tests/float.mjs` a project above the console,
`tests/deletion.mjs` deleting conversations on two devices and
`tests/archive.mjs` archiving and restoring them. Both use `tests/device.mjs`,
a browser that signs in, moves around and reads what it stores.
`tests/sending.mjs` holds answers and snapshots back while messages leave, and
`tests/keys.mjs` presses the keys of a browser.
`tests/conversation.mjs` measures every painted frame of a conversation, and
`tests/conversation-emulator.mjs` repeats the scrolling, reading and writing
with a release build. Its `floating` case opens a project above the console
and types on the software keyboard. Its `appearance` case checks the native
radio groups and compares saved choices with the daemon's record.
Check gestures, the keyboard and the system bars on a device. The optional
[linkedReading case](../docs/development/testing.md#mobile-client) checks read
receipts with a browser and the TUI on the same fixture daemon. Run it alone on
a test emulator.

`tests/pictures.mjs` takes the README pictures of the browser and the
terminal from a fixture daemon. `tests/terminal-picture.mjs` runs the
terminal client in tmux and draws its window. For the Android picture, run
`pictures.mjs` with `serve` and a picture directory outside the checkout. It
keeps the sample daemon and writes the port and the token to `serve.json`
there. Forward the port with `adb reverse`, connect the release APK in an
emulator and use the demo mode of SystemUI for a clean status bar.

`uiautomator` finds nothing on a screen that changes every second. Set the
global `transition_animation_scale` to 0, which is Android's reduced motion,
to stop the spinners. A running `Elapsed` still blocks it, so open such a
screen without one or tap by position. `adb shell input text` goes around
the keyboard. Press the keys that `uiautomator dump --windows` lists instead
when a field or its focus changes. Pause between the keys and repeat the
whole attempt, because a lost focus shows only in some of them. Also type
a whole word without reading the screen between taps. A slow check after
every letter can hide a lost edit in a sheet.
For fixture text use `await typeText(value)` to send one key at a time.
Check the focused field before submitting. Never retry a missed key or
include a credential in a failure.

Update the [user guide](../docs/guide/mobile.md) when a screen, message or
requirement changes. For a new screen or client, also follow the rule for
[overview documents](../docs/AGENTS.md#overview-documents). The
[release guide](../docs/development/mobile-release.md) owns the signing key
and test builds. See the
[test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
