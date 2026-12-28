# Executor routing

Cache observations from [account readers](../executor-accounts/AGENTS.md)
and own pre-launch admission. Keep
architect quota, console models and client protocols outside this module.

- Read trusted local programs only from validated delegation configuration.
  Never send project data, task text or credentials. Bound runtime and output.
- An executor's own subscription is an account without configuration. List it
  only while there is one. A configured account takes precedence.
- Coalesce account requests. Retain stale observations for display and
  reject late updates after disposal. Only a fresh observation can grant
  an allowance.
- Preserve assignment order across the route. A local selector can choose
  only an eligible candidate. Reject stale proposals, pin revisions to their
  original target and recheck the workspace after a wait.
- A confirmed diagnostic stop returns for review even if a late refusal
  arrives. Never silently reselect a platform for a continuation.
- Resolve effort on the chosen platform and logical model. Preserve the policy digest and binding for legacy strings and keep health scoped to the native model.
- Validate ordered effort ranges with the adapter and reapply the category ceiling at admission. Check every fallback and pin native revisions.
- Scope health by platform and native model. Ignore late probes. Only
  explicit inference mode may schedule a model request, with normal
  reservations.
- Commit durable evidence through the daemon store. Never hold a writer
  claim or a transaction while awaiting an external decision.

Run `node --test tests/executor-*.test.ts`. Check disposal, malformed output,
profile changes, restart and the disabled service path.

See the [contract](../../../docs/specs/14-executor-routing.md) and
[repository rules](../../../AGENTS.md).
