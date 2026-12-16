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

### Codex CLI

Install Bubblewrap at `/usr/bin/bwrap` and enable Linux user namespaces.
Codex runs with a mount view specific to its process. Personal skills,
hooks, plugins, rules and instruction files stay outside this view. The
adapter retains the native account, provider connection, model, project
trust decisions and writable session storage. A failure to establish the
view fails the launch. The mount view does not limit project commands.

Codex discovers the work skills alongside repository skills. Review new
or changed project hooks with `/hooks` in the native client. Codex loads
its [project instructions](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
through the working directory. For deeper directories, Aeolus instructs
the architect to check applicable files before editing. Codex controls
[hook approval](https://learn.chatgpt.com/docs/hooks) and Aeolus cannot
guarantee a read before every edit.

On adoption, first resume after upgrade or a change to `work/AGENTS.md`,
the adapter updates the existing thread before sending the next user
message. Removing the file withdraws the personal preferences.
Past instructions can remain
in the history. Changes to delegation policy still follow the separate
[rotation rules](../specs/06-execution-policy.md#session-rotation).
