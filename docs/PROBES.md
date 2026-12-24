# Testing Aeolus

Run these checks from the root of a [source checkout](guide/getting-started.md#build-from-source).
Use a disposable environment for integration tests. Tests create temporary
state, spawn processes, and exercise cancellation.

## TypeScript

Install Git, Bash and jq for the [release checks](development/testing.md#release-checks).
Those tests use a local substitute for the GitHub CLI.

```sh
pnpm typecheck
node probes/cordis.ts
pnpm test
pnpm test:coverage
```

The Cordis probe checks delayed dependency activation and cleanup order.
Module tests cover startup rollback, optional failure isolation, provider
selection, cancellation of probes, and recovery with delegation disabled.

The Node test suite uses temporary homes, local sockets, stub commands, and
in-memory or loopback model responses. The coverage command measures
TypeScript files under `src/`. It excludes the Rust client and the native
CLI probe. Coverage counts do not establish that every process interleaving
has been tested.

The console regression test completes ten concurrent requests with large
reports. It inspects the next model request for bounded conclusions and
checks that the original reports survive in the transcript. Separate tests
exercise the same boundary after a daemon restart and during compaction.

### Subject retrieval

Run `node probes/topics.ts` for an offline scale check. The probe builds
300 synthetic subjects and 12,000 messages in a temporary SQLite database.
It measures the first local lookup and the median of eleven warm lookups,
then adds a new subject reply and checks that the next request finds it.
Inspect the rank, candidate count and serialized size of the search hints.
Timing depends on the host. The probe opens no model service or native
client. It measures retrieval separately from the final routing decision.

## Live fast-model routing

This optional suite sends synthetic prompts to the configured
[`models.fast` provider](guide/configuration.md#configure-the-main-console).
It can consume paid usage. Obtain explicit permission for each run. Never
run it in CI, as part of routine verification, or on the strength of a
previous approval.

After approval, run `pnpm test:fast --allow-live`. The command refuses to
load model settings without the flag. Both `pnpm test` and
`pnpm test:coverage` exclude the live suite.

The suite uses a temporary home, projects and database. It checks direct
answers, adjacent prose, quoted paths, separate tasks, follow-ups, missing
or misspelled directories, and status requests. It stops at the routing
plan before any architect or executor starts. Live model behavior can vary.
Reproduce failures with a local fixture when possible.

For a separately approved follow-up check, run
`pnpm test:fast --allow-live --follow-ups`. It checks a scoped external session
lookup proposal, a correction after a long report, a status request and the
repeated correction. This mode stops at the first mismatch, rejects
compression and allows at most four fast calls. Stop before native discovery
and record the usage totals. The two modes run independently.

For an independently approved session management check, run
`pnpm test:fast --allow-live --management MODEL_ID` with the exact
approved endpoint model ID. The runner makes at most four requests
and stops at the first mismatch. It uses synthetic data, checks the
lookup, rename, archive and local deletion proposals, and executes none
of them. It cannot access personal session history.

For an independently approved conversation check, run
`pnpm test:fast --allow-live --conversation MODEL_ID` with the exact
approved endpoint model ID. Eight sequential calls cover a saved request,
waiting, reported closure, a pending project question, a conversational
detour, an earlier topic, a separate task and a status check. It stops
on the first mismatch. The selection is synthetic. No native client or
project worker runs.

For a separately approved adoption check, run
`pnpm test:fast --allow-live --adoption MODEL_ID` with the exact approved
endpoint model ID. At most six calls cover repeated and rephrased session
questions, saved work, closure alone and new work reported with closure.
The runner checks the exact text selected for delivery and stops on the
first mismatch. All selections are synthetic. It runs no discovery,
adoption or project work.

For a separately approved topic check, run
`pnpm test:fast --allow-live --topics MODEL_ID` with the exact approved
endpoint model ID. Up to six sequential calls check an older subject,
similar work in one project, a direct message, a cleared console,
a paraphrase after a rename and two equally plausible recipients.
The runner checks local eligibility before sending a prompt, rejects
unexpected actions and stops at the first mismatch. It never starts work.

Run `pnpm test:fast --allow-live --reports MODEL_ID` with separate approval
for up to twelve fast calls. Check translation, shortening, a preview
follow-up, planning, fresh verification and comparison. Stop at the first
mismatch. Only save synthetic direct answers. Never merge a dispatch.

For a separately approved directory check, run
`pnpm test:fast --allow-live --workspace MODEL_ID` with the exact approved
endpoint model ID. Up to six sequential calls cover an unrelated question
in English and in Chinese that names the directory of a single subject,
an English continuation, a Chinese question about earlier results in that
directory, a second topic in a shared directory and a short follow-up
without a directory. The Chinese subject shares a generic task verb with
the unrelated question. The runner checks `workspaceMatch` and `topicMatch` before each
call, then the raw proposal and the validated plan. It stops before dispatch
and ends on the first mismatch.

For a separately approved path check, run
`pnpm test:fast --allow-live --paths MODEL_ID` with the exact approved
endpoint model ID. Up to six sequential calls cover a first request with
a directory and review link, a pasted table, repeated stack frames,
relative and quoted files, a named workspace and a project switch. The runner
checks the proposed recipient, the validated directory and the exact
request text. It stops before dispatch and ends on the first mismatch.

## Terminal

```sh
cargo fmt --manifest-path tui/Cargo.toml --check
cargo clippy --locked --manifest-path tui/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path tui/Cargo.toml
cargo build --locked --manifest-path tui/Cargo.toml
python3 tui/tests/terminal.py
python3 tui/tests/tmux.py
python3 tui/tests/scroll.py tui/target/debug/aeolus-tui
```

The Python tests require Linux and Python 3.11 or later. The pane test also
requires tmux. Rebuild the debug binary before running them.

- The scroll probe compares ordinary replies and mixed Markdown with
  wide characters, inline styles and tables in a 183 by 42 PTY. It moves
  past both edges of the console, preview and pinned reader. Check time
  to first output, complete frame latency, bytes per frame and time to
  the last output after a 60 Hz burst. Use a release executable and
  compare builds on the same host. These timings exclude network transit
  and display refresh. CI checks region moves and margin restoration for
  full-width readers. It checks the preview's output for cell updates
  without whole-row scrolling or line erasure in either direction.
- In a 213 by 52 PTY, the same probe opens the shortcut menu with Space
  alone, warms both panel widths and times 20 alternating `Space e`
  toggles on the mixed report. It checks that each queued pair produces
  one synchronized repaint containing both the heading and the footer.
  Compare median and p95 latency, bytes and PTY reads on the same host.
  The number of reads depends on buffering. These checks cover the
  emitted commands and cannot measure when an emulator displays them.
- With tmux installed the scroll probe also compares styled pane contents
  under region scrolling and the ordinary cell diff. Both runs use
  isolated sockets and the same synthetic messages. Check the edges of
  the preview where the background contains double-width characters.
  For a remote session, also measure the bytes leaving the multiplexer.
  Compare bytes per frame separately from latency. Updating individual
  cells in a preview can send more bytes than moving whole rows.
- Rust tests inspect rendered cells, selection boundaries, task ordering,
  inactive controls, timeouts, and transport errors.
- The terminal test drives the binary through a pseudoterminal. It checks
  native input, reconnects, draft restoration and clipboard output.
  It edits a stored draft with vim commands and undo, copies a column with
  Ctrl+V and reads the cursor commands for INSERT, NORMAL and both exits.
  It drives Enter and Ctrl+E on a blocked Codex fixture, closes the
  terminal, then uses Ctrl+X in a second client. Check the exact three
  input frames recorded by the fixture and two completed project turns.
  In a separate history fixture, select and expand one job, then switch
  to an older job. Check that its executor and timeout notice precede
  the next request and that other reports stay folded.
  The console smoke test starts with a quoted directory and a review
  link. Check that one subject receives the complete request.
  A loopback New API site and a local command populate Usage. Check
  rounded amounts after currency conversion, subscription expiry,
  used and unused unlimited items, account headers on scroll and refresh across a resize.
  It declines a suggested workspace, then accepts a fresh suggestion
  and verifies a single delivery to the existing subject. A
  substitute command checks tmux clipboard handling without writing to a
  user's clipboard.
- The pane test starts a separate tmux server on a temporary socket. It
  checks movement between three panes with each sidebar open and closed.
  It compares tmux's own cursor position, visibility and shape with the
  draft in both modes, after a resize and after leaving.
  Against a loopback snapshot with one running subject it reads the hint
  bar in the draft, reader and Subjects panel. It arms `x`, cancels with
  Esc without a request, then checks one cancel from Ctrl+X.
  Against a snapshot that offers settings and creation it reads the
  `c settings` and `n new here` hints, opens the settings overlay, checks
  that other keys send nothing and that one Space sends one configure
  request, then pins a new conversation draft with `n`.
  The same keys then run against the real daemon in a disposable home,
  with fixture architects, a loopback router and a fixture executor.
  It reads the hint bar in Subjects, the conversation view and INSERT.
  The settings overlay shows Not configured without assignments. After
  delegation.yaml gains one category, Space stores `delegation: "off"`.
  The Subjects row shows the tag. A second Space removes the field.
  It stops held turns with `x` twice in Subjects and in the Inbox, and
  with Ctrl+X on an empty draft. It checks for the cancelled run. With
  text, Ctrl+X still interrupts and delivers the text. `n` creates a
  second conversation in the same directory without a console exchange.
  A held delegated job shows the `finishing` tag and the daemon's
  "Delegation turned off." line. After its release the review completes
  without a question. The test prints the pane captures.
  A second server hosts a scripted busy client and the built terminal.
  One test checks the pane location and requires fresh manual approval
  when the client writes on exit. It then looks up the managed session
  again and opens the original conversation without starting work.
  Another sends the saved request by
  reporting closure. A third repeats the lookup and asks a new question
  while reporting closure. Both dispatch cases check the receipt, resumed
  ID and exact input. The router uses loopback responses.

## Native MCP delegation

Install Claude Code or Codex CLI, Pi Coding Agent and Bubblewrap with
user namespaces and temporary overlays. The probes below
start the actual CLIs with temporary homes and loopback responses. They
verify MCP job IDs, a revision in the same private Pi session, workspace
release and two reviews. These probes and the project profile probes
allow only local Git transport so a background catalog fetch cannot
hold the workspace open. Check the shared MCP service alongside the
architect's private delegation tool, Pi's project extension and skill
selection, and a nested write before and after the required read.
Inspect the architect's acceptance and review instructions separately
from Pi's testing guidance. The responses are scripted. These probes
verify delivery without measuring model judgment or calling a console
model.

```sh
node probes/delegation.ts claude
node probes/delegation.ts codex
```

For routed delegation, install Git as well. These variants run a local
account reader and selector in the temporary fixture. The first model
returns a structured 404. Verify one refusal, a healthy platform, an
unhealthy model and a reserved fallback distinct from the profile
default. Check the architect's requested reasoning level and Pi's
provider payload before and after fallback. Inspect the two private
histories to ensure only the successful session receives the revision
with its selected level. Both variants use loopback responses.

```sh
node probes/delegation.ts claude --routed
node probes/delegation.ts codex --routed
```

For a paid fixed-assignment test, obtain explicit approval, set
`AEOLUS_PROBE_PI_DIR` to a trusted Pi agent directory and use
`--allow-live` as the sole flag. The probe copies the profile's `settings.json`,
`models.json` and `auth.json` when available into temporary private
state. Use a self-contained profile. The probe does not load console
models or copy existing sessions. Pi edits a disposable project and
writes regression tests. The architect model remains on loopback.
The probe runs independent checks on the changes and verifies a marker
from the original session. These probes are outside the default test suite.

## Project profiles

Run `node probes/profiles.ts claude` with Claude Code 2.1.310 and
`node probes/profiles.ts codex` with Codex CLI 0.177.3 and Bubblewrap.
The Codex probe checks the native thread after an edit, an unchanged
turn and removal of the work preferences. Each probe uses
a disposable home, a synthetic project and loopback model responses.
The initial idle usage check must start no model calls, startup hooks or
MCP processes. A signed-out client can report unknown availability.
Check personal and sibling exclusions, shared skills, shared MCP and
changed preferences on resume. The Claude probe also checks project and
local hooks and direct writes before and after a nested Read. The Codex
probe leaves native hook approval to the user. Both remove the shared
MCP file and verify the next attempt leaves the old server stopped.

Append `--nested` to each command to start in a subdirectory of a Git
checkout. Register through `projects/create` and check the working
directory and repository key. Verify the root and subdirectory instructions on the same
request. The Claude probe attempts a write in a sibling subtree. A
regular file read there must leave the write blocked until the actual
instruction files have been read.

Run `node probes/profiles.ts claude --home` to exercise the case where the
home directory itself is the project. Check the synthetic root documents
and work preferences on creation and resume. Personal memory, instructions,
skills and startup hooks stay excluded. This case requires Bubblewrap.

Append `--parallel` to either profile command to inspect the model-visible
tool catalog across an assignment policy, a switch off, an unchanged
resume and a switch back. The probe uses loopback responses and submits
no jobs. Check for the same native session throughout. Verify that
`Agent` or `spawn_agent` appears only on the two off turns. Codex also
lists the corresponding MCP tools. Claude can defer those until search.
These observations cover Claude Code 2.1.354 and Codex CLI 0.179.0.
A visible tool alone cannot prove that a model will call it.

## Native CLI compatibility

Run `node probes/native-lifecycle.ts` in a disposable Linux environment
with only loopback networking, with both `claude` and `codex` on `PATH`.
The probe refuses non-loopback interfaces. It starts real project workers
with full tool permissions, temporary homes, synthetic streaming replies
and no subscription credentials. For each client it changes the requested
model on resume and checks that the outgoing request contains the earlier
answer. With Claude Code it also holds a native child past an interim
reply. It exercises append, interrupt and interruption of the notification
review through the worker socket. It checks command receipts, task state,
prior reports, request counts and socket cleanup. A separate background
shell command waits on a file in the disposable home. Check for one
command with an open input channel, a provisional response, one
correction receipt, zero commands after exit and a final review. These checks establish
client behavior only. They cannot confirm access to a hosted model.

Run `node probes/native-quota.ts` with `claude` on `PATH` in a
disposable environment with only loopback access. The real client runs
with full tool permissions, a temporary home and a placeholder key.
A synthetic endpoint limits a background request once, then checks that
the same child finishes on the client's retry. A second case stops the
client after a child runs a local `printf`. It resumes the parent and
requests `SendMessage` to the original child. The probe checks the
prior tool result in the resumed child request, the new instruction,
the transition from previous-session history to a resumed child in the
same slot, the display title and the parent reply. This checks the installed protocol,
not live model choices or how long a provider will retain a session.

Run `node probes/interrupt.ts` with both `claude` and `codex` on `PATH`.
Use a disposable environment with only loopback network access. The probe
runs real clients with full tool permissions in temporary homes. Local HTTP
fixtures request a short `printf`, then block a tool or a model response.
Exercise both clients during the blocked tool, with a previous addition
and while awaiting response data. Also let a Codex tool finish normally
with a queued addition. Check native control acknowledgements, command
exit, correlated tool events, exact message counts and a single answer
from three loopback requests per case. A missing binary or an unexpected
extra request fails the run.
This check is separate from offline CI and uses no subscription prompts.

Run `pnpm probe` with the Claude Code CLI on `PATH`. The probe starts the
installed executable with a temporary home and project, a placeholder key,
and a loopback model endpoint. It exercises the CLI protocol with controlled
model responses. It cannot establish how a live model will interpret a
request or whether an account has access to a service.

Check this path when upgrading the CLI. A write to stdin only proves that
the client attempted delivery. The probe observes native command IDs,
lifecycle records, and results, including follow-ups during a tool call.
Several inputs may share a result. It also exercises session resume and
checks that instruction injection leaves project rule files intact.

Run `node probes/codex.ts` with Codex CLI on `PATH` to verify a real thread
with live steering and resume against a local Responses API fixture. The
probe uses an isolated home and checks instruction injection and incremental
usage.

### Antigravity CLI

Run `node --test tests/agy.test.ts tests/agy-quota.test.ts` offline.
These fixtures drive ACP, simulate lost input receipts and exercise model
selection, profile isolation, quota waits and session resume. The PTY
test checks both groups alongside the independent Claude Code card.

Run `node --test tests/review-recovery.test.ts` for late terminal writes.
The fixture commits an error step after ACP ends the turn and stdin closes.
Check that no answer or finding is published before the client exits. A
completed tool remains visible even when the final generation fails.

For a control-only check with an installed CLI, review the
[setup](guide/configuration.md#antigravity-cli) and use a disposable
daemon configured with only `agy` enabled. Run `./bin/aeolus quota`.
Compare the two groups and their windows to `agy usage --json` in an
isolated profile. The native usage command can start configured MCP
servers. Check that Aeolus leaves a synthetic personal server idle
and that no subject, exchange or task was created.

A real prompt needs [separate live approval](../tests/live/AGENTS.md).
For a two-turn check, gate the runner with `--allow-live`, the exact
model ID and the agreed count before loading settings. Use an empty
project and disposable state. Request a short random marker and ask
for it again after a fresh process resumes the same session. Verify
the UUID, request IDs, usage and both receipts. Stop at the first
mismatch without resending.

### Continuity observations

Run `node probes/continuity.ts` after both native probes. It starts each
client in an empty home and tries to resume a random ID. The loopback
server must receive zero requests. Recheck these signals on client upgrades.

| Observation | Claude Code 2.1.310 | Codex CLI 0.177.3 |
| --- | --- | --- |
| Accepted input | Matching command UUID reaches started, then completed. A result can cover several UUIDs. | A turn ID acknowledges start. Completed userMessage items carry the initial and steered client IDs. A steer response alone cannot establish consumption. |
| Visible work | Top-level assistant text and tool use, followed by a user tool result with the same operation ID. | Thread and turn scoped completed items with item IDs. |
| Missing session | Zero-turn error result naming the missing session ID, exit 1. | Resume request error -32600 naming the missing rollout, exit 0. |
| Usage | Per-result input and output, cache read and creation fields when supplied. | Thread totals and last turn counters. Calculate deltas from the same thread only. |

The short fixtures did not establish a compaction signal. Neither client
proves that earlier instructions survive compression or that a tool left
the workspace unchanged. Synthetic usage cannot measure billing. Use
the existing attempt-local stdio MCP transport for bounded evidence reads.
Both clients already support it in the [delegation probes](#native-mcp-delegation).
Keep evidence access independent of permission to delegate.

Run `node probes/handoff.ts` with both CLIs installed. This offline check
uses temporary homes, local model responses and scripted quota samples.
It restarts the daemon between requests, compares a direct follow-up with
a first transfer and two returns, and checks both native IDs. Each client
reads the original wording once through `read_work` with delegation disabled.
Five requests and two explicit tool follow-ups must produce seven model
calls. The probe reports time to the first loopback request, the last user
frame size and synthetic usage. These measurements cover client startup
and transport. They cannot predict provider latency or token charges.

## Regression scenarios

| Scenario | Expected behavior |
| --- | --- |
| A later console request finishes first | Both replies remain linked to the right input. Compaction stops before unfinished work. |
| Two subjects share a checkout | A second writer waits. An ambiguous follow-up asks for a target. |
| Two clients answer the same clarification | Only one action claims the source request. |
| A worker loses its connection after a write | The daemon records uncertain delivery and avoids an automatic resend. |
| An architect delegates work in its own project | The parent yields the workspace. The child finishes before review starts. |
| The client exits during a run | Reopening shows the recorded result or outstanding question. |
| A session rotates | The subject retains its directory, and the next request includes a bounded handoff. |

## Reliability checks

Run `node --test tests/stage-daemon.test.ts tests/faults.test.ts` for
overlapping turns, a shared summary, delayed worker results, and repeated
rotation. The loopback tests count requests and inspect model inputs.
A failed provider request must not replay a turn. Session handoffs retain
user constraints and the most recent outcome before fitting earlier
evidence into the remaining space. These checks measure request behavior,
not real provider billing.

### Long delegated execution

`node tests/execution-reliability.test.ts` reproduces an executor that
writes once and then stays busy in a validation step. It counts starts,
writes and reviews and checks that no process remains. See the
[supervision contract](specs/15-execution-supervision.md).

`node probes/long-execution.ts [seconds]` runs one real command executor
through a disposable daemon with the fixture architect. The default of 960
seconds crosses the former 900-second limit. It makes no model calls and
takes the requested time. Keep it out of CI. It records the process ID,
start, milestone, finish, parent and child outcomes and architect calls.
Check for an empty inbox during normal execution, one edit, one review,
no surviving executor process group and a single unread result that
survives a daemon restart.

### Interrupted continuation

Run `node probes/interrupted-execution.ts` with the installed Pi CLI.
A fixture architect delegates one local change through MCP. A loopback
provider directs an edit and stalls the next request. The probe restarts
the disposable daemon, observes the explicit hard limit, and resumes the
same native session for the remaining checks. It asserts one edit, one
test invocation, preservation of an existing file, two reviews, four
loopback requests and one private session. No subscription is used.

### Executor activity

`node probes/executor-activity.ts` launches the installed `pi` through the
adapter's fixed and routed command lines against a loopback provider. The
first request stalls past Pi's HTTP idle timeout, the retry asks for one
`bash` call and two large writes target a temporary directory before the
final reply. Check five requests, one retry, two failed writes, one repeat
of each kind, recovery and the session ID without a gap or private content.
A third launch runs a background `aeolus_check` and verifies that the
next model request sees completion and can compare its receipt without rerunning the command. It makes no model calls and needs no login.

## Console provider evaluation

Run `node probes/console-providers.ts` to reproduce the
[loopback observations](PROVIDER-EVALUATION.md). The command measures
capabilities and startup. It also keeps each answer back until the client
has passed on the thinking before it, and prints those updates. Claude Code
runs with the arguments and the reader of the console. Use the following plan for the
remaining comparison against the [provider contract](specs/10-model-providers.md).
Check permitted use and authentication first. Use local fixtures by
default. Require explicit approval for each live run, including subscription
calls. Never include those runs in the normal suite or CI.

| Check | Evidence required |
| --- | --- |
| Setup | Record CLI version, requested and resolved model IDs and authentication mode. Test missing login, an unavailable model, a shorthand alias and a conflicting API key. |
| Routing | Score direct answers, adjacent path text, quoted paths, ambiguous targets, same-project tasks, follow-ups and status requests by expected action and exact target. Stop before any project dispatch. |
| Isolation | Use a disposable project with marker instructions and a test MCP server. Verify no project reads, tool invocations, extra session entries or inherited architect instructions. |
| Concurrency | Delay one request, finish another first, then cancel a third. Check response ownership and confirm the next turn sees only committed history. |
| Compaction | Force a summary while work is pending. Verify bounded input, one shared compaction, preserved late results and an unchanged cursor on failure. |
| Recovery | Exercise malformed or repeated proposals, process exit, expiry, timeout, exhaustion, restart and late replies. Require zero unintended actions and zero automatic paid retries. |
| Performance | Report sample size, cold startup, warm end-to-end median and p95 latency, input and output tokens and observed quota changes. Mark unavailable metrics as unknown. |

Publish the results and known limitations for each candidate before
selecting a transport. Compare latency and accuracy with the baseline
separately. Any wrong-project dispatch, credential exposure or unexpected
billing path blocks release regardless of aggregate accuracy.

## Local session capabilities

Run `node probes/sessions.ts` with both clients installed. It creates an
external session in each disposable profile, confirms adoption, sends a
follow-up through a detached worker and checks the actual request for
the original visible exchange. It asks the console about a term first
used in that direct follow-up and verifies delivery to the same native
session. It then confirms native deletion separately and checks that the
selected ID no longer appears. Responses come from loopback. The fast
provider returns a scripted proposal. The probe
restricts Git to local file transport so a fresh profile cannot keep
the worker alive with a background fetch.

Use disposable home and client profile directories, a synthetic project
and loopback model responses. Do not point a deletion probe at a personal
profile. Inspect the installed clients before changing session support.

- Claude Code 2.1.310 wrote a project-scoped JSONL transcript. The
  transcript carried the session ID and working directory on user and
  assistant records. A second print-mode request with `--resume` sent the
  original prompt and response to loopback. `claude agents --json --cwd`
  omitted the finished print-mode session. It listed an interactive
  session both while idle and during a turn. Exiting that client appended
  records and changed the transcript revision. `claude rm` can remove a
  worktree and `claude purge` targets project state. Neither command is a
  general single-transcript delete operation.
- Codex CLI 0.177.3 accepted App Server `thread/list` with an exact
  `cwd`, `useStateDbOnly` and `includedThreadIds`. `thread/turns/list`
  returned the synthetic user and assistant messages. During a separate
  `codex exec resume` request held open at loopback, a fresh App Server
  reported `notLoaded` and an `interrupted` turn. The active process held
  the rollout file open for writing until it exited. `thread/delete`
  accepted a single disposable thread ID. Generate the installed schema
  with `codex app-server generate-json-schema --out DIR` to check filters
  and request shapes.

These checks establish local behavior for the versions shown. They cannot
prove cross-process exclusion or erase remote copies.

## Executor routing

Run `node probes/executor-routing.ts` with Pi Coding Agent 1.9.1. The
probe uses a disposable profile, no tools or persistent session and a
loopback HTTP server. Verify both model IDs, a structured model-specific
404, 503, 429 with Retry-After, and a disconnected request. The native
response hook reports HTTP status
before streaming completes. A dropped connection can produce only a
terminal provider error. A transport without a status hook needs separate
evidence. Do not infer platform health from ordinary text output.

The same probe runs the opt-in Pi recovery path against loopback using
Bubblewrap. It verifies one request on both success and a synthetic 503
despite retries in the original settings. It checks the requested output
limit, the absence of tools and project markers, profile immutability and
the absence of persistent sessions.
