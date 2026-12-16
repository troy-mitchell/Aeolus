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

## Project work

Use `work/AGENTS.md` for personal development preferences. Put portable
skills in `work/skills/<name>/SKILL.md`. Keep repository instructions
in the repository. Review the project and its hooks before starting work.
Hooks and extensions can run with your account's permissions.

```text
~/.config/aeolus/
  config.json
  delegation.yaml
  console/
    AGENTS.md
    skills/brief/SKILL.md
  work/
    AGENTS.md
    skills/review/SKILL.md
    mcp.json
```

An optional `work/mcp.json` registers shared tools. For example, replace
the example executable with a trusted local MCP server.

```json
{
  "mcpServers": {
    "manuals": {
      "command": "/opt/example/bin/manuals-server",
      "args": ["--stdio"]
    }
  }
}
```

Keep credentials out of prompts, skills and arguments. Protect the file
and see the [supported server fields](../specs/02-capability-hub.md#agent-profiles).
The internal `aeolus` server belongs to the architect's current attempt.

### Claude Code

Claude reads repository and project-local settings, including skills and
hooks. The work directory is a local Claude plugin root when it contains
a skills directory. Use the skill names Claude advertises, which may
include a plugin prefix. The adapter uses both `CLAUDE.md` and `AGENTS.md`.
A native read normally picks up nested instructions. A write into a new
subtree may first require the architect to read its rules. This check
cannot determine the files modified by arbitrary shell commands.

Existing installations should move the desired personal instructions,
skills and server definitions into the work profile. Personal client
files stay untouched. New launches and resumes rebuild current guidance.
Earlier messages remain in native session history.
