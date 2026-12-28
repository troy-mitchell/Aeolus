# Codex CLI architect

Own the App Server protocol for project work. Keep danger-full-access
and approval policy never visible in the public trust documentation.

- Take the home from the configuration through `codexHome`, for launches,
  lookups, quota and inspections alike. Never follow a `CODEX_HOME` of the daemon.
- Scope events to the active thread and turn. Match replies to request IDs.
- Require a matching completed user item for initial input and every accepted steer before confirming delivery.
- Use native steering for live follow-ups. Preserve uncertainty when the response is lost.
- Hold unsent additions while tools are open. Require both the native interrupt response and the matching interrupted turn before issuing one correction. Never replay an unconfirmed steer.
- Set requested effort on each new turn, including a resumed thread. Never change it on a steer or import personal reasoning defaults through the isolated profile.
- Invalidate obsolete delegation evidence when a later input is consumed.
- Bind final text, failure and token observations to the correct turn.
- Display only explicit commentary, the public summary array and current plan steps. Never use raw reasoning, unphased answers, agent paths or collaboration messages as captions. Correlate each child item across overlapping tools and retire superseded turns.
- Keep native subagent thread events out of the parent stream. Bind child counters to an observed thread and turn. Verify both collaboration calls and subAgentActivity in tests/subagents.test.ts.
- Filter indexed thread queries by exact directory. Limit local writer checks to verified rollout paths. List active threads with their status. Hydrate only a selected thread after checking for activity.
- Delete only one recorded thread using its native ID after a fresh revision check. Never retry a lost response.
- Set work skill roots before opening a thread. Check native acknowledgement of changed work instructions before sending any project input. Keep the original provider and project trust in the process-local configuration view.
- Check instruction fingerprints on resume when delegation settings change. Test both directions with the installed client. Clearing a feature flag may leave collaboration tools on a resumed thread.

## Verification

Run `node --test tests/native.test.ts tests/daemon.test.ts tests/modules.test.ts tests/session-clients.test.ts`.
Cover interleaved events, startup errors, late steering replies and daemon
restart with an active turn. Verify only one writer starts.

See the [related guide](../../../../docs/specs/08-orchestration.md) and [repository rules](../../../../AGENTS.md).
