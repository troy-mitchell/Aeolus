# Console model providers

**Development status.** The endpoint and sandboxed local clients are
available in the development tree. See [configuration](../guide/configuration.md#configure-the-main-console)
and [evaluation results](../PROVIDER-EVALUATION.md). The v0.1.1 release
predates the native providers.

## User goal

A user with one supported subscription should be able to sign in through
the vendor's CLI, choose a fast model and route work without configuring
an API endpoint, API key, reasoning model or executor. The same CLI may
handle project work with a different model. A shared login can draw on
the same allowance for both jobs.

## Configuration contract

A role names the purpose of a call. Its provider selects the transport
and its model identifies the exact requested model. The console uses
`fast` for direct answers, routing and compaction. `reasoning` remains
optional and unused. Omitting it must never trigger a lookup or login.

### Codex

```json
{
  "models": {
    "fast": { "provider": "codex", "model": "gpt-6-luna" }
  },
  "architect": { "adapter": "codex", "enabled": ["codex"] }
}
```

### Claude Code

```json
{
  "models": {
    "fast": { "provider": "claude", "model": "claude-haiku-5-5" }
  },
  "architect": { "adapter": "claude", "enabled": ["claude"] }
}
```

These examples use the full IDs from the [Codex model catalog](https://developers.openai.com/codex/models/)
and [Claude Code model reference](https://code.claude.com/docs/en/model-config).
Availability depends on account, workspace and CLI version. The matching
architect in each example is a user choice. Changing the architect or
handing off a subject must leave the console provider unchanged.

### Validation and compatibility

| Input | Required behavior |
| --- | --- |
| Existing endpoint with no `provider` | Keep the v0.1.1 Pi path and existing model ID, credential lookup and compression settings. |
| `provider: openai-compatible` | Apply the [existing endpoint rules](02-capability-hub.md#model-roles). The endpoint owns its model namespace. |
| Native provider | Require an explicit full model ID. Reject shorthand such as `haiku`, `luna`, `default` and rolling selectors. Reject `baseUrl`, `api` and `apiKeyEnv`. |
| Unknown provider or unsupported model | Identify the field and suggest checking the native model list. Never silently change provider, model or billing method. |
| No fast role | Keep direct replies to existing subjects available. Explain the missing configuration when new work needs routing. |

Use provider-specific ID validation and the account's model list where
available. Do not hard-code the two examples as an allowlist. Pass the
requested ID unchanged and reject a conflicting resolved ID. A missing
local CLI or expired login is a runtime availability error. A disabled
console starts no model processes.

Keep the existing local context and output limits as conservative defaults.
Include provider framing and response schemas in input estimates. A provider
with a smaller verified window must use the smaller limit. Keep the
architect's context window and the Pi executor's private settings independent.

## Request and ownership boundaries

```text
Console exchange or history compaction
  -> mainstage builds a bounded snapshot and an output contract
  -> model service resolves the fast role
      -> Pi Agent Core / Chat Completions
      -> native Codex inference
      -> native Claude Code inference
  -> mainstage validates the answer, proposal or summary
  -> daemon commits the exchange or advances the summary cursor
```

| Owner | Responsibilities |
| --- | --- |
| Bootstrap | Register the model service through Cordis before the console and dispose it after the console stops. |
| Model service | Resolve a role, load a registered provider on demand, enforce deadlines and deliver cancellation. |
| Provider | Translate one request into a native call and return its result, resolved model and usage when available. |
| Mainstage | Own prompts, action schemas, history filtering, concurrent exchanges, compaction and validation. |
| Dispatcher | Start project work only after the daemon commits a validated action. |

The native providers also answer [job inspections](15-execution-supervision.md#read-only-inspection)
through a separate service with a 120-second deadline. An inspection uses
the subject's own architect client and current model configuration.
The response must identify the requested model. Without an override,
the client can select its default and must report a model. Console roles always require a
full model ID.

Keep the provider interface in `src/contracts/` and built-ins under
`src/modules/models/`. Only bootstrap imports Cordis. Providers receive
their own settings and a request, with no database, project directory,
architect session ID, executor configuration or dispatch capability.

A request carries a unique ID, system instructions, bounded input, output
contract, limits, deadline and cancellation signal. Each call yields one
result or one error. The output contract depends on the request.

- **Console turn.** Return a nonempty direct answer or exactly one proposal
  from the [routing rules](03-mainstage.md#routing-rules). Pi may encode
  proposals as tool calls. Native providers use structured output. Both
  must pass the same schema and exchange checks before any action.
- **Compaction.** Return only summary text for the settled prefix. Reject
  proposals, empty results and truncated output. Keep the previous summary
  and cursor on failure.
- **Title.** Return a short single line without proposals or markup.
  Use a separate tool-free request with the first visible goal and latest
  visible report, each clipped to 480 characters plus an excerpt marker.
  Cap endpoint output at 128 tokens or the configured maximum, whichever
  is smaller. Validate the 80-character title locally for every provider.

A console turn can carry an optional `onThinking` callback. A provider
reports a piece of thinking text, which continues where the last one ended,
or an estimated number of thinking tokens, which replaces the last number.
A provider without such data never calls it. The callback only informs the
[user who waits](07-event-delivery.md#running-console-turns). It never
changes the result, the usage, the deadline or cancellation. The model
service drops a report after the request ended and catches a failing
reader. Summaries, titles and inspections have no callback.

| Provider | Source of the thinking |
| --- | --- |
| `openai-compatible` | Reasoning text that the endpoint streams and Pi parses. The request does not ask for it. |
| `codex` | Reasoning summaries. The client asks for none on its own, so a console turn sets `summary: "auto"` on `turn/start`. A server that sends the reasoning itself is accepted too. The first kind that arrives counts. |
| `claude` | An estimated token count, which the client writes while the model thinks. The text of a thinking block is used when a block has one. Current models usually leave it empty. |

Only the mainstage can resolve a [console skill request](03-mainstage.md#console-instructions-and-skills).
This can add one fast call per exchange. Each provider invocation still
returns a single result and has no access to the skill directory.

Retain the 60-second inference deadline including cold startup. Never
retry an ambiguous call automatically. A timeout, cancellation, process
exit or invalid response has no dispatch effect. Discard late responses.
On shutdown cancel active calls and reap owned children. A process failure
must settle every affected request exactly once.

## Native provider requirements

The host stores exchanges and summaries in the existing
`$AEOLUS_HOME/state.sqlite` transaction alongside dispatch receipts.
Pi Agent Core runs in memory without a personal Pi session. Every native
turn, summary and title starts in `$AEOLUS_HOME/fast`. The path is shared, while
its tmpfs mount is unique to each invocation. The daemon never changes
its own working directory. No project is selected by this path.

### Local sandbox

Bubblewrap starts a private process and mount namespace. The CLI sees
its usual profile at the original path using a temporary overlay.
The runtime masks user instruction files, local tool registrations,
plugins and session directories. It exposes required system files and
the client executable. It keeps system-level policy visible. The host
checkout, agent database and personal project tree are outside this view.
Environment variables are allowlisted. No API key or private session
material is transferred to the model service. The official CLI handles
its login. Overlay updates disappear on exit, including token refreshes.
No secondary client configuration or credential store is provisioned.

The client needs network access for its provider. The outer sandbox
shares the host network namespace and does not enforce an egress
allowlist. Trust the installed clients and system policy. The console
uses native controls to disable model access to execution tools. A
failure to start the sandbox never triggers a direct CLI invocation.
The deadline covers login checks and generation. Cancellation kills
the owned process group, including startup helpers.

### Client controls

- Codex starts an [App Server](https://developers.openai.com/codex/app-server/)
  per call. Require ChatGPT login, a matching catalog entry, an
  ephemeral read-only thread and no inherited instruction sources.
  Request a reasoning summary for a console turn only.
  Disable environment access, shell, code execution host, agents,
  hooks, search and plugins. Reject action events, model changes and
  mismatched turns. Use a structured final answer.
- Claude Code uses its [safe and restricted modes](https://code.claude.com/docs/en/cli-reference)
  with an empty tool set, strict MCP settings, no slash commands and
  no persisted session. A first-party subscription check precedes a
  single print turn. The console sends the system prompt through a
  [private descriptor](04-module-system.md#claude-code). Reserve this
  descriptor before numbering sandbox masks. Read the output as a stream of
  JSON lines and ignore lines of an unknown type. Take the answer, the model
  and the usage only from the last `result` line of a client that exits
  successfully. Verify the returned model and parse a strict JSON envelope.
  Review [vendor restrictions](https://code.claude.com/docs/en/legal-and-compliance)
  before using a subscription in an integration.

A response of a native client can hold 4 MiB. Lines that only report
progress, such as a piece of a summary or a token estimate, do not count
there. All output together can hold 32 MiB.

The native envelope contains a name and string value. A direct result
carries text. A proposed action carries a JSON argument object encoded
as a string. Validate it against the same proposal shapes as the endpoint
provider. Summary and title calls permit direct text only. Reject invalid output
without replaying the request. Native context estimates reserve extra
framing space. Output checks use reported usage, so they cannot guarantee
a pre-generation token ceiling.

## Release decision

Repeat the [isolation checks](../PROBES.md#console-provider-evaluation)
on CLI upgrades. Verify that ambient instructions, project access,
tool execution and durable sessions remain excluded. This design is for
an individual invoking their installed client. It does not authorize a
hosted login service or guarantee provider billing terms. Model failover,
reasoning-based routing and TUI model selectors remain out of scope.
