# Codex executor

Run one assignment at a time with the native App Server. The user owns the
home of an alias. Aeolus owns the directories of its sessions.

- `profile.ts` finds and checks the home and prepares that of a session. Never
  write to the user's home, follow a `CODEX_HOME` or copy `auth.json`.
- `session.ts` keeps the native thread of a session and removes the session.
  Refuse links on the way. Never start a revision in another thread.
- `runner.ts` is a program of its own. Only the report goes to stdout. Keep the
  task, instructions, server settings and native error text out of arguments,
  activity records and errors.
- `failure.ts` reads structured fields only. Call a request refused only if the
  service declined it before any work. In doubt it is not.
- `probe.ts` sends one request with a disposable home. `quota.ts` reads the
  windows of a subscription in the same way.
- Personal extensions stay out. Check a new Codex release for further ones, for
  what it writes into its home and for retries that it does not report.
- Keep the effort levels in the order that the client defines.

## Verification

Run `node --test tests/executor-codex.test.ts tests/executors.test.ts tests/executor-accounts.test.ts`.
The tests use a stand-in for the App Server. After a change of the protocol,
also run the installed client against a loopback model without network access.

See the [guide](../../../../docs/guide/delegation.md#use-codex-cli),
[executor protocol](../../../../docs/specs/08-orchestration.md#executor-protocol)
and [repository rules](../../../../AGENTS.md).
