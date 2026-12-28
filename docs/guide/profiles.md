# Agent profiles

Keep the optional profiles beside [config.json](configuration.md). The
directory follows `AEOLUS_CONFIG` when set. Keep these files private. Their
contents can reach the model configured for that role.

| Where to put a preference | Who uses it | When it takes effect |
| --- | --- | --- |
| `console/AGENTS.md` and `console/skills/` | Main console | Next routed message |
| `work/AGENTS.md`, `work/skills/` and `work/mcp.json` | Claude Code, Codex CLI, Antigravity CLI and all Pi and Codex executor aliases | Next launch or resume |
| Repository instructions, skills and hooks | Project clients that support them | According to the client's project rules and trust settings |

Create only the files you need. Personal client tools stay excluded even
when both directories are absent. Native logins and session history stay
in their original locations. External command executors manage their own
configuration.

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

The name must match the directory. Remove the directory to stop
offering the skill. No manual registration or daemon restart is required.
If you edit a skill while the model is selecting it, send the request
again to use the new version.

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

For example, put a reusable review checklist in
`work/skills/review/SKILL.md` using the same header format as the
console example. Each client advertises the skill using its own
discovery mechanism. Keep client-specific behavior out of shared skills.

An architect of a conversation
[without a project](configuration.md#conversations-without-a-project) also gets
the path of the notes that these conversations share.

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
Only the architect receives this server. Keep project MCP registrations
separate from the portable list. Support for project servers depends on
the client. Claude Code uses strict MCP loading.

To migrate an existing installation, copy the desired personal preferences,
skills and server definitions into the work profile. Leave the native login
and sessions in place. Aeolus reads the profile at each launch, including
a resume or a new delegation. An active process keeps its current settings.
Earlier messages can remain in native history.

### Claude Code

Aeolus disables automatic memory for project launches and excludes personal
instruction files and rules, including a custom `CLAUDE_CONFIG_DIR`.
When your home directory is the project, its top-level `AGENTS.md` and
`CLAUDE.md` still apply. Personal settings, agents, commands and skills
under `~/.claude` stay private. Masking those entries for a home project
requires `/usr/bin/bwrap` and Linux user namespaces. A failure to isolate
them stops the launch. Other projects and standalone Claude Code keep
their settings. Previous messages in a resumed session remain visible.

Claude reads repository and project-local settings, including skills and
hooks. The work directory is a local Claude plugin root when it contains
a skills directory. Use the skill names Claude advertises, which may
include a plugin prefix. The adapter uses both `CLAUDE.md` and `AGENTS.md`.
A native read normally picks up instructions below the working directory.
When a task starts in one subdirectory and edits a sibling subtree, the
architect must explicitly read the sibling's applicable rules before a
native edit or write. This check cannot determine the files modified by
arbitrary shell commands.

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
message. Removing the file withdraws the personal preferences. Past
instructions can remain in the history. Changes to delegation policy
still follow the separate
[rotation rules](../specs/06-execution-policy.md#session-rotation).

### Antigravity CLI

Install Bubblewrap at `/usr/bin/bwrap` with Linux user namespaces and
`--tmp-overlay` support. Use the default native data directory
`~/.gemini/antigravity-cli`. Aeolus hides personal `~/.agents` and
`~/.gemini` customizations from the client and exposes its native data
directory for login and session continuity. Use ordinary directories
for these paths. Quota checks use a temporary overlay so their writes
disappear on exit. Project turns keep native sessions writable.

The adapter appends the work instructions at session creation and
resume, points the architect to the work skills directory and registers
stdio servers over the ACP stream. HTTP entries in `work/mcp.json`
stop the launch. Start with a trusted project and review its hooks.
This profile view leaves the architect's normal filesystem access in place.

### Pi Coding Agent

All Pi executors share the work profile. Each executor still uses its
[private model, login and session directory](delegation.md#use-pi-coding-agent).
Project instructions load from the repository root through the working
directory. Within one directory, `AGENTS.override.md` takes precedence
over `AGENTS.md`. Pi also loads `CLAUDE.md`. Before a native write or
edit in a deeper directory, Pi may ask the model to read additional
rules. Shell commands still require the model to check the rules itself.

Pi loads project skills from `.pi/skills` and `.agents/skills`, starting
with the nearest directory, then the work skills. Project extensions in
`.pi/extensions` can run code on startup. Always review them first.

For shared MCP, install Bubblewrap at `/usr/bin/bwrap` with Linux user
namespaces and `--tmp-overlay` support. Pi sees the shared file in a
temporary view. The alias's own MCP file remains unchanged. Without
`work/mcp.json`, the adapter disables Pi MCP and needs no overlay.

### Codex CLI as an executor

A [Codex executor](delegation.md#use-codex-cli) receives the work instructions
together with the rules for assignments, the work skills and the servers of
`work/mcp.json`. Codex adds the project's instructions and skills through the
working directory. Personal skills, including those in `~/.agents/skills`, are
switched off for the assignment. Bubblewrap is not needed.

A revision continues the native conversation. If the work instructions have
changed since, Aeolus adds the new ones before the task. Codex is told to check
the instructions of deeper directories itself.
