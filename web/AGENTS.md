# Browser client

Keep application state in the daemon. Render untrusted text with DOM text
nodes, including Markdown. Never interpret model HTML, fetch remote images
or put credentials in URLs. Pin submit and question identity across refresh
with `client/commands.js` and `client/compose.js`.
Use the daemon timeline for console grouping and stable entry IDs for
folds and links. Keep decisions that another client would repeat in
[client](../client/AGENTS.md). The page reaches the daemon through
`client/connection.js`. `platform.js` gives it the browser's own requests,
timers and tab visibility. The rules for clearing a notice are in
`client/reading.js`. `app.js` only measures visible rows.
`panels.js` and `progress.js` draw what `client/run.js` and its neighbors
return. Bind activity details to the subject, run and attempt with
`client/activity.js`, which ignores late responses. Preserve focus while
updating an open dialog.
Separate explicit `previousSession` child rows from current counts in
compact cards and dialogs. Keep unmarked unknown rows visible.
Use [shared interface labels](../ui/AGENTS.md) and preserve keyboard and
touch access. Run the web tests and inspect both themes at phone and desktop
widths. `workspace.js` draws the navigation and activity cards that
`client/navigation.js` describes. Reuse model grouping and safe progress
labels for the sidebar, cards and detail dialogs.
Keep covered messages and rows crossed by an animated jump out of read
receipts. Follow the [terminal's coverage rule](../docs/specs/05-tui.md#interaction).
Check keyboard focus, drawer dismissal and resizing in the
[browser suite](../tests/browser.mjs).
Keep the static allowlist in `src/server/web.ts`, the `modulepreload` list
in `index.html`, the distribution layout and its asset smoke tests
synchronized. Bundle fonts and icons with
their licenses.

Keep the delegation switch's value, request identity and confirmation in
`client/delegation.js`. `conversation.js` renders its dialog and the sidebar shows its marks.

Keep login and restoration in `access.js` independent of workspace
loading. Bind handlers before exposing the form and keep connection
failures distinct from credential rejection. Exercise startup with
[delayed browser requests](../tests/browser-access.mjs).
Keep the primary token out of persistent browser storage. Require
explicit enrollment and clear only the matching device grant on sign-out.
