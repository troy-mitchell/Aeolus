# Configuration and capabilities

The daemon reads configuration at startup. Starting new work requires
`models.fast` as shown in the [configuration guide](../guide/configuration.md).
Existing subjects accept direct replies even when routing is unavailable.

## Files

| Location | Purpose |
| --- | --- |
| `~/.config/aeolus/config.json` | Models, architect, executor aliases, and lifecycle settings |
| `credentials.env` beside the JSON file | Optional local credential values |
| `console/AGENTS.md` and `console/skills/` | Personal console instructions and text skills |
| `work/AGENTS.md`, `work/skills/` and `work/mcp.json` | Shared resources for native project clients |
| `credentials/NAME.token` beside the JSON file | Private token for a built-in [executor account reader](../guide/executor-routing.md#private-credentials) |
| `delegation.yaml` beside the JSON file | Task assignments and optional [executor routing](14-executor-routing.md) |
| `~/.local/state/aeolus/` | Private database, socket, worker files, and generated instructions |

Set `AEOLUS_CONFIG` to the JSON file path and `AEOLUS_HOME` to the state
directory. Keep the configuration in a dedicated directory outside your
projects. Clients and the daemon must agree on the state directory.

## Agent profiles

Profile directories are optional siblings of the configured JSON file.
They have no registration list. An absent directory contributes nothing.
The console reads its profile per routed exchange, project clients per
launch. Changes leave in-flight requests and historical messages intact.

Use regular files and directories for the role folders, instructions and
console skills. A text file read by Aeolus can contain up to 1 MiB.
Console metadata must fit in the first 16 KiB of `skills/<name>/SKILL.md`.
A portable name has up to 64 lower-case letters, digits and separating
hyphens. The YAML header must declare that name and a description of
1 to 1024 characters. Hidden directories and skills with
`disable-model-invocation: true` are absent from the model catalog.
The native clients interpret their own work skills.

The portable work MCP file has one `mcpServers` map. Each key names a
server using letters, digits, underscores and hyphens. Reserve `aeolus`
for the internal per-attempt tool. A stdio entry has a `command`, optional
`type: "stdio"`, string `args` array and string-valued `env` map. A
streamable HTTP entry uses `type: "http"`, an HTTP(S) `url` without
embedded credentials and optional string-valued `headers`. Invalid files
fail the affected operation without including their contents in the error.
Antigravity accepts stdio entries only.

## Top-level JSON fields

| Field | Default | Meaning |
| --- | --- | --- |
| `architect.adapter` | `claude` | Registered adapter for a new subject |
| `architect.enabled` | `claude`, `codex`, plus `agy` when selected as the default | Ordered IDs for usage checks and eligible architects, including the default |
| `architect.idleTimeout` | `10m` | Time without activity during an [architect turn](16-architect-turns.md#a-quiet-step) before a reminder under Running. Accepts `10s` through `7d`. |
| `architect.autoHandoff` | `false` | Allow [quota and priority transfers](06-execution-policy.md#quota-handoff) |
| `architect.priorities` | `medium` | Map enabled IDs to `high`, `medium` or `low` |
| `architect.efforts` | Omitted | Map enabled IDs to [native reasoning levels](../guide/configuration.md#architect-reasoning-effort) for project turns |
| `architect.model` | Omitted | Model for the default architect only |
| `architect.models` | Omitted | Model IDs keyed by enabled architect ID |
| `modules.mainstage.enabled` | `true` | Start the console and model service |
| `modules.quota.enabled` | `true` | Collect architect usage and permit architect quota checks |
| `modules.delegation.enabled` | `true` | Generate assignment rules, run configured executor checks and start delegated work |
| `models` | Omitted | Main console model settings |
| `executors` | `{}` | Map of aliases to [executor settings](../guide/delegation.md) |
| `timeoutMs` | Omitted | Optional hard limit per attempt in milliseconds. Omitted means no elapsed limit; see [execution supervision](15-execution-supervision.md#clocks) |
| `rotateAfterTurns` | Ignored | Legacy positive integer accepted for compatibility |
| `contextWindow` | 64000 | Window for outgoing architect input checks in tokens |
| `archive.afterDays` | 30 | Whole days without activity before a conversation is [archived](12-session-management.md#archive). `0` turns it off. |

Use positive integers for `timeoutMs`, `rotateAfterTurns` and `contextWindow`. Unknown top-level
fields are rejected. The architect context window and the console model
window are independent.

## Model roles

The optional `provider` field defaults to `openai-compatible`. The
[native clients](10-model-providers.md#native-provider-requirements) use
a full model identifier and reject endpoint and API credential fields.

An architect model map cannot enable a disabled adapter. Validate its keys
against the effective adapter list and reject conflicting default pins.
Values start with an ASCII letter or digit and can also contain
`._+:/@[]-` after it. Apply [binding rules](06-execution-policy.md#quota-handoff)
independently of the console model settings.

Each endpoint role takes a `model` identifier and `baseUrl`. The supported
API is `openai-completions`. Use an endpoint compatible with Chat Completions
and the `max_tokens` field. URLs cannot contain credentials, a query, or a
fragment. HTTP is accepted only for loopback hosts.

| Model field | Default | Meaning |
| --- | --- | --- |
| `apiKeyEnv` | Omitted | Name of a variable containing the key |
| `contextWindow` | 16384 | Model context capacity |
| `maxTokens` | 2048 | Maximum generated tokens |
| `compression.headroomTokens` | One eighth of the window, rounded down | Space reserved for framing and growth |
| `compression.thresholdRatio` | 0.8 | Fraction of the window at which to compact history |
| `compression.retainRatio` | 0.16 | Fraction of the input space reserved for recent history |

The compression threshold is the smaller of the configured window fraction
and the space remaining after output and headroom. The retention target uses
the window minus output capacity. Aeolus rounds both down. Ratios must be
greater than zero and at most one. Retention must be positive, and the
threshold must exceed retention by more than 512 tokens.

The console uses `fast` exclusively. Configuring `reasoning` does not enable
fallback. The daemon resolves a named key from its environment first, then
from a private regular file named `credentials.env`. A configured but missing
key causes inference to fail. The dispatcher removes configured model key
variables from the worker environment. Pi executors use their private agent
directories for provider settings and authentication. Other environment
variables and readable files may still be accessible to a worker.

## Capability boundaries

The console receives a fixed set of proposal tools. Project tools come from
the selected architect CLI. The executor registry resolves configured aliases.
Configuration does not install plugins or grant isolation. See the
[adapter contract](04-module-system.md) for how each boundary is enforced.
