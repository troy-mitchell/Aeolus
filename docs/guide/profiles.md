# Agent profiles

Keep the optional profiles beside [config.json](configuration.md). The
directory follows `AEOLUS_CONFIG` when set. Keep these files private. Their
contents can reach the model configured for that role.

## Console

Put personal routing and response preferences in `console/AGENTS.md`.
For example, ask for concise answers and preservation of ticket numbers.
The console has no project directory. Its skills supply text instructions
and cannot run scripts, open files, or start MCP servers.

Add one directory per skill. For example, save this file as
`console/skills/brief/SKILL.md`.

```markdown
---
name: brief
description: Summarize meeting notes and identify pending decisions.
---

List agreed decisions first. End with one open question for each owner.
```

The name must match the directory. The next routed message sees the
catalog. Remove the directory to stop offering the skill. No manual
registration or daemon restart is required.

Ordinary routing uses one fast request. When the model selects a skill,
Aeolus loads its body and makes one additional fast request for the same
message. Both calls are subject to the provider's normal usage terms.
The selected skill stays local to that exchange. Summaries and titles
use separate prompts. See the [format limits](../specs/02-capability-hub.md#agent-profiles).
