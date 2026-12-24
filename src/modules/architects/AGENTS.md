# Project architects

Own adapter registration and the common project protocol. Keep native
behavior in [Claude](claude/AGENTS.md), [Codex](codex/AGENTS.md) and
[Antigravity](agy/AGENTS.md).

- Register adapters through the catalog. Keep dispatcher and worker independent of client names.
- Apply the shared workspace advisory to the current turn on launch and
  resume. Keep changing peer counts out of native compatibility keys.
- Select from enabled adapters. Preserve a subject's binding across default changes.
- Check model pins against the effective enabled list. A pin cannot authorize a client.
- Declare supported reasoning levels in the adapter. Apply only the receiving architect's effort on launch and resume. Keep effort independent of priority, console settings and session fingerprints.
- Use the shared work profile on creation and resume. Exclude personal customization without replacing the native login or project rules.
- Scope instructions and MCP registration to the current attempt. Leave user instruction files intact.
- Use native live input when supported. Distinguish a written frame from accepted input.
- Advertise interrupt only with native evidence. Check the control response, retained additions and exact correction count with `node probes/interrupt.ts` in loopback isolation.
- Keep history discovery on demand and scoped to one project. Report observed activity during discovery. Recheck the selected native identity and activity before applying a user decision.
- Offer `sessions.removal` only for the deletion of one exact ID. `exists` must also find a record that a lookup leaves out.
- Pair native tool events by ID on the current session or turn. Send validated tool names and [command summaries](../../../docs/specs/16-architect-turns.md#activity-and-time) to the activity writer. Use the display filter for explicitly public commentary, plans and client-provided summaries. It masks known credentials and shows everything else, so the choice of the source is what keeps private text out. Never forward private reasoning, prompts, output or any argument other than a shell command. Keep display summaries out of work records.
- Apply the launch-only native subagent choice on creation and resume. Respect client permissions. Keep observation of earlier work separate from permission to start or revive it. Check the [profile probes](../../../docs/PROBES.md#project-profiles) when changing tool availability.
- Correlate native subagents inside the adapter. Publish only bounded roles, steps, states, observed counts and verified display labels through the common tracker. Child text and usage cannot become the parent reply or a second charge.
- Normalize usage, failures and terminal evidence. Never execute arbitrary JSON in a reply.
- Review README permissions when launch flags change.

## Verification

Run `node --test tests/subagents.test.ts tests/native.test.ts tests/modules.test.ts tests/daemon.test.ts tests/architect-activity.test.ts`.
Verify replacement registration, session continuity, malformed frames,
rejected follow-ups and cancellation during streaming.

See the [related guide](../../../docs/specs/04-module-system.md) and [repository rules](../../../AGENTS.md).
