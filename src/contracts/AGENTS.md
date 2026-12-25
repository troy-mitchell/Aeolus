# Shared contracts

Define the data exchanged with architect, executor, quota and model
implementations. Keep the contract usable without starting a client.

- Pass work profile locations separately from private login state and the assignment policy.
- Preserve the distinction between exchange, subject, session, run and attempt IDs.
- Keep optional fields meaningful. Define behavior for missing and malformed values.
- Document units and the difference between streaming evidence and terminal results.
- Check producers, consumers, fixtures and persisted records together.
- Keep client command lines and provider-specific parsing inside adapters.
- Mask credentials only in `redact.ts`. It follows a pinned commit of another
  project. Compare a change with that source, mark a difference with "Unlike
  Hermes" and keep `redact.LICENSE` and the commit in both files current.
- Add every new shape to `tests/redact-cases.ts`, with a text beside it that
  looks similar and has to stay unchanged.

## Verification

Run `pnpm typecheck` and `node --test tests/contracts.test.ts tests/redact.test.ts`.
Exercise the affected adapter and consumer suites too. Include an older
record and a client that omits optional fields.

See the [related guide](../../docs/specs/02-capability-hub.md) and [repository rules](../../AGENTS.md).
