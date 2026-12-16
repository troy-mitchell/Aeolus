# Executor account sources

Translate third-layer account observations into validated items. Keep
provider protocols here. [Routing](../executor-routing/AGENTS.md) owns
caching, budgets, selection and durable state. See the
[Copilot](copilot/AGENTS.md) and [New API](newapi/AGENTS.md) boundaries.

- Resolve sources from the user's delegation policy. Keep project data,
  executor profiles, credentials and raw diagnostics out of observations.
- Preserve command version 1, source identity and units. Validate IDs,
  quantities and dates before returning a snapshot. Reject missing amounts.
- Bound response sizes and deadlines. Cancel on disposal. Never send a
  model request or create a session to check a balance.
- Keep credentials in private files. Pass the token only to the selected
  provider. Invalidate replaced credentials before accepting a reply.
- Use synthetic accounts and loopback services in offline tests.

Run `node --test tests/executor-*.test.ts`. Check missing credentials,
malformed replies, timeouts, source changes and restart behavior.
See the [account contract](../../../docs/specs/14-executor-routing.md)
and [repository rules](../../../AGENTS.md).
