# Local regression tests

Keep the default Node suite deterministic and isolated. Root-level
*.test.ts files are selected by both test and coverage scripts.

- Use temporary homes, local sockets, synthetic settings and fixture responses. Isolate state before importing modules that capture paths.
- Reproduce the smallest failing sequence and assert externally visible results plus cleanup.
- For [persistent changes](../docs/development/testing.md#state-compatibility),
  use a disposable copy of a representative older format. Check preserved
  values after restart and after any supported older write. On refusal,
  assert unchanged storage as well as the error.
- Never start the command line from this checkout with the browser client
  enabled. It would run the real build. Use the copy in `web-checkout.ts`.
- Use controlled barriers for races. Test delivery, cancellation and restart at the boundary where evidence can be lost.
- Drive deadlines with an injected clock. Never sleep to reach a scheduled
  check, and assert that ticks before it write nothing.
- Count model requests, writes and dispatches when checking duplicate effects.
- Preserve explicit skip reasons for missing host capabilities. Never silently fall back to a live client.
- Keep [live tests](live/AGENTS.md) outside default discovery.

## Verification

Run the focused file first. Inspect the case count, then run the shared
checks from the matrix. Verify fixture processes exit and temporary files
are removed even on failure.

See the [related guide](../docs/development/testing.md) and [repository rules](../AGENTS.md).

Run `node --test tests/architect-availability.test.ts tests/quota.test.ts`
for busy candidates. Check partial reports against fixed expiry, shared
reads, late denial, setup errors and recovery after restart or cancellation.
