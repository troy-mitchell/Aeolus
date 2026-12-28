# Configuration

The console uses `models.fast` to answer questions and route work.
Install and authenticate each native CLI you enable.
Use [setup](setup.md) to validate and apply a configuration plan.

| Workflow | Required setup |
| --- | --- |
| Start project work from the console or `aeolus ask` | A fast model and the configured architect CLI on `PATH` |
| Create a project explicitly or start another turn in an idle subject | The same console requirements and the selected architect CLI |
| Answer a pending question, cancel or inspect history | A running daemon and the relevant project or question |
| Delegate work to Pi, Codex CLI or a command | An executor alias and [delegation rules](delegation.md) |

The console supports a Chat Completions endpoint or a
[sandboxed local CLI](#use-a-local-cli-for-fast-inference).
Use [agent profiles](profiles.md) beside `config.json` to separate
console preferences from shared project instructions, skills and MCP servers.

## Configure the architect

Aeolus defaults to Claude Code (`claude`). To use Codex CLI instead, set
`"architect": { "adapter": "codex" }` in `~/.config/aeolus/config.json`.
Sign in to the selected CLI and restart the daemon if it is running.
The optional `architect.model` sets the model for the default architect.
Use [per-architect models](#per-architect-models) to pin other clients.

An architect turn with no observed activity for ten minutes raises one
[reminder under Running](terminal.md#diagnose-a-delay). Set `architect.idleTimeout`
in `config.json` to change the interval for new attempts.

```json
{
  "architect": { "adapter": "claude", "idleTimeout": "20m" }
}
```

Use a whole number with one suffix (`s`, `m`, `h` or `d`) from ten seconds
through seven days. This setting leaves the tool running. The separate
`timeoutMs` hard limit applies only when explicitly configured.

> [!WARNING]
> Claude Code uses `bypassPermissions`. Codex CLI uses `danger-full-access`
> with approval policy `never`. Antigravity CLI uses `--dangerously-skip-permissions`.
> All can run commands and change files
> with your account's permissions. Review the
> [trust boundary](../ARCHITECTURE.md#trust-boundary) before starting work.

To use only Claude for new subjects and usage checks, set the following
in the configuration file and restart the daemon.

```json
{
  "architect": { "adapter": "claude", "enabled": ["claude"] }
}
```

The optional `enabled` list accepts registered adapter IDs in display order.
Include the default adapter exactly once. Omitting the list enables `claude` and
`codex`, plus `agy` when it is the selected default. Disabling an adapter keeps its stored sessions but
prevents new launches and quota checks for it.

The console uses the configured default architect for new subjects unless
automatic handoff selects a higher priority architect. Each
subject keeps its architect when you change the default client or rotate
the native session. For each new attempt, Aeolus looks up that architect's
model in the configuration loaded by the daemon.

Codex and Antigravity resume the same native conversation for follow-ups. During an active turn,
additional messages steer that turn. Check the receipt before resending
a message that arrived during startup or completion.

### Home of the architect

Codex CLI keeps its settings, login and conversations in a home directory. The
architect uses `~/.codex`. To keep it elsewhere, name an absolute path or one
that starts with `~/` and restart the daemon.

```json
{
  "architect": {
    "adapter": "codex",
    "homes": { "codex": "~/.codex-architect" }
  }
}
```

This home serves project turns, usage, the search for existing sessions and
job inspections. A `CODEX_HOME` in the environment of the daemon does not
change it. Console inference keeps using `~/.codex`, and each
[Codex executor](delegation.md#use-codex-cli) has a home of its own.

A project conversation belongs to the home it started in. After a change it
stops with "Native profile changed" until you restore the home or rotate the
session. Claude Code and Antigravity CLI have no such setting.

### Per-architect models

Use `architect.models` to select a model for any enabled architect. This
example keeps Claude Code as the entry point and leaves both Claude Code
and Codex on their native defaults. New and resumed Antigravity sessions
use the named model. Replace it with an ID listed by your client.

```json
{
  "architect": {
    "adapter": "claude",
    "enabled": ["claude", "codex", "agy"],
    "models": { "agy": "gemini-4-carbon-high" },
    "efforts": { "agy": "high" }
  }
}
```

A model pin never enables a client or changes [handoff priority](#automatic-quota-handoff).
The top-level `models` section still configures console inference. For the
default adapter, omit `architect.model` or make it agree with the map.
Other adapters without a pin use their native default.

To upgrade an existing conversation, change the model ID and restart
the daemon. You do not need to create a project or rotate the session.
A running client keeps its model, including live follow-ups. The next
launch uses the new setting with the existing session ID, even when
returning to a parked architect. This also applies to adopted sessions
and older conversations that have no stored model.

If you remove the override, Aeolus leaves model selection to the client.
Some clients remember a previous model on resume. Set a full model ID
to request a particular version. The client must support that selection
and your account must have access to it. A model change alone does not
rotate the session or authorize replay of a failed request.
See [downgrade steps](maintenance.md#revert-per-architect-models)
before switching to an older checkout.

### Antigravity CLI

Install [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/)
on the daemon's `PATH` and sign in with `agy` before starting Aeolus.
Use a release with ACP v1, session resume and `agy usage --json`.
Aeolus has been checked with 1.5.25. Review the
[profile requirements](profiles.md#antigravity-cli).

Set the following architect section in `config.json`, keeping your
existing `models.fast`. This example starts new subjects with Antigravity
and shows its two [quota groups](cli.md#inspect-architect-quota) alongside
the separate Claude Code allowance.

```json
{
  "architect": {
    "adapter": "agy",
    "enabled": ["agy", "claude"],
    "model": "gemini-4-hydrogen-low"
  }
}
```

Run `agy models` and choose an ID available to your account. To use
Antigravity's Claude pool, select an advertised Claude ID such as
`claude-opus-5-5-medium` and keep `"adapter": "agy"`. Set `enabled` to
`["agy"]` to omit Claude Code. Restart the daemon after configuration
changes. Existing subjects keep their own model.

Antigravity is a project architect. Console routing still requires a
[supported fast provider](#configure-the-main-console). External history
discovery, native deletion and restricted job inspections are unavailable
for this adapter.

### Architect reasoning effort

Set `architect.agentProgressSummaries` to `true` to request live subagent
summaries from a supporting native client. It defaults to off. Claude Code
can make additional model requests for these summaries. Its
`CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES=1` setting takes precedence.
Restart the daemon after editing the setting. Existing workers keep their
launch options. Title and tool display do not require this feature.
Remove the optional key before starting an older daemon that rejects it.

Set `architect.efforts` in `config.json` to request an effort level per
enabled adapter. Priorities govern which architect takes the next turn.
Effort governs the request to that architect. These settings leave the
console and [executor models](executor-routing.md#executor-reasoning-effort)
independent.

```json
{
  "architect": {
    "adapter": "claude",
    "enabled": ["claude", "codex"],
    "efforts": { "claude": "high", "codex": "xhigh" }
  }
}
```

All three adapters accept `low`, `medium`, `high`, `xhigh` and `max`. Codex also
accepts `minimal`, `ultra` and `persistent`. Antigravity also accepts `none`.
For `agy`, use an advertised base model with `efforts.agy` or a complete
model ID with its effort suffix. A conflicting suffix or rejected setting
stops the launch before the prompt. Choose a level supported by
the selected model and client. Native settings and service limits can
affect what the provider actually runs. Omit an entry to leave the choice
to that client. Aeolus rejects unknown adapters, disabled adapters and
unsupported adapter levels.

Restart the daemon after changing the map. The next launch, including
a resume or handoff, uses the receiving adapter's setting. Changing
effort alone keeps the session. Steering a live turn leaves it unchanged.

## Enable built-in modules

Existing configurations keep their behavior. Merge the following example
into `config.json` to use a single architect and turn off usage checks and
delegation. Keep your existing `models` settings for the console.

```json
{
  "architect": { "adapter": "claude", "enabled": ["claude"] },
  "modules": {
    "mainstage": { "enabled": true },
    "quota": { "enabled": false },
    "delegation": { "enabled": false }
  }
}
```

Each module above defaults to enabled. [Restart the daemon](#apply-and-verify)
after changing the file. The switches have the following effects.

| Disabled module | Behavior |
| --- | --- |
| `mainstage` | New console messages, explicit project creation and new turns in idle subjects are blocked. Restore Fast and enable the console with `aeolus setup console`. |
| `quota` | Architect usage polling and automatic transfers stop. Configured [executor accounts](executor-routing.md) stay available. |
| `delegation` | Executor account checks stop and new attempts omit assignment rules. Running children can finish. Queued children cannot launch and their parents receive a failure for review. |

Keep using `architect.enabled` to select providers. [Automatic handoff](#automatic-quota-handoff)
requires both `architect.autoHandoff` and the quota module. A transfer still
awaiting verification stops if either setting is disabled during a restart.
The underlying CLI retains its native access. These settings control
coordination features and do not sandbox the CLI.

## Configure the main console

Create `~/.config/aeolus/config.json`. To keep settings elsewhere, set
`AEOLUS_CONFIG` to the full path of the JSON file before starting the daemon.
Use a dedicated directory outside your project checkouts.

Existing endpoint configurations need no changes. Choose one of the
following sources for `models.fast`. The architect and executor settings
are independent. Restart the daemon after a change.

### Use a local CLI for fast inference

For a single local user on Linux, install Bubblewrap at `/usr/bin/bwrap`
with user namespaces and temporary overlay support. Install the official
CLI on the daemon's PATH and sign in normally with `codex login` or
`claude auth login`. Use the default per-user profile. Aeolus checks
the native account type and never asks for a token. Use only accounts
and client integrations permitted by your provider and organization.
Console and project work can share the same subscription allowance.

For a Codex-only installation use:

```json
{
  "models": { "fast": { "provider": "codex", "model": "gpt-6-luna" } },
  "architect": { "adapter": "codex", "enabled": ["codex"] }
}
```

For a Claude Code installation use:

```json
{
  "models": { "fast": { "provider": "claude", "model": "claude-haiku-5-5" } },
  "architect": { "adapter": "claude", "enabled": ["claude"] }
}
```

Use a full model ID available to the account. Leave out `baseUrl`, `api`
and `apiKeyEnv` for native providers. No separate role or profile is
needed. Model availability and billing depend on the account. Check the
[provider evaluation](../PROVIDER-EVALUATION.md) for tested versions.

Every native call sees the same private `$AEOLUS_HOME/fast` path with
fresh in-memory scratch space. Only Aeolus keeps the conversation in its
existing database. CLI sessions cannot be resumed from the personal
session picker. Project architects and delegated Pi sessions are separate.
If login expires, sign in again outside the sandbox. If the profile is
nonstandard, Bubblewrap cannot start or the CLI lacks required flags,
the request fails without an unsandboxed retry. An endpoint remains an
explicit configuration choice.

### Use a Chat Completions endpoint

The provider defaults to `openai-compatible`. Omit the field when sharing
configuration with a v0.1.1 installation.

Replace the endpoint, model ID, and token limits with values supported by
your provider. The endpoint must support OpenAI Chat Completions and
`max_tokens`. Use HTTPS for remote endpoints. HTTP is allowed on loopback.

```json
{
  "architect": { "adapter": "claude" },
  "models": {
    "fast": {
      "baseUrl": "https://example.org/v1",
      "model": "fast-model-id",
      "apiKeyEnv": "AEOLUS_MODEL_KEY",
      "contextWindow": 131072,
      "maxTokens": 8192,
      "compression": {
        "headroomTokens": 16384,
        "thresholdRatio": 0.8,
        "retainRatio": 0.16
      }
    }
  }
}
```

The console uses `fast` exclusively. The `reasoning` role is reserved for
future modules. [Pi](delegation.md#use-pi-coding-agent) and
[Codex executors](delegation.md#use-codex-cli) have independent model settings
and credentials in their own directories.

The nested `contextWindow` controls the console model. The top-level
`contextWindow` limits outgoing architect input. Native clients manage their
own conversation length. You can remove the legacy `rotateAfterTurns` setting. See the [field reference](../specs/02-capability-hub.md)
for defaults and [session rotation](../specs/06-execution-policy.md#session-rotation)
for the handoff rules.

## Supply a credential

The value of `apiKeyEnv` names an environment variable. Provide its value
in the environment that starts the daemon, or create `credentials.env`
beside `config.json` with a line like the following.

```dotenv
AEOLUS_MODEL_KEY=replace-with-your-key
```

Use a regular file owned by your account with mode `0600`. Keep credentials
out of version control. A nonempty environment value takes precedence over
the file. Omit `apiKeyEnv` for endpoints that require no credential.

## Apply and verify

Let pending console replies finish. [Restart the daemon](cli.md#restart-the-daemon)
from the environment that contains your settings, then submit a small question.

```sh
./bin/aeolus daemon restart
./bin/aeolus ask "What is a Git worktree?"
./bin/aeolus status
```

The first response to `ask` is a receipt. Match its `exchangeId` against
the entries in `exchanges` and check again until the reply arrives.
This step sends a request to the configured model service. To check daemon
availability without invoking a model, run `./bin/aeolus daemon status`.

If startup fails, run `./bin/aeolus daemon` in the foreground to see the
error. If the console reports a missing credential, check the variable
name, file ownership, and permissions.

## Storage and privacy

The daemon stores prompts, history, progress, and results in plaintext in
`~/.local/state/aeolus`. Override this location with `AEOLUS_HOME` and use
the same value for the clients and daemon. Keep this directory private to
your account with mode `0700`.

Configured model services, the architect CLI, and delegated commands can
receive task content. Review the [trust boundary](../ARCHITECTURE.md#trust-boundary)
before working with sensitive projects.

### Local subject retrieval

Topic search runs on the CPU using a table installed with the daemon
dependencies (about 87 MiB on disk). It needs no API key or additional
model configuration. The first lookup after a restart can take longer
while the daemon rebuilds its index from the local subject transcripts.

With each message to the console, the configured fast provider may receive
facts about the conversations that match it or that you used recently: the
title, the project name, whether work is running, when you last wrote, a few
relevant terms and the first line of the last result, at most 160 characters.
It also gets the names of up to twelve projects. This includes direct project
conversations and the visible excerpts of conversations you explicitly
adopted. Credentials, paths and links are removed first. Treat the rest as
potentially sensitive. Retrieval does not send full transcripts or inspect
other client sessions. Only the title, the project label and the date of the last
activity of an [archived conversation](terminal.md#archive-and-restore) can
reach the provider.
To [name a conversation](terminal.md#name-a-conversation), the provider gets
short excerpts of a few of its messages, once at the start and again after
every ten answered messages. A name that you gave yourself ends this for that
conversation.
Clearing or compacting the console history does not remove subject data.
See [subject retrieval](../specs/13-subject-retrieval.md)
and [deletion scope](terminal.md#delete-a-conversation).

## Automatic quota handoff

Automatic transfer is off by default. Enable it only for providers that
may access your projects and task history. Sign in to the selected CLIs,
merge these settings into `~/.config/aeolus/config.json` and restart the
daemon.

```json
{
  "architect": {
    "adapter": "claude",
    "enabled": ["claude", "codex"],
    "autoHandoff": true,
    "priorities": { "claude": "high", "codex": "medium" }
  }
}
```

Use `high`, `medium` or `low`. Omitted priorities are `medium`. Equal
priorities favor the current architect, then the order in `enabled`.
Only enabled architects qualify. With the example above, confirmed Claude
exhaustion can move active work to Codex. When Claude has quota again,
Aeolus waits for the next request, answer or executor review. It resumes
Claude with the changes since its own last confirmed input. Recovery
does not interrupt an active worker, repeat an executor job or start
inference on an idle subject.

A receiver gets task context and the [same account permissions](../ARCHITECTURE.md#trust-boundary).
Every transfer can incur input and inference costs. Turning the option off
prevents new transfers. Stored bindings survive configuration changes.

Check [quota availability](cli.md#inspect-architect-quota) with `Space u`.
Aeolus uses fresh evidence from active clients and checks idle candidates
as needed. Unknown availability does not authorize a switch. A reset time
schedules a check. Only a newer positive observation clears exhaustion,
including after daemon restart.

If a transfer needs confirmation before the first attempt or after a
confirmed quota interruption, the same run can wait for availability
without holding the workspace. Window updates
alone cannot confirm permission. Even a busy candidate can be checked
through a separate read-only channel. Aeolus retries after one minute,
doubling the interval up to 15 minutes. Check installation, login and
configuration if prompted after a setup error or three inconclusive reads.
No resubmission is needed.

### Claude background tasks

For Claude Code project turns, Aeolus defaults
`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` to `0`. This disables the client's
[ten-minute background wait limit after input closes](https://code.claude.com/docs/en/headless#background-tasks-at-exit).
The client can finish its remaining tasks and review their results before
exiting. Set the variable in the daemon environment to override the default.
Cancellation and explicit project timeouts still apply. The setting is
independent of quota retries and does not change your client profile.

### When all architects are exhausted

With Claude Code as the sole enabled architect, automatic handoff and
the quota module enable its [unattended retry mode](https://code.claude.com/docs/en/errors#retry-limits)
for project turns. Aeolus supplies `CLAUDE_CODE_RETRY_WATCHDOG=1` only
when the daemon environment leaves it unset. Set it to `0` before
starting the daemon to opt out. Native retry limits and explicit
project timeouts still apply. No setting is written to a client profile.
With multiple architects Aeolus leaves the client's retry policy alone
so an available replacement can take over after a confirmed refusal.

When the client reports a scheduled usage retry, the process can keep
its native subagents, tools and session alive. This run stays `running`
and retains its workspace and worker slot. Cancelling it stops the
worker. A daemon restart reconnects to the same worker. A client may
end a request instead, for example when a spending limit blocks retries.
Then the usual handoff and quota checks apply.

With automatic handoff enabled, a run waits for quota even if there is only
one enabled architect. Aeolus checks again at a reported reset or after a
minute when none was reported. An inconclusive check backs off to at most
15 minutes. Waiting survives daemon restarts. No model turn starts just to
check quota. Disabling automatic handoff or the quota module leaves existing
waits paused until you enable them again or cancel the run.

The status is `waiting_quota`. You can use `./bin/aeolus quota` to refresh
eligible clients, including busy clients with independent queries, or `./bin/aeolus cancel "$RUN_ID"` to stop waiting. If the
[workspace check](../specs/09-workspaces.md#resuming-after-a-quota-wait)
fails, review the project and answer the new question before work continues.

## Archive old conversations

Aeolus archives a conversation after 30 days without a message or a run. It
leaves the conversation list and keeps its history, drafts and native
session. Nothing is deleted. Change the number of days or turn it off with
`0`:

```json
{
  "archive": { "afterDays": 90 }
}
```

Use a whole number. Restart the daemon to apply it. The browser and the app
show the current number under **Settings → General**. Opening or renaming a
conversation does not count as activity, restoring it does. A conversation
with work, an open question or a worktree with unmerged or uncommitted
changes stays in the list, however old it is.

Nothing is archived in the first seven days after an update to this version,
after you turn it on again, or after the daemon was off for more than seven
days. The console then writes one line, such as "3 conversations archived
after 30 days without activity".

Versions without the archive reject the `archive` setting. Remove it before
a [downgrade](maintenance.md#archived-conversations).

## Conversations without a project

General holds conversations that belong to no project, such as a question
about a printer or a trip. The [console](terminal.md#start-and-follow-work) starts
them for you when a request needs no project's files. Aeolus creates a private
folder for each one in `~/.local/share/aeolus/general` when it starts. To keep them elsewhere,
set an absolute path:

```json
{
  "general": { "directory": "/srv/example/general" }
}
```

Restart the daemon to apply it. Conversations that exist keep their folders,
so do not move those. The path cannot be your home directory, a directory
that contains it, or part of the state or configuration directory. Without
the setting, a daemon with its own `AEOLUS_HOME` uses that path with
`-general` at the end.

All conversations in General share the file `NOTES.md` in that directory. An
architect reads it before work and adds facts that you state, such as the
names of your machines or a preference. You can edit or delete it at any
time. Do not write passwords into it.

Versions without General reject the `general` setting. Remove it before a
[downgrade](maintenance.md#conversations-in-general).

## Interface language

Set `"ui": {"language": "zh-CN"}` in config.json for Simplified Chinese or
use `"en"` (the default). Restart the daemon to publish the new default.
Interface labels use English when a translation is missing. Message text,
commands and model output retain their source language. Remove the optional
`ui` section before starting an older daemon that rejects unknown keys.

## Message marker

The terminal marks the current message with a green bar (`#9ECE6A`) in
the console, previews and pinned tabs. To change just this bar, set
`ui.messageMarkerColor` in config.json to a six-digit RGB color and restart
the daemon. Keep any existing language setting in the same object.

```json
{ "ui": { "language": "en", "messageMarkerColor": "#FFC857" } }
```

Remove the color setting to restore green or before using an older daemon.
Remove `ui` as well if it would be empty.

## Browser preferences

Browsers start with the daemon language and system appearance. Language
and appearance overrides in Settings are per browser origin. Choosing
Daemon default restores the language from the next snapshot. Signing out
clears the access token, drafts, reading places and pending command
identities, in a [remembered browser](web.md#remember-a-browser) for every tab.
The language, theme, [single-key shortcuts](web.md#keyboard-shortcuts) and
desktop panel visibility preferences survive sign-out. The views of a phone and
the drawers of a narrow window do not change them.

The [layout of the usage](web.md#see-what-is-left) is not among them. The daemon
keeps it in its database, not in `config.json`, for every browser and app.
