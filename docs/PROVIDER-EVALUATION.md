# Native console provider evaluation

The development build supports opt-in [local client routing](guide/configuration.md#use-a-local-cli-for-fast-inference)
on Linux. Both clients use the user's existing sign-in inside a temporary
Bubblewrap mount namespace. No second profile is required. The default
endpoint transport remains unchanged.

## What changed

The initial Codex read-only experiment inherited global instructions and
started a test MCP process. Read-only access alone did not isolate a turn.
Claude Code's bare mode excluded user customizations but disabled OAuth.
Both approaches failed the original admission check.

The current [sandbox design](specs/10-model-providers.md#local-sandbox)
excludes the host checkout, masks ambient tool registrations and makes
profile writes temporary. Claude Code uses safe and restricted modes with
an empty tool list. Codex disables execution environments, the code mode
host, shell, agents and plugins. It still advertises internal functions.
The adapter rejects action events and only accepts a final structured
message. Tool declarations are visible to the model even when the
execution backend is disabled. The OS sandbox preserves network access
for the official clients. This is not an offline sandbox.

## Reproduce the isolation checks

Run `node probes/console-providers.ts` with both CLIs and Bubblewrap installed.
The probe uses disposable home directories, instruction markers, a synthetic
MCP registration and loopback endpoints. It inspects outbound model
requests and reports unexpected tool declarations or leaked markers.
The probe answers both clients itself. It sends some thinking first and
keeps the answer back until the client has passed that thinking on. Claude
Code runs with the arguments of the console and its output goes through the
console's own reader. The probe has no live mode.

Run `node --test tests/native-console.test.ts` to check login rejection,
model mismatch, process group cancellation, concurrent scratch isolation
and unchanged host profiles using fixture commands. Sandbox execution
tests require Linux user namespaces, Bubblewrap and Node at `/usr/bin/node`.

| Observation | Codex CLI 0.179.0 | Claude Code 2.1.354 |
| --- | --- | --- |
| Requested model ID | `gpt-6-luna` | `claude-haiku-5-5` |
| Model-visible functions in loopback | `exec`, `wait`, `request_user_input_async` | None observed |
| Global instruction marker | Absent | Absent |
| Test MCP callback | Absent | Absent |
| Persistent client session in fixture home | Absent | Absent |
| Passed on before the answer | Each piece of a reasoning summary | Each new estimate of thinking tokens |

Codex passes summaries on but requests none from its server unless
`turn/start` sets `summary`. With streamed output Claude Code asks the
service for progress notes instead of no thinking text at all. A console
turn calls no tools, so it gets no such notes. These are observations of a
loopback server. They do not show what a live service sends.

## Limited live check

One complete console routing request per model asked for a review of
`~/example`. Both returned a new subject proposal and preserved the exact
path. The check ended before dispatch. A separate minimal Haiku test
without the console instructions expanded the home prefix. Keep the
literal-path instruction and daemon evidence checks.

| Single console turn | Elapsed time | Reported input tokens | Reported output tokens |
| --- | ---: | ---: | ---: |
| Codex | 7.37 s | 6,695 | 172 |
| Claude Code | 3.43 s | 1,985 | 279 |

These figures include client startup. Input accounting differs by provider
and can include cached tokens. They do not establish billed usage, quota
deltas, typical latency or accuracy. Use the [evaluation plan](PROBES.md#console-provider-evaluation)
for a larger comparison and get fresh approval before any live run.

Review the [Codex client documentation](https://developers.openai.com/codex/app-server/)
and [Claude Code credential rules](https://code.claude.com/docs/en/legal-and-compliance)
before deployment. A successful local invocation does not establish
permission to offer subscription routing to other users.
