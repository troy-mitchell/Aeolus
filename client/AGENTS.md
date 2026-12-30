# Shared client logic

Plain ES modules that the app uses on phones and in the browser. Tests run
them without a build step. The app's `tsc` checks their JSDoc types.

- Decide here what a client shows and offers. Take the state as a parameter
  and return plain data. Leave elements, focus, scrolling and dialogs to the
  caller.
- Return rows in display order with a stable `key` and their final text. An
  action carries its confirmation and exact request. Pass the time as `now`,
  and report when a row has to change as `since`, `after` or `until`.
- Keep a form or a request in progress in a small object with explicit
  transitions, like `delegationSwitch()`. Repaint it from its `view()`.
- Take fetch, WebSocket, timers, storage, visibility and IDs from the caller.
  Use no DOM, React or platform globals. `tests/client-modules.test.ts`
  compiles these files without them. The adapter is `app/src/platform.ts`.
- Import only other files of this directory, with a relative path.
- Take labels through `tr`, numbers through `number` and times through `date`
  from `text.js`. Return an English key for a problem and translate it in
  [ui/zh-CN.json](../ui/AGENTS.md). Keep identifiers and message bodies
  untranslated.
- `card.js` decides what the card of a turn shows and what stays of it once
  the turn is over. The state, the reason of a wait and the actions of a run
  come from `run.js`, public updates and subagents from `progress.js`, jobs
  from `job.js` and the details with their history from `activity.js`. A card
  has two lines whatever there is to say, because their height must not
  change. Leave a fact that needs no decision to the details. `decision.js`,
  `project.js`, `environment.js`, `devices.js` and `deletion.js` serve one page
  or dialog each. Keep the lists of `deletion.js` in step with
  `tui/src/view/delete.rs`.
- `archive.js` says what a client knows about an archived conversation and
  translates the daemon's fixed texts about them and its question for the
  place of new work. Change its cases in
  `tests/fixtures/archive.json` for the terminal too. An archived conversation
  is in `state.archived` and never in `subjects`.
- `grouping.js` decides which project a conversation belongs to, the order of
  both, and how two projects or two titles of the same name are told apart. The
  terminal repeats these rules in `tui/src/shell/projects.rs`. An older daemon
  sends neither `key` nor `last`. Then the directory and the order of the
  snapshot count. Nothing that a model writes may move a row. The same module
  keeps the folded projects of a device.
- `menu.js` decides what the menu of a conversation offers and where it opens
  beside a row. The terminal lists the same entries in the same order in
  `tui/src/shell/menu.rs`. Build it for the ID and the present state, never for
  what a row showed.
- `project.js` decides where a new conversation can work, and which part of its
  form is missing or refused. The list and the menu ask it with `startable()`.
  `folders.js` is the browser for the daemon's folders. It ignores an answer that
  is late and words what the daemon says about a directory for both.
- `rename.js` is the form for the title of a conversation, by the same rules as
  `tui/src/shell/rename.rs`. The daemon decides whether a name is valid.
- `moves.js` names the rows of a list whose order changes, so that a browser
  holds the others in place. Take the keys of such a list from it.
- `usage.js` reduces every limit to one share for each architect and account
  and to an average for each role. It also decides when to ask again, with the
  timer of the caller.
- `live.js` decides what the console shows while it works on a message, and
  reads it beside the snapshot. The terminal repeats its rules in
  `tui/src/live.rs`. Change `tests/fixtures/console-work.json` with either.
  Never store a record or put one into the state.
- `keys.js` declares the keys of a browser: the letter, the name and when a
  press counts. It also decides where the focus goes in the rows of
  `transcript.js` and in the list of projects. Nobody else compares a key with a
  letter. The list in `docs/guide/web.md` has the same rows.
- Describe the state you read in `snapshot.js` and import its types. Keep one
  description for every module.
- Draw icons from `icons.js` and replies from the tree of `markdown.js`. Pass
  the lexer in. Public progress is one line and takes `emphasis` instead. Any
  other message on one line takes `summary`, or `excerpt` with `flatten`. Change
  the cases in `tests/fixtures/replies.json`, `emphasis.json` and
  `summaries.json` for the terminal too. The tree has no HTML, image or address other than http and
  https, and its depth is limited. Never add a node that a client would have
  to interpret.
- Build view models from plain data. `reuse` in `reuse.js` keeps the identity
  of unchanged parts between two of them, so a client redraws only the rest.
- Follow the [browser and Android design](../docs/development/client-design.md).
  Keep both schemes in `theme.js`. Mirror the colors used before loading in
  `app/public/page.css`. Distinguish text, primary controls and decoration.
- Name a conversation by its title, also an archived one. A daemon still
  sends `titleIcon` and `appearance` for v0.1.7 clients. Ignore both.
- Derive the Usage ring and tiles from the actual meters with `focusUsage`.
  Keep independent model groups, windows and budgets separate and retain
  the source's freshness label. The header's role averages remain separate
  from this single reading. A layout change has no network side effects.
- An open conversation takes its rows from `transcript.js` and its composer
  from `compose.js`. `navigation.js` describes what surrounds it and counts
  what waits for the user in `outstanding`, the only place that does.
  `trail.js` names each place and the way back, and `floats` in it decides
  which conversation opens above the console. `leads` in `card.js` decides
  where a press on a turn goes. `position.js` decides where a conversation
  opens and what is new there. Take both from it and keep no second memory.
- `draft.js` owns the text of a conversation from the composer until the daemon
  has it: the draft, the messages on their way and their order. Keep one object
  for each conversation, because two composers can show it and only one may
  write. Pass a new state to `follow()` before anything draws it. `pending.js`
  turns those messages into rows where the daemon's own entries will stand.
  Match them by the receipt and never by the text.
- Submit every request through `commands.js`, the only owner of request IDs. A
  message takes `deliver()`, which asks the daemon after a lost answer. Anything
  else keeps its ID for the same request, which the user repeats. Only `move()`
  in `archive.js` and `preferences.js` do not use it, because the receipt of a
  lost request would answer a later press for the same change.
- `preferences.js` holds what the daemon keeps for every client. A press shows
  before the daemon has it. Pass each new state to `follow()` and draw both
  together. What belongs to one device goes into the adapter's storage instead.
- What a client keeps passes two modules, and each rule has one owner.
  `stored.js` knows conversations. It wraps the device's storage and drops what
  belongs to a deleted one. Name the subject in the key of anything new that a
  client keeps for a conversation. A key that names only a run or an inbox item
  needs its row in the snapshot at the first write. All reading positions share
  one value, and only this module drops single ones from it.
- Below it `kept.js` knows the tabs of a browser. It decides which of them share
  a value, what outlives a tab and what signing out leaves. The app passes both
  storage areas in.
- Keep live reply eligibility and read coverage shared. A posted reply is
  read through its own entry, with or without a notice. Measure a complete
  preview with a read address as its own row. Folded excerpts, truncated
  text and activity cards never supply coverage.

## Connection

- Keep the [connection rules](../docs/specs/17-native-client.md#connection):
  the first snapshot authenticates, the socket carries only sequences, and
  only a 401 ends a connection. Every failure keeps its own kind.
- Never put the token in a URL or an error. Send Origin on writes and on the
  event socket, never follow a redirect.
- Keep a request ID until the daemon answers. Only `error.rejected`, its 409,
  settles a write that failed. Abort only reads when the client leaves the
  foreground.
- The app reports the background and loses its stream there. A browser tab
  keeps its stream and only asks for a `refresh` on return. Change either
  behavior in its adapter. `tests/client-connection.test.ts` runs both side
  by side.

## Verification

Run `node --test tests/client-*.test.ts tests/browser-*.test.ts` from the
root, the app's type check and the [browser suite](../tests/browser.mjs).
`client-connection` controls the clock, the socket and every response.
`client-daemon` runs the same module against a real listener.
`client-icons` checks each shape against the elements that both clients draw.

See the [test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
