# Antigravity CLI architect

Own the ACP session and the independent account usage command.

- Check the selected session, model and thinking level before sending input.
- Match each prompt and steer to its response. Require a visible final answer after the last accepted input.
- Separate ACP delivery from generation success. Close input and let the client exit before settling the final receipt. Read only bounded, session-matched step metadata. Never copy private trajectory payloads or infer session loss or quota exhaustion from a diagnostic.
- Keep personal MCP registrations out of both paths. Preserve writable project sessions and discard quota probe writes.
- Keep the Gemini and Claude/GPT windows separate. Context occupancy cannot establish exhaustion.
- Keep the launch policy in the ACP system instructions on creation and resume. The subagents capability reports events and cannot enforce tool permissions.
- Match native child batches to ACP tool calls. A launch is not a child result. Keep unstructured output and context usage out of subagent rows.
- Register ACP child sessions only on their declared parent's stream. Do not prompt, resume or attach to a child. Discard inter-session messages and private thoughts. Use explicit states, current plans and tool kinds. Preserve unconfirmed states when evidence is missing.
- Review the [trust boundary](../../../../docs/ARCHITECTURE.md#trust-boundary) when changing permissions.

Run `node --test tests/agy.test.ts tests/agy-quota.test.ts`. Follow the
[probe guide](../../../../docs/PROBES.md#antigravity-cli) for installed clients
and the [repository rules](../../../../AGENTS.md) for live work.
