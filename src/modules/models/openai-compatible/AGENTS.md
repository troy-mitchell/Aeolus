# Pi endpoint provider

Map console requests to Pi Agent Core and the configured endpoint.
Keep each inference context local to its request.

- Use normalized model, API, context and output settings. Reject a missing configured key.
- Pass history as untrusted content. Keep it separate from system instructions.
- Expose only the supplied tools. Collect a proposal without executing a project action.
- Report the reasoning that Pi parses through `onThinking`. Never ask an
  endpoint for reasoning that its configuration did not request.
- Stop after the proposal. Avoid automatic retries or a second inference to narrate dispatch.
- Propagate aborts and provider failures. Keep Pi Coding Agent profiles out of this path.

## Verification

Run `node --test tests/contracts.test.ts tests/models.test.ts tests/stage-daemon.test.ts`.
Inspect loopback requests for history separation, correct model selection,
one inference per proposal and tool-free summaries.

See the [related guide](../../../../docs/specs/10-model-providers.md) and [repository rules](../../../../AGENTS.md).
