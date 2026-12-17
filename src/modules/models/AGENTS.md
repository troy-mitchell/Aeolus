# Console model service

Own the inference lifecycle. Settings come from core/models.ts.
The mainstage owns history and applies validated proposals.

- Resolve the requested role and provider explicitly. Never fall back to another model, endpoint or account.
- Keep native and endpoint settings separate. Validate returned model identity.
- Apply cancellation and deadlines across provider loading and inference.
- Stop outstanding requests on disposal. Distinguish missing usage from measured zero.
- Keep turns, summaries and titles distinct. Reject invalid outputs before routing.
- Give job inspection its own service and deadline so it cannot delay
  console inference. Only an unpinned inspection may accept the client's
  reported default model.
- Review [native clients](native/AGENTS.md) or [Pi endpoint support](openai-compatible/AGENTS.md) for provider changes.

## Verification

Run `node --test tests/model-service.test.ts tests/models.test.ts tests/native-console.test.ts tests/inspection.test.ts`.
Check a missing provider, incorrect model, timeout, cancellation, shutdown
and usage reporting. Verify that no second provider is contacted.

See the [related guide](../../../docs/specs/10-model-providers.md) and [repository rules](../../../AGENTS.md).
