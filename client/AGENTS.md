# Shared client logic

Plain ES modules that every HTTP client can use: listener addresses, the
connection, snapshot merging, commands and problem labels. There is no
build step. JSDoc types are checked by the app's `tsc`.

- Take fetch, WebSocket, timers, visibility and IDs from the caller. Use no
  DOM, React, storage or platform globals. Put an adapter in `app/src/platform.ts`.
- Keep the [connection rules](../docs/specs/17-native-client.md#connection):
  the first snapshot authenticates, the socket carries only sequences, and
  only a 401 ends a connection. Every failure keeps its own kind.
- Never put the token in a URL or an error. Send Origin on writes and on the
  event socket, never follow a redirect.
- Keep a request ID until the daemon answers. Abort only reads when the
  client leaves the foreground.
- Until the [web transition](../docs/specs/17-native-client.md#web-transition),
  `web/model.js` holds the same merge and reconnect rules. Change both and
  keep the shared cases in `tests/client-connection.test.ts` passing.
- Return an English key for a problem and translate it in
  [ui/zh-CN.json](../ui/AGENTS.md).

## Verification

Run `node --test tests/client-*.test.ts` from the root and the app's type
check. `client-connection` controls the clock, the socket and every
response. `client-daemon` runs the same module against a real listener.

See the [test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
