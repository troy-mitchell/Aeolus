# Local readiness

Aggregate typed local checks for CLI, setup, admission and client status.
Keep provider-specific requirements in their adapters.

- A local check never starts clients, calls inference, refreshes credentials
  or changes durable state. Never claim a login or allowance from metadata.
- Return stable issue codes and safe actions. Do not serialize filesystem
  paths, endpoints, settings, exception messages or secrets to clients.
- `web-client.ts` judges a browser client by its bytes. The running daemon
  passes what it read at startup, `aeolus web status` what the listener sent.
  The doctor compares the files on disk for the next start.
- Separate mandatory console and architect requirements from optional
  capabilities. Do not gate cancellation, history or recovery on setup.

Run `node --test tests/environment.test.ts` with the affected client and
adapter tests. See [the root rules](../../../AGENTS.md).
