# Shared client logic

Plain ES modules that the browser and the mobile app both use. There is no
build step. The daemon serves every `client/*.js` file under `/client/`.
The app's `tsc` checks their JSDoc types.

- Decide here what a client shows and offers. Take the state as a parameter
  and return plain data. Leave elements, focus, scrolling and dialogs to the
  caller.
- Take fetch, WebSocket, timers, storage, visibility and IDs from the caller.
  Use no DOM, React or platform globals. `tests/client-modules.test.ts`
  compiles these files without them. The app's adapter is
  `app/src/platform.ts`.
- Import only other files of this directory, with a relative path.
- Take labels through `tr`, numbers through `number` and times through `date`
  from `text.js`. Return an English key for a problem and translate it in
  [ui/zh-CN.json](../ui/AGENTS.md). Keep identifiers and message bodies
  untranslated.
- Change a color in `theme.js` and in `web/style.css` together.
- List a module that the browser imports as a `modulepreload` in
  `web/index.html`. The web test compares that list with the actual imports.

## Connection

- Keep the [connection rules](../docs/specs/17-native-client.md#connection):
  the first snapshot authenticates, the socket carries only sequences, and
  only a 401 ends a connection. Every failure keeps its own kind.
- Never put the token in a URL or an error. Send Origin on writes and on the
  event socket, never follow a redirect.
- Keep a request ID until the daemon answers. Abort only reads when the
  client leaves the foreground.
- Until the [web transition](../docs/specs/17-native-client.md#web-transition),
  `web/connection.js` holds the same merge and reconnect rules. Change both
  and keep the shared cases in `tests/client-connection.test.ts` passing.

## Verification

Run `node --test tests/client-*.test.ts tests/browser-*.test.ts` from the
root, the app's type check and the [browser suite](../tests/browser.mjs).
`client-connection` controls the clock, the socket and every response.
`client-daemon` runs the same module against a real listener.

See the [test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
