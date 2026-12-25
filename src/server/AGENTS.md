# Local daemon API

Translate local HTTP requests into dispatcher actions and expose snapshots,
health, quota and the event stream. Coordinate payloads with the Rust client.

- Validate methods, target IDs and event cursors before acting.
- Keep command identity stable across retries. Reject mismatched payloads.
- Take the deletion and archive steps from their `prepare` before opening the receipt transaction. They run Git. Keep `deleted` and `archived` in both snapshots, `deleted` free of titles and `archived` free of content.
- Preserve snapshot capability flags and explicit errors for disabled services.
- Serve running console turns from `/v1/live` without an event, a snapshot or
  a write. The thinking in it belongs in no log.
- Read `receipts` in the same step as the state of the answer. Never put them
  into the state, its revision or a body that another reader shares.
- Respect stream backpressure and release timers when clients disconnect.
- Keep event order and resume cursors compatible with the terminal reader.
- Derive the console timeline from the visible snapshot. References are
  snapshot-local. Preserve the original IDs, routing history and inbox owners.

## Verification

Run `node --test tests/daemon.test.ts tests/cli.test.ts tests/faults.test.ts tests/deletion-http.test.ts tests/archive.test.ts`.
Check invalid cursors, reconnect, repeated commands and disconnect cleanup.
Run terminal transport tests for wire changes.

See the [related guide](../../docs/specs/07-event-delivery.md) and [repository rules](../../AGENTS.md).

`web-files.ts` reads the [browser client](../../app/AGENTS.md#browser) once and
compares requests with its names. Never build a path from a request. Only
files named after their content may be cached. Without a build the listener
explains how to create one and the API goes on. Keep public files separate
from local process administration. Authenticate before snapshots, commands and socket
notifications. Serve the root license verbatim. Test origin denial, cursor
replacement, reconnects and cleanup in tests/web.test.ts. Test files, their
headers and a missing or outdated build in tests/web-client.test.ts. Test
what a snapshot says about commands in tests/web-receipts.test.ts.
Keep device grants in the listener's private registry. Require both
credential halves and check revocation on open sockets. Run
`tests/web-devices.test.ts` for credential and file compatibility.
