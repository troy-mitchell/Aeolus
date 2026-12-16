# Executor account sources

Translate third-layer account observations into validated items. Keep
provider protocols here. [Routing](../executor-routing/AGENTS.md) owns
caching, budgets, selection and durable state.

- Resolve sources from the user's delegation policy. Keep project data,
  executor profiles, credentials and raw diagnostics out of observations.
- Preserve command version 1, source identity and units. Validate IDs,
  quantities and dates before returning a snapshot. Unknown is not zero.
- Bound response sizes and deadlines. Cancel on disposal. Never send a
  model request or create a session to check a balance.
- Use synthetic accounts and loopback services in offline tests.

Run `node --test tests/executor-*.test.ts`. Check missing credentials,
malformed replies, timeouts, source changes and restart behavior.
See the [account contract](../../../docs/specs/14-executor-routing.md)
and [repository rules](../../../AGENTS.md).
