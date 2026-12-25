# Built-in modules and architect adapters

Aeolus coordinates native coding tools. Each architect adapter translates
between the worker and a particular CLI. The CLI owns its model interaction,
project tools, session format, and handling of live input.

## Service lifecycle

`src/bootstrap/daemon.ts` turns [configuration](../guide/configuration.md#enable-built-in-modules)
into a list of services. Each declares its dependencies and a factory.
The bootstrap checks for duplicate names, missing dependencies and cycles
before opening resources. It starts providers before consumers and uses
Cordis to inject services and dispose them in dependency order. Only
bootstrap code imports Cordis. Its exact prerelease version is pinned.

Storage, the architect catalog, sessions, recovery, dispatch and transport
are required. A startup failure rolls back previously mounted services.
The console, quota, handoff, delegation and executor routing services
are optional. A failed optional
service is reported on stderr and its dependent services cannot start.
Transport opens after the configured services have been processed.
Configuration errors fail startup. Built-ins run in the daemon trust
boundary and changes require a restart.

The quota service cancels outstanding native probes on shutdown. Recovery
can finish an existing child even when the delegation service is absent.
Workers own their native CLI processes independently of the daemon.
No service container or database connection crosses the worker boundary.

[Executor routing](14-executor-routing.md) depends on dispatch, storage
and delegation. It reads the routing policy in `delegation.yaml` at
startup. It can serve executor accounts and select models with architect
quota disabled. Disposal cancels account lookups, selections and health
checks. A routed job requires the service even if its route is unmetered.

Job [inspection](15-execution-supervision.md#read-only-inspection) is an
optional service that depends on dispatch, storage, the architect catalog
and delegation. It owns a separate native model service with its own
deadline. Without it, a due check is recorded as unavailable and the
executor keeps running. Disposal stops outstanding inspections.

The console depends on the [model service](10-model-providers.md#request-and-ownership-boundaries).
Disabling the console omits both services. The service loads a provider
on demand and cancels remaining inference on disposal. It keeps aggregate
timing and usage counters in memory. Providers receive a bounded request
and role settings. Only the console interprets returned proposals.

## Register an adapter

Create `src/modules/architects/<id>/` with a default export in `index.ts`
that satisfies `ArchitectModule` from `src/contracts/architect.ts`.
Keep protocol handling in `adapter.ts` and native usage parsing and
queries in `quota.ts`. Register a lazy factory once in the `builtins` list
in `src/modules/architects/index.ts`. Use a literal module path. Configuration
selects IDs and cannot supply code paths. Factories load synchronously
and their import graph must support synchronous loading.

New subjects and usage checks follow `architect.enabled`. Omission selects
regular built-ins and the configured default. An opt-in entry like `agy`
requires explicit selection or membership in the list. A subject created earlier can still load its own
adapter on demand. Each worker resolves only the adapter for its attempt.

- Use a unique ID. Registration rejects duplicates and invocation rejects an
  unknown ID.
- Declare `liveAppend` only when the process can accept further commands on
  the open stream. Declare `resume` only for tools that can reopen a native
  session. The registry rejects unsupported resume requests.
- Set `capabilities.interrupt` only with verified native controls and
  `liveAppend`. Implement `interrupt(id, prompt)` for one correction.
  Bind the capability at worker launch. Keep run cancellation separate.
- Advertise supported reasoning levels in `capabilities.efforts` when the
  client can request one. Validate configured levels before starting work.
  Pass `spec.effort` on creation and resume. Claude Code uses `--effort`
  and Codex uses `turn/start`'s `effort` field. Antigravity sets
  `thought_level` before sending the prompt. Leave the native option
  absent when unset. Keep it out of instructions, quota checks and steering.
- Implement `readQuota(config, signal)` with a bounded, cancellable lookup.
  Return an unknown state when evidence is insufficient. Keep account
  details out of the normalized quota result.
- Honor `spec.delegation` when generating instructions. Include relevant
  settings in `sessionKey` if the native thread holds immutable instructions.
- Implement `open(spec)` to return the executable, argument vector, input
  encoder, line decoder, and cancellation signal. Keep per-invocation state
  out of the shared registry.

The worker writes the result of `input(id, prompt)` to stdin. For each output
line, `read(line)` returns an update or ignores an unrelated record.

| Update | Meaning |
| --- | --- |
| `receipt` | A command ID and its queued, started, completed, interrupted, rejected or unknown state |
| `session` | Native session identifier for recovery |
| `quota` | Normalized observation and an optional explicit rejection flag |
| `observation` | A filtered public statement, plan, operation or gap with a stable source ID |
| `progress` | Informational text for the activity view |
| `reply` | An outcome and any command IDs that can be attributed to it |

Use `bind` to publish multiple observations for one native frame. Keep
raw tool payloads and reasoning out of observations. Report a resume
failure only for an explicit pre-turn refusal of the selected native ID.
Keep ambiguous delivery explicit. A process exit alone cannot identify which
of several outstanding commands it completed. Check [recovery](01-runtime-and-control.md#recovery)
and [protocol tests](../PROBES.md) before enabling live input.

For [architect activity](16-architect-turns.md#activity-and-time), adapters
emit a separate update carrying a safe tool event. Claude Code matches
top-level calls to results by ID. Codex matches the active thread, turn and
item. Antigravity matches ACP calls and updates in the selected session.
Unknown tool names become a generic label. The worker timestamps and
sequences each record in its own attempt file. A [quiet tool](16-architect-turns.md#a-quiet-step)
can trigger a reminder under Running without another client or model call.

The [architect turn contract](16-architect-turns.md) covers tool evidence,
interrupt capability and correlation of follow-up receipts. Verify changes
with the [native probes](../PROBES.md#native-cli-compatibility).

## Claude Code

Send a stream-JSON `control_request` of subtype `interrupt` only for
an active command. Require a successful response with its request ID
before writing a correction. Pair cancellation with the earlier command
UUIDs. A matching aborted tool or stream result can also retire the
command if the cancellation event is missing. It contributes usage and
leaves the correction open. Preserve other errors.

A started command can also end with an API error result and a matching
`cancelled` receipt. Retire only the named command. An HTTP status alone
cannot establish quota exhaustion.

The built-in `claude` adapter uses print mode, verbose stream JSON input and
output, and replayed user messages. A new session uses `--session-id` and a
follow-up uses `--resume`. The adapter can supply a model and append system
instructions for the current run. It uses `--permission-mode bypassPermissions`.
Run only in a trusted environment.

The dispatcher resolves the [work profile](02-capability-hub.md#agent-profiles)
on each project launch and counts its instructions against the outgoing
context limit. Project architects receive the same preferences independently
of delegation. A personal preference alone never enables delegation.

Private launch input uses read-only descriptors numbered from 3. The
launcher unlinks each empty file before writing and closes its descriptors
even when spawning fails. Claude reads its combined prompt through
`--append-system-prompt-file`. This keeps preferences and assignments out
of the process arguments and avoids the per-argument size limit.

Claude uses `--setting-sources project,local`, excludes instruction files
above the workspace root, and requests both native instruction formats.
It rebuilds its system prompt on resume. Strict MCP loading confines MCP
registrations to the work file and the current internal tool. A native
Read hook records revision hashes for applicable nested rule files.
Below the working directory, Claude can load the rules on a regular
file read. In sibling subtrees, count only a read of the rule itself.
Before Write, Edit or NotebookEdit, a missing or changed revision requests
a Read first. Compaction resets this evidence and worker completion removes
it. An interrupted worker's hashes follow subject cleanup. This check
supplements native file discovery and does not mediate shell commands.

An idle Claude quota request uses a control-only client in safe and
restricted mode with no tools, slash commands, MCP registrations or
session persistence. A usage check must not trigger personal startup hooks.

## Codex CLI

The `codex` adapter uses `codex app-server` over stdio. It opens or resumes
a native thread with approval policy `never` and sandbox `danger-full-access`.
The worker starts a turn and routes live input through `turn/steer` with
the expected turn ID. A matching steer response acknowledges acceptance.
The adapter also checks the user message ID before reporting completion.
During an open tool, keep unsent additions in worker memory until the last
tool ends. A steer acknowledged before consumption can disappear during
an interrupt. Require the `turn/interrupt` response and the matching
interrupted turn in either order. Submit the unsent additions in order
with the correction under one new `turn/start` message ID. Correlate
consumption of that message before acknowledging the group. Reject a
competing interrupt while a native steer remains unverified.
An ambiguous delivery requires review. Only final agent messages can
ask a question. Delegation uses the MCP tool.

When a native user profile has personal resources, Bubblewrap masks
them in a process-local view. The worker passes filtered TOML and
replacement files over private descriptors. Login and session files
retain their native paths. No persistent profile is generated.
Preserve provider selection, account routing, project trust and hook
approval state. Never approve a project hook on behalf of the user.

Register work skills with `skills/extraRoots/set` before thread creation
or resume. Work MCP servers travel in thread configuration alongside
any internal tool. A resumed thread retains its previous developer
instructions. On adoption, the first resume of an older binding or a
change to current guidance, wait for `thread/inject_items` to acknowledge
the current instructions before starting a turn. A rejected update
cannot send project input. Track a
SHA-256 revision of the complete guidance on the attempt and promote it
only on confirmed input. The optional revision follows each native binding.
An older binding receives the current guidance once, even with no personal
preferences. No schema migration is required.

The CLI owns the thread ID. A mismatched resume fails before submission.
Changed delegation rules rotate the thread at the next run boundary.
The binding key uses the run's captured policy, never the conversation's
[delegation switch](06-execution-policy.md#conversation-switch). Turning
delegation off or back on changes only the guidance revision, so the
thread receives the replacement through `thread/inject_items` and keeps
its ID and generation.
Usage is the change in cumulative thread counters. Context occupancy uses
the last model request. Rotation clears the baseline.

## Antigravity CLI

The opt-in `agy` adapter uses [ACP v1](https://antigravity.google/docs/ide/extensions/acp/)
over stdio. It requires system prompt append support. It opens a session
with `session/new` or checks the exact UUID on `session/resume`. Only an
explicit missing-session response during resume can trigger replacement.
A profile fingerprint binds the native directory independently of history
discovery. The adapter supplies current instructions and stdio servers on
both paths. See [profile isolation](../guide/profiles.md#antigravity-cli)
and [permissions](../ARCHITECTURE.md#trust-boundary).

The handshake checks an explicit model against advertised choices.
`session/set_model` selects a full ID. `session/set_config_option` selects
a base model or a requested thinking level. Setup must finish before
`session/prompt`. Each live steer uses its own request ID on the active
session. Require a matching `end_turn` for every accepted input and visible
text after the last one. Treat ambiguous completion as uncertain. Keep
thoughts, raw tool data, diagnostics and private server definitions out of
the work log. Account limits come from an independent
[usage check](../guide/cli.md#inspect-architect-quota).

ACP completion acknowledges delivery. An output limit or a terminal
generation error interrupts the answer even when the request returned
successfully. The adapter compares a bounded, read-only tail of step
types, indices and statuses in the selected native conversation before
and after the request. It excludes old steps, linked or replaced files
and unrelated sessions. No native payload enters the work log. In the
absence of conclusive steps or reported generation usage, a standalone
machine error banner can withhold the result. Such a banner alone never
authorizes retries, session replacement or account changes.

## Local session discovery

An architect can expose `sessions` with a profile fingerprint and scoped
lookup. Omit the capability to decline discovery. The adapter receives
one canonical project, an abort signal and optionally the selected native
ID. Return stable IDs, display labels, update times and opaque revisions.
Reject foreign projects, linked files and child sessions. Include observed
client activity in listings. A missing activity field carries no guarantee
of exclusive access. For a selected ID, recheck activity and refuse known
writers before returning bounded visible messages.

Claude Code matches project JSONL files with `claude agents --json --cwd`.
Every listed client holds its session open, including idle clients. A
matching local process can supply a terminal hint. An optional, filtered
tmux query resolves unambiguous pane locations. Codex uses the App Server
index with exact project and current-account filters. It marks reported
active threads busy. Another App Server can report a running thread as
`notLoaded`. When `lsof` is installed, one bounded lookup checks only the
verified rollout paths for open writers. A writer marks a session open.
With no known activity, the adapter also checks the selected thread with
`thread/turns/list`. Each adapter considers up to 32 recent candidates.
Lookup starts no model turns. See [local observations](../PROBES.md#local-session-capabilities)
and [confirmation requirements](12-session-management.md#discover-and-adopt).

Native removal is a separate, optional capability. The adapter describes
the exact effect for confirmation and receives one ID and revision. It
must check the selected session again before acting. Codex uses
`thread/delete` with the verified ID.

Claude Code has no command for a single session. Its project purge has a
wider effect, and removing a session from its list keeps the transcript. The
adapter therefore removes the files of the session itself, in the order of
the client's own SDK: the transcript first, then the rest. It covers the
places that the [client documents](https://code.claude.com/docs/en/claude-directory#application-data)
for one session: the directory beside the transcript, transcripts that the
client set aside, and the entry with the exact ID in `dev-mods`, `debug`,
`file-history`, `image-cache`, `session-env`, `tasks` and `uploads`. Check
all of them before the first change. Refuse a link, a second name of a file,
another owner and a path outside the profile.

A lookup leaves out a session that it cannot read safely. `remains` tells
that apart from a missing one. It checks for local records of the ID and
starts no client. `session` means that the session is still there. `data`
means that only files that belong to it are left, and that a removal without
a revision can delete them.

## Shared response protocol

Ordinary result text ends a turn. For a long answer the architect can
supply a short conclusion in the same response.

```json
{"report":"Full review with findings and recommendations.","summary":"Two startup failures need fixes."}
```

The report is displayed in full. The optional conclusion for
[console history](03-mainstage.md#history) must fit in 320 Unicode code
points and should omit file contents, tool logs and private data.
Escape Markdown backslashes for JSON, including pipes inside table cells.
For a complete two-string report, Aeolus can recover a missing JSON
escape before Markdown punctuation. Both transcripts show the full answer,
including older stored reports. This display repair cannot produce an
action, change the original conversation or repair a malformed question.

For a question the architect returns a single JSON object.

```json
{"question":"Which compatibility target should I use?"}
```

To offer choices, include 2 to 12 distinct, single-line labels (up to 160
characters each). Both flags default to false. The question is limited to
4096 characters. The daemon validates the answer against the stored form
and resumes the waiting run with the selected labels or custom text.

```json
{"question":"What should I check?","choices":["Library","Terminal"],"multiple":true,"custom":true}
```

If a review precedes the question, Aeolus accepts one complete question
object on a new line at the end of the reply. It validates the entire
object with the same limits and rejects duplicate fields in this form.
The review appears before the question in the project transcript and
any console mirror. Only the question owns a reminder and answer ID.
Keep JSON examples in fenced code blocks. Quoted or indented examples,
competing objects and broken trailing JSON remain ordinary text.

For older completed replies with the same trailing object, snapshots
show the review, question and numbered choices as text. The original
records and routing history stay intact. Reading history never creates
an answer address, reopens work or schedules a retry.

## Delegation tool

Each project architect receives an attempt-local Aeolus stdio MCP server.
It offers [external wait reporting](16-architect-turns.md#declared-external-waits)
independently of delegation. Only an assignment policy with categories
enables `delegate`. A conversation with delegation turned off receives no
assignment tool, except a decision-only `delegate_batch` for a pending
batch review. Claude Code uses `--mcp-config`, Antigravity uses its
private ACP stream and Codex receives process-local `mcp_servers.aeolus` overrides. Global CLI settings stay
unchanged. A final text response containing a delegation object is invalid.

The `delegate` tool accepts an assigned `category`, a `task` of at most
32,000 characters describing an action and target, a bounded [serial reason](../guide/delegation.md#delegate-independent-work), an optional boolean `resume` and an optional
`checkAfter` duration from `1m` to `7d` for a known long wait. See
[execution supervision](15-execution-supervision.md#proposals). The task
description asks for [acceptance checks](06-execution-policy.md#assignment-responsibilities),
expected outcomes, failures to catch and evidence to return. The MCP server
and worker use Unicode word segmentation to require two distinct words
containing letters. A bare label or
repeated word fails before staging, leaving the tool available for correction.
This structural check cannot judge the design or test quality. Existing
receipts and queued assignments keep their original format. The tool
cannot select an executable, workspace, session ID, provider, model or
reasoning effort. It returns
a reserved job ID and `staged` immediately after recording the request.
This receipt confirms storage only. The architect ends the turn and the
daemon validates the proposal after clean exit. A rejected task description
or ineligible resume leaves an empty attempt-local marker. A corrected
proposal takes precedence. Without a correction or a clarifying question,
the worker asks for guidance instead of publishing an unverified launch
claim. See [serial handoff](08-orchestration.md#serial-handoff).

## Executor modules

Implement `ExecutorModule` from `src/contracts/executor.ts` and register
the implementation in `src/modules/executors/index.ts`. Each module
validates its settings, declares resume support and builds the foreground
invocation from its alias settings, run and state root. The executor
interface has no access to console model configuration. A module can
fingerprint its own settings to prevent a revision from switching models.
The built-in command adapter also
accepts existing aliases without an explicit `adapter` field.
