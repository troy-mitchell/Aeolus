# Choosing verification

Run commands from the checkout root. Use [the command reference](../PROBES.md)
for prerequisites and full invocations. Start from the affected contract.
Each level supplies different evidence. A documentation edit needs a link
and behavior check, not a subscription call.

| Level | Evidence | Starting point |
| --- | --- | --- |
| L1 Unit | Validation, parsing, normalization, pure transitions | `node --test tests/models.test.ts tests/core.test.ts tests/profiles.test.ts` |
| L2 Integration | Daemon, SQLite, module graph, local transport | `node --test tests/daemon.test.ts tests/modules.test.ts` |
| L3 Fault injection | Cancellation, lost input, broken pipes, races, restart | `node --test tests/faults.test.ts tests/lifecycle.test.ts tests/native.test.ts` |
| L4 Terminal and native clients | Built terminal, scroll latency, real keys, pane navigation, actual CLI with loopback responses | [Terminal](../PROBES.md#terminal) and [MCP](../PROBES.md#native-mcp-delegation) |
| L5 Live inference | Model interpretation and provider behavior with approved usage | [Live rules](../../tests/live/AGENTS.md) |

## Local loop

`node --test tests/distribution.test.ts` emits the runtime into a temporary
tree. It exercises both launcher layouts, child processes, manifest
validation and the built terminal boundary without starting a provider.
It checks the x86_64 and ARM64 download caches, rejects other targets and
checks the archive filter with both matching and mismatched ELF files.
The [Linux distribution job](distribution.md) tests the actual archives
in a PTY and an empty container. Recheck it when changing the browser client's
build, runtime dependencies, the Pi CLI contract or any child process.
Use `node --test tests/pi-runtime.test.ts tests/pi-profiles.test.ts tests/executor-probes.test.ts`
for executable selection, pinned job compatibility, overlays and probes.
`node --test tests/environment.test.ts tests/native-console.test.ts` checks
that diagnosis runs no clients or inference, omits private values, and
uses the same local prerequisites as the native Fast sandbox.
Run `node --test tests/installation*.test.ts` for version switches,
incompatible state and rollback, for a core, a Pi or an earlier version of
another architecture, and for what the installer selects on each machine: both
names of ARM64, x86_64, others and a release without its packages.
`node --test tests/installer.test.ts` runs [the installer](../../install.sh)
and the installed commands against synthetic releases and a stand-in for
`curl`: both release formats, doubtful checksum files, unsafe archives,
interrupted and simultaneous installations and the way from v0.1.6 to this
version and back. That last case builds the old client from its tag and is
skipped in a checkout without tags.
Run `node --test tests/cli.test.ts tests/cli-readiness.test.ts tests/daemon-start.test.ts`
to check startup, a cold or stale socket, concurrent launches and the cutoff
for failed or unresponsive children. Check the installed daemon as well.
`node --test tests/setup-plan.test.ts` checks setup previews, required
roles, credential handling, policy generation, file conflicts and rollback.
`node --test tests/setup-interactive.test.ts` drives the first start and
resume through a Linux PTY, checking hidden input and terminal restoration.
Use `node --test tests/admission.test.ts tests/optional-execution.test.ts`
to check the same requirements on new work across entry points and
preserve existing work. Run `node --test tests/pi-auth.test.ts` for the
private login wrapper and non-refreshing status check. Run
`node --test tests/executor-codex.test.ts` for the Codex executor: its login
command, settings, sessions, failures, checks and usage. It replaces the
client with [a stand-in](../../tests/codex-fixture.ts) for the App Server, so it
proves nothing about a new Codex release. The Pi runtime and
auth tests use a mock clock to cover slow startup and the per-command
deadline without waiting for a real timeout. Use
`node --test tests/web-command.test.ts tests/web.test.ts` for saved and
active settings, the client that the listener really serves and the browser
API. `node --test tests/web-receipts.test.ts` follows commands of every kind
with concurrent reads and requires the message of each receipt in the same
answer. `node --test tests/daemon-start.test.ts` checks when a start or a restart
builds the client, and that a failure leaves the running daemon alone.
Confirm that the browser suite checks readiness and the terminal tests keep
drafts when setup is incomplete.

1. Choose the smallest failing case from the [regression guide](regression-guide.md).
   For example, run `node --test --test-name-pattern='concurrent turns' tests/stage-daemon.test.ts`.
   Verify the intended case ran. Preserve an assertion that fails on the old behavior.
2. Run the owning suite and both ends of any changed interface.
   For shared TypeScript changes run `pnpm typecheck` and `pnpm test`.
   For coverage use `pnpm test:coverage`, which runs the same test selection
   with instrumentation. It leaves out the coverage of a process that was
   killed while writing it. Check the included paths and inspect uncovered
   branches.
3. For Rust run the formatting, Clippy and test commands in the terminal
   reference. Rebuild the debug binary before Python scripts. For a protocol
   change check both the client and the daemon on disconnect and reconnect.
4. Recheck after fixes. Compare failures with a clean baseline if the cause
   is uncertain. Do not silently exclude unstable tests or weaken assertions.

## State compatibility

Start with the existing offline storage cases.

```sh
node --test tests/core.test.ts tests/inbox.test.ts tests/executor-upgrade.test.ts
```

These fixtures exercise legacy records, pending decisions, executor
bindings and rejection of newer schemas. They cover selected transitions.
Use the [compatibility policy](compatibility.md) to choose the cases
needed for each change.

| Scenario | Evidence to collect |
| --- | --- |
| Fresh install and direct upgrade | Check defaults on an empty home. Upgrade synthetic state from the oldest supported format and the previous release. Compare with an upgrade through intermediate formats. |
| Restart after upgrade | Reopen twice. Check native bindings, draft recipients, history order, pending questions, reservations and receipt IDs. Count launches to detect duplicate work. |
| Older reader or writer | Use a disposable copy. For supported writers, edit an unrelated field with the older implementation, reopen with the newer one and compare the remaining data. |
| Unsupported format | Compare schema, journal mode, version, ownership, records and side files before and after rejection. Include a database missing the usual base tables. |
| Failed conversion | Interrupt a conversion before commit. Verify rollback and retry. Exercise backup failure and restore for destructive changes. |
| Optional module or setting | Disable and re-enable the module. Check missing fields, invalid values and unknown settings independently. Preserve explicit choices and module state. |

Use the actual older reader or writer for claims about a released binary.
Record fixture provenance and which paths ran in CI. A version marker
changed on a current database cannot reproduce every older layout.

For inbox visibility, create a waiting question with the v0.1.4 store.
Use the current store to mute its exact address and save the receipt.
Open the disposable state with v0.1.4, rename an unrelated subject and
write back a run after changing its progress. On returning to the current
store, compare the original session, question, mute flag, receipt and
unknown run fields. Restore the question by ID. Check both combinations
of current and v0.1.4 terminal and daemon. An older terminal may show the
reminder. A newer terminal must disable unsupported controls. Opening and
closing the prompt must leave the question pending.

## Continuity checks

Run `node --test tests/executor-*.test.ts` for bounded local programs,
allowances, admission, stale decisions, late results, restart and all
three recovery modes. The Copilot suite resolves the short-lived helper
against a local SDK fixture. Verify token isolation, cleanup and credential
rotation without real logins. New API checks use a loopback HTTP server
and a disposable daemon. Verify all three endpoints, account units,
expiry and failure isolation. The Copilot suite also loads the
[daily allowance example](../guide/executor-routing.md#prefer-a-daily-allowance)
directly. Check both assignment categories, the alternate platform,
emergency spending and recovery after any policy changes. Check the
[native client path](#executor-routing) separately.

For reasoning effort, check `tests/priority.test.ts`, `tests/native.test.ts`
and `tests/handoff.test.ts` for adapter validation, native launch arguments
and transfer after exhaustion. Check `tests/executors.test.ts` and the
routing and upgrade suites for unsupported levels, unchanged legacy
bindings and pinned revisions. The [routed probes](../PROBES.md#native-mcp-delegation)
inspect the actual requests to a loopback provider.

Run `node --test tests/redact.test.ts tests/work.test.ts` after changing the
credential masks. The first suite compares tables of development text and
credentials, repeats the mask on random joins and bounds the time for hostile
input. Run it on an idle machine when a time limit fails.

Run `node --test tests/work.test.ts tests/bindings.test.ts tests/continuity.test.ts tests/priority.test.ts tests/quota-wait.test.ts tests/delegation.test.ts`
for native evidence, restart, cursor gaps, repeated transfers and quota recovery.
Include `tests/native.test.ts` and `tests/architect-stall.test.ts` for
native retry policy. Hold a live client over a restart, cancel at the
barrier and verify the quiet clock after the retry time. Check a missing
retry hint, malformed deadlines, ordinary throttling and an explicit opt-out.
Interrupt a review after tool results and check that recovery resumes
the original session or hands off the report without repeating the job.
Cancel during the wait and verify that a late refresh cannot restart it.
These fixtures exercise Claude Code, Codex and a real stdio MCP process.
For [Antigravity](../PROBES.md#antigravity-cli), run the ACP and grouped
quota fixtures. Exercise a default client and two fallbacks. Count native
prompts and check model, effort and session on the first and resumed turns.
Test conflicting settings, disabled clients, adoption, explicit native defaults
and older records missing the model field. Restart during active work
with a new model configured. Check the active worker and failed request
against their original selection. Check idle, resumed and parked sessions
against the new setting. Never transfer a block between models.
Run the [native probes](../PROBES.md#continuity-observations) separately
when client versions change. The PTY script also exercises a wait,
a retained draft and cancellation.

## Running console turns

Run `node --test tests/console-progress.test.ts tests/console-thinking.test.ts tests/model-service.test.ts tests/web.test.ts tests/removal.test.ts`.
The first suite covers phases, the rate of changes, late reports, turns side
by side and every way a turn ends. It searches the database, the files and
the next requests for the shown thinking. The second one streams every known
credential character by character, also with invisible characters in it and
where the kept text is cut. Repeat it after a change to the credential masks.
`tests/stage-daemon.test.ts` holds an answer back behind its thinking and
follows the turn over the socket and the browser listener.
`tests/native-console.test.ts` covers the reports of the native clients.

`node --test tests/client-live.test.ts` and the Rust tests `live` and `work`
read the same cases for what a client shows. They also cover the order of the
records and the requests with a controlled clock. In
`app/tests/conversation.mjs` the case `consoleTurn` measures the block, what
stands around it and the card in every painted frame. `consoleReads` counts
the requests and checks what a new page, a failure and a deletion leave of a
turn.
`tests/browser.mjs console` follows a real daemon in two browsers.
`test_console_turn` in `tui/tests/tmux.py` does it in the terminal. It compares
the processor time with and without a block. `test_attention` checks that a
reply beside a moving block still counts as read. `test_inbox_visit` opens a
reply longer than the screen from the inbox beside a moving block and expects
one read.

## Console skills

Run `node --test tests/profiles.test.ts tests/console-skills.test.ts tests/stage-daemon.test.ts tests/fast-opt-in.test.ts`.
Inspect request counts, tool lists and the message delivered to the worker.
Validate profile removal between exchanges and parallel selections.

## Project profiles

Run `node --test tests/work-profiles.test.ts tests/codex-profiles.test.ts tests/pi-profiles.test.ts tests/native.test.ts tests/mcp.test.ts tests/removal.test.ts`.
Check the emitted native arguments, per-attempt cleanup, private work
resources and unchanged subject input. Exercise the [installed clients](../PROBES.md#project-profiles)
separately from the fixtures. Use the [delegation probes](../PROBES.md#native-mcp-delegation)
to check both paths into Pi. Run the Pi mount check on a Linux host with
Bubblewrap temporary overlays if the CI environment skips it.

For parallel work, run `node --test tests/conversation-delegation.test.ts tests/continuity.test.ts tests/agy.test.ts tests/work-profiles.test.ts tests/codex-profiles.test.ts`.
Check both switch directions, unchanged resumes, pending decisions,
discussion, compaction, quota recovery and different receiving clients.
Run the [profile probes](../PROBES.md#project-profiles) with `--parallel`
for the installed Claude Code and Codex CLI. ACP fixtures check instructions
and child updates only. Tool availability and actual overlap need separate
evidence. Never infer either from a plan.

## Subject retrieval

Run `node --test tests/topics.test.ts tests/topic-encoder.test.ts tests/topic-search.test.ts tests/semantic-routing.test.ts tests/console-hints.test.ts tests/console-places.test.ts tests/console-overview.test.ts tests/path-references.test.ts`.
These checks use the installed local table, synthetic transcripts and
scripted routing proposals. Verify old and recent subjects, repeated terms,
direct messages, adoption, explicit scope, stale results and cleanup.
Compare the description of each offered conversation with the store and
check that no directory, native ID or credential is in the request.
Include paths from a pasted report, a stack trace and an explicit project
change. Check the input sent to the worker after an inbox selection.
A passing retrieval test measures shortlist membership. A scripted proposal
can verify delivery but cannot measure a provider's interpretation.
Use the [offline scale probe](../PROBES.md#subject-retrieval) to measure
cold and warm lookups. Follow the [approval rules](../../tests/live/AGENTS.md)
for separate [topic and path checks](../PROBES.md#live-fast-model-routing)
with a live provider. `node --test tests/live-places.test.ts` runs the live cases
of the [place check](../PROBES.md#live-fast-model-routing) with a scripted model.

## Managed conversations

Run `node --test tests/{inbox,console-questions,stage-daemon,interaction,session-clients,adoption,titles,visibility,removal,deletion,deletion-http,deletion-native,archive,archive-console}.test.ts`
in a shell with brace expansion. Check terminal question delivery, pending
items, title changes, archiving, restoration and deletion in the PTY suite.
The tmux suite checks discovery in a real pane with a scripted client,
manual confirmation and delivery of a saved request after reported
closure. Verify that a second project does not redirect the request. It also
deletes conversations with the built terminal and the real daemon. The files
of the native sessions are synthetic and lie in its disposable home. In the
same way it archives and restores with `a`, reads the panel at 120 and 80
columns, checks a refusal and finds the draft again. The
[app scenario](#mobile-client) `deletion.mjs` does the same in a browser with
the scripted client, and `archive.mjs` archives and restores there.
`client-deletion`, `client-archive` and `client-stored` check the decisions
and the stored texts without a page.

`tests/deletion-fixture.ts` creates a conversation with every kind of row
and file. Add each new kind there. The deletion suite then searches the
database and the state directory for what is left and compares a second
conversation byte for byte, for a deletion from the console and from a
client. The HTTP suite covers retries, stale previews, refusals, the browser
route and the `deleted` list. The native suite uses scripted clients. It
counts the requests for each session and stops the daemon before, during and
after one. No case starts an installed client. The v0.1.6 case needs the release tag. The
process cases need Linux.

`archive` drives the timer with a clock of its own: the first week, 50 old
conversations, jumps in both directions, a long gap, a restart in the middle
and each reason to keep a conversation. It checks the commands, both snapshots
and a daemon without the console, and reads what the clients count while a
reply is in the archive. `archive-console` lets a scripted model name an
archived conversation through every tool and searches each recorded request
for its messages and path. It rolls each answer back once, repeats it after a
restart and answers it from two clients. Both suites open the state with
v0.1.6, which needs the release tag. After that version restores a conversation,
the current reader must still pass on the icon and color that v0.1.7 stored.
The daemon's fixed texts about the
archive, its question for the place of new work and their translation are in `tests/fixtures/archive.json`. The Rust
suite checks the terminal against it and `client-archive` the app.
`archive-console` and `console-places` ask each question once and compare the
daemon's lines with that list.

Run `node --test tests/{general,general-daemon,latest,directories}.test.ts`
for conversations without a project and for what the lists show. `general`
checks the place, a failed creation, two conversations at once, adoption and
the empty folder after a deletion, and opens the state with v0.1.8, which
needs the release tag. `general-daemon` does the same in a real daemon with a
scripted client, once inside a Git repository, and reads the guidance that
the client received. `latest` moves the clock past model output and a held
message and searches the console's model requests for the stored line.
`directories` lists and creates folders on both interfaces, tries both
without a sign-in and reads a directory with more than 500 folders.

Exercise a replacement during dispatch and a failed enqueue. Verify that
the original reminder and its dependent previews retire only with the
successful transaction. Check one mirrored review after a failed child,
two clients ignoring a revision and a retry across restart. The PTY
checks that a focus loss delays a foreground read and that muting and
restoring a reminder cannot grant a confirmation.
The tmux suite uses two terminals to exercise foreground reads, a hidden
window, a covering list, reconnect and restoration by the second client.
Exercise [installed client resume and deletion](../PROBES.md#local-session-capabilities)
separately. Keep the probe on disposable profiles and loopback responses.

## Architect turns

Run `node --test tests/architect-turns.test.ts tests/architect-activity.test.ts tests/architect-stall.test.ts`
and the Rust terminal suite. Check for zero writes before a quiet-step
deadline and a single readable warning through restarts and late results.
Run `node --test tests/native.test.ts tests/send-modes.test.ts tests/faults.test.ts`.
Exercise a blocked native tool, competing controls, response loss, queued
answers and restart between submission, promotion and delivery. Use a
schema 7 checkout from before send modes to change an unrelated field on
a copy with a pending answer. After a queue or interrupt request, verify
that the older writer refuses both pending and promoted state. Compare
the database bytes and all rows. Keep preflight rejection and transaction
rollback at schema 7. Run the PTY test with the rebuilt terminal.

For delegated Ctrl+X run `tests/execution-reliability.test.ts`,
`tests/execution-supervision.test.ts` and `tests/inspection.test.ts`.
Race the decision with job completion and restart. Verify the first
committed request raises the minimum writer to schema 10. Check a
schema 9 writer refuses the disposable copy without changing it.
Exercise console dispatch before and after the worker publishes a question.
Keep the notice address and any mute state. Assert zero rejected inputs.
Use a disposable schema 7 copy to check the first successful start, a
failed upgrade and a retry. Have an older writer record attempt activity
and edit an unrelated run field. Reopen twice. Check that the boundary
stays fixed, the activity excludes the matching run and an explicit
limit survives. Compare the original entries and event cursor.

Check `grouped_turns` in the Rust suite and navigate to a previous failure
in the rebuilt terminal. Exercise narrow and wide readers, late reports,
copy selection and timeout labels. For client changes also run
[the isolated native probes](../PROBES.md#native-cli-compatibility). Verify
receipt IDs, pending input, actual tool exit and the number of requests.

Run `node --test tests/subagents.test.ts tests/subagent-history.test.ts tests/subagent-order.test.ts tests/agy.test.ts tests/quota-wait.test.ts`
for native subagents. The order tests interleave two five-event traces
for each adapter and check both rows after each step. Exercise overlapping
tasks, late receipts, missing usage,
session isolation, interruption and restart. Check that the parent reply
and counts remain independent. In the Rust suite, `native_subagent` covers
both languages, the console, project readers and Activity. Rebuild before
running the PTY checks. Exercise `client_retry` and the browser fixture
with a live retry, an expired retry and a confirmed child continuation.
The v0.1.5 writer in `tests/conversation-delegation.test.ts` checks the
optional display fields across an unrelated write. For installed Claude
Code run [the loopback quota probe](../PROBES.md#native-cli-compatibility).
Use isolated live checks only with approval.

Run `node --test tests/architect-progress.test.ts` after changing the text
of public updates. It compares the shared tables of development text and
credentials with what a client draws, reads generated lines back, accepts
notes of an older worker and follows a Claude and a Codex note through the
fixture worker, the daemon and a restart.

## Execution supervision

Run `node --test tests/activity.test.ts tests/executor-activity.test.ts tests/supervision-schedule.test.ts tests/execution-supervision.test.ts`.
The first file checks record validation, clock bounds, gaps, bursts,
coalesced writes and the Pi extension without a model. The second drives
a fake `pi` through fixed and routed launches and a daemon restart, and
checks that a command executor gets no activity file. The schedule
tests use a controlled clock for the deadline rules. The supervision
tests drive a real store with a fake inspector through claims,
deferrals, restarts, stale answers and the unavailable fallback. Run
`node probes/executor-activity.ts` to confirm the installed Pi reports a
stalled request, its retry, a tool and the recovery through a loopback
provider. See the [contract](../specs/15-execution-supervision.md).

Run `node --test tests/inspection.test.ts tests/delegation-recovery.test.ts tests/delegation.test.ts tests/faults.test.ts tests/continuity.test.ts`
for client restrictions, interruption evidence, delayed receipts, process
ownership, failed launches, question addressing and resume guards. Use
`node probes/interrupted-execution.ts` with installed Pi to check a real
timeout, restart and continuation against a local provider. The native
CLI probes remain separate from offline CI.

Run [long delegated execution](../PROBES.md#long-delegated-execution)
separately to cross the former default limit. Also start a fixture
executor with a previous daemon, wait for its first write, then restart
with the new daemon. Release the executor and check the same attempt
completes with one write, one review and one unread result.

Run `node --test tests/core.test.ts tests/execution-reliability.test.ts`
for legacy and current assignment, report and status records. Run the
[terminal checks](../PROBES.md#terminal) for card updates during selection,
late activity after completion or a new attempt, and original report access
in narrow previews and pinned tabs.

## Continuous integration

[CI](../../.github/workflows/ci.yml) runs on pull requests, pushes to main,
manual dispatch and calls from the [release workflow](../../.github/workflows/release.yml).
Runtime checks types, the Cordis lifecycle and Node
coverage. Runtime checks out history and tags so the conversation
delegation test can exercise the actual `v0.1.5` writer. It checks the
switch, withheld continuation, withdrawal evidence and refusal to open
batch databases. The installer test builds the client of `v0.1.6` the same
way. A local checkout without these tags reports a skip.
Terminal runs Rust formatting, Clippy and tests, builds the debug
binary and drives it through a PTY and tmux. App installs the mobile app's
own lockfile and checks its types without Gradle. It also runs ShellCheck on
the [installer](../../install.sh) and every build script.
It [builds the browser client](#web-client) and checks the output. It then
exports the app and the component gallery for the web and runs their
[browser scenarios](#mobile-client). All suites install the daemon's
dependencies from the lockfile. None needs a model login.

For a local workflow check, use a disposable checkout containing only the
intended files. Install actionlint, Docker and act. Map ubuntu-latest to
a runner image with Node, npm, Git, Bash, jq, Python 3.11+, a C toolchain, rustup
and sudo. Run these commands from the checkout root.

```sh
actionlint .github/workflows/*.yml
act push -W .github/workflows/ci.yml --container-daemon-socket - \
  --container-options --init \
  -P "ubuntu-latest=${RUNNER_IMAGE:?Set the local runner image}"
```

The init process collects orphaned children, as on a real host. Without it a
killed helper stays a zombie, and a turn that waits for its process group is
never confirmed.
For an image built locally, add `--pull=false`. Append `--matrix suite:Runtime`,
`--matrix suite:Terminal` or `--matrix suite:App` to isolate a failure.
Check the test summary for skipped cases. A simple read-only bind can
succeed even when the container denies the private devpts, proc or temporary
overlay mounts needed by the native client. When these checks skip, run
`node --test tests/native-console.test.ts tests/inspection.test.ts tests/execution-reliability.test.ts tests/agy-quota.test.ts tests/codex-profiles.test.ts tests/pi-profiles.test.ts`
separately on a Linux host with Bubblewrap, user namespaces, temporary overlay
support and /usr/bin/node. Verify the sandbox cases ran.
Keep live inference outside CI.

### Release checks

Run `node --test tests/release.test.ts` with Git, Bash and jq. The Runtime
suite includes these cases. They execute the workflow commands with
temporary repositories and a local GitHub CLI stub. Check the stable tag
filter, version fields, main ancestry, signature results, unchanged tag
identity and preservation of Markdown headings. Test that exactly the
four archives, the APK and `SHA256SUMS` are published, both artifact IDs and
digests passed between jobs, a description that differs from the tag or the
archives, an exchanged architecture, two Pi versions, missing files, symlinks
and extra files. Check that every public address names one repository,
that a missing signing secret stops the first job, that only
the Android release step names one and that its keystore is private and gone
after a failed build. Actionlint covers the calls between workflows.
Run the [Linux distribution checks](distribution.md) on x86_64 and ARM64 hosts
with Docker. Keep the publish job free of repository and archive code.
Use `act workflow_dispatch -W .github/workflows/distribution.yml -j package`
for x86_64 or `-j arm64` for ARM64. Map `ubuntu-24.04-arm` to a native ARM64
runner image. Both jobs need Docker access and a temporary directory the
Docker host can mount at the same path. The ARM64 job checks `uname -m`
before building. A dry run checks the workflow structure only.

For a full rehearsal, use an isolated clone with a matching `origin/main`,
an annotated stable tag and an act push event with `created: true`.
Run act against `.github/workflows/release.yml` using the same runner
settings and an image with a stub `gh` on its PATH. Keep real tokens and
signing keys out of the rehearsal. Confirm that a failed check prevents
publication. Use a synthetic key for the four signing secrets. The release
must consist of the four archives, the APK and `SHA256SUMS`, and the installer
must accept that file.

Two parts need help on a local runner. The smoke test starts a container of
its own, so mount the Docker socket and set `TMPDIR` to a directory that has
the same path in the runner and on the host. If the artifact service of act
rejects the pinned upload action, replace both artifact actions with local
copies through `--local-repository`. They only have to move the files under
an ID.

Only GitHub can exercise the actual signature verification service and the
release job's scoped permissions.

## Evidence to record

- Report commands, selected cases, counts, skips, environment limitations
  and residual uncertainty. Check for leaked workers, timers, sockets and
  files. Keep logs free of personal state and credentials.
- Aim to cover every changed line, branch and function. Node coverage
  measures instrumented TypeScript under src. Inspect missing files as well
  as percentage totals. Rust, external clients and scheduling require their
  own evidence.
- For race tests control event order and check intermediate and final state.
  Wait for the state that the assertion reads. The receipt of an input comes
  before its run settles, and a generated title can change a selected row.
  For restart tests reopen persisted state and check the next observable
  action. For model tests distinguish parsing a fixture from understanding
  natural language. Report live usage only when measured.
- Keep L5 out of routine checks. A skipped sandbox or missing tmux limits the
  claim to the cases that actually ran.

### Executor routing

Run `node --test tests/delegation.test.ts tests/executor-routing.test.ts`
to check custom scopes and the [five-scope example](../guide/executor-routing.md#split-assignments-by-responsibility).
These tests supply the selected category and check candidate order,
including the loss of a preferred executor. They do not measure a model's
ability to classify a request.

Use the [Pi loopback probe](../PROBES.md#executor-routing) and both
[native MCP probes](../PROBES.md#native-mcp-delegation) with `--routed`
separately from CI. Verify the observed model, the number of requests,
revision identity and cleanup of the temporary profile. Keep automatic
health checks away from live profiles during testing.

The runtime job discovers `tests/language.test.ts` and
`tests/project-api.test.ts`. The terminal suite checks narrow Chinese
panels, unchanged message text and fallback to English after reconnect.

### Concurrent delegation

Runtime runs the graph, Git isolation, profile and recovery fixtures.
Use `node --test tests/{delegation,mcp,agy,codex-profiles,continuity}.test.ts`
to check instruction delivery, native resume, graph validation and scoped
history. Use `node --test tests/{workspace-sessions,parallel,worktrees,batch-runtime}.test.ts`
to exercise physical overlap, exclusive checks, linked repositories,
daemon restart and cleanup. Confirm separate process and checkout
identities before releasing barriers. Compare parent counts and peak
with worker events. Scripted proposals verify the runtime contract.
They cannot measure how often a live model chooses a batch. The MCP
fixture compares the system instructions and serialized tool catalog
with the previous two-category example. Its projection measures fixed
context overhead, excluding provider formatting, caching and billing.

For shared directories, check a symlink and a nested project across a
daemon restart. Query the original attempt before and after a peer starts,
then after cancellation. Verify distinct native sessions, one count per
subject and independent cancellation. A stale tool must lose its access.

On a disposable copy, open a normal batch with a schema 11 writer and
check an unrelated edit preserves serial decisions and worker peaks.
Accept a verification-only job, reopen twice and check that the same
older writer refuses schema 12 before changing storage. Inject a rollback
on both a fresh database and an existing schema 11 graph. See the
[maintenance guide](../guide/maintenance.md#database-versions-and-downgrades).

### Mobile client

Follow the [client design](client-design.md) on a narrow phone and a
wide desktop. Check the light and dark skies, title face, corner radii
and card spacing in the gallery. Inspect a conversation with a long name,
a live run and a draft in each layout. Include an engine without backdrop
blur. Check that text stays readable when it moves under the controls.
Compare folded cards, the floating project and the full reader. Check
that the names in a list start at one edge in every state. Exercise both
usage layouts with an empty limit, a failed refresh and several providers.

Run `node --test tests/client-*.test.ts` from the root. The cases drive
`client/` with a controlled clock, socket and responses, follow a real
daemon through a restart and compare the smoke test's stub with the
listener. Runtime discovers them. They need no mobile tools.

The app has its own lockfile. Run `pnpm install --frozen-lockfile` and
`pnpm typecheck` in `app/`. An Android build needs JDK 17, the SDK packages
in [the workflow](../../.github/workflows/mobile.yml) and a disposable key.

```sh
export AEOLUS_ANDROID_TEST_KEYSTORE=/absolute/test.keystore
export AEOLUS_ANDROID_TEST_KEY_ALIAS=aeolus-test
# Read these two from a private file.
export AEOLUS_ANDROID_TEST_KEYSTORE_PASSWORD AEOLUS_ANDROID_TEST_KEY_PASSWORD
app/scripts/build-android.sh /absolute/output
ANDROID_SERIAL=emulator-5580 node app/tests/emulator.mjs \
  /absolute/output/aeolus-android-test.apk /absolute/screenshots
```

Draw the components without a device through react-native-web. The gallery
shows each of them in every state. `app/tests/web.mjs` opens its export in
Chromium at phone and desktop widths and in both themes, operates the
drawers, sheets, questions and choices, and fails on any warning or violation
of the listener's content security policy. With a clock of its own it compares
a choice, a tab, a fold and a meter on their way, with and without reduced
motion. It taps, slides and presses keys on the glass bar and counts what
each of them selects. Look at the screenshots.

```sh
(cd app && EXPO_PUBLIC_AEOLUS_GALLERY=1 node_modules/.bin/expo export \
  --platform web --output-dir /absolute/gallery)
CHROME_BIN="$(command -v google-chrome)" node app/tests/web.mjs \
  /absolute/gallery /absolute/screenshots
```

The same switch builds the gallery for Android. The native
[glass](../../app/modules/aeolus-glass/AGENTS.md#verify) shows only there. Its
build says nothing about the app itself, so never install it over one.

```sh
EXPO_PUBLIC_AEOLUS_GALLERY=1 app/scripts/build-android.sh /absolute/gallery-apk
```

The screens have their own scenarios. They use an export in front of a
fixture daemon and also fail on any warning or violation. App in
[CI](#continuous-integration) runs all of them. `access.mjs` signs in like a
browser and takes the output of `pnpm build:web`. The others operate the
phone's form for an address, which only an export with
`EXPO_PUBLIC_AEOLUS_ADDRESS=1` contains.

| Scenario | Covers |
| --- | --- |
| `access.mjs` | Browser sign-in: tabs, a remembered browser, expiry, revocation, slow and refused answers, state left by the earlier page, drafts and reading places beyond a tab and an archive, what signing out erases, a browser that stores nothing and a listener without sign-in |
| `settings.mjs` | Setup, connection and settings: each failure at its field, a check that is given up, a failed edit, the three appearances, a lost revocation and the daemon's checks after a reconnect |
| `activity.mjs` | Activity, run details, history and usage: late and lost answers, changes to a delegated job, work that fades in and out of the panel, clocks without a snapshot, the usage bars in every painted frame while the first answer arrives, each usage check while they are visible, hidden or offline, the height of the usage on a phone, and its layout in two browsers, offline and with an older daemon |
| `conversation.mjs` | Conversations and the composer: a line of text through every painted frame while messages arrive, grow, fold and page in, both edges of a running card while its updates, tools, subagents and jobs change, the block of a running console turn and its requests, a pressed row while the size of the content is reported late, the reader's line and the end while a font arrives late and at every width of a series, the reader's place while all turns fold, the place, the line and the count of what is new after a reload and at another width, the beginning of a long reply that arrives, read receipts, what fades in and what does not, older messages that come by themselves in a long, a short and a folded conversation, touch targets for short send labels, sends and drafts. A third argument names the cases to run |
| `sending.mjs` | A message on its way: the answer and the snapshot in both orders for each kind of message, with every painted frame at the end and further up, typing while the daemon is slow, a refusal, a lost answer with a reload, two messages in a row, a message to a turn that has not begun with a connection or a page that comes back, its words in both languages and in large text, the way into the full view, two tabs, a deletion meanwhile, an archive that is undone here or on another device, and a press by a reader who stays at a line at every width. A third argument names the cases to run. `pictures` runs only by its name |
| `projects.mjs` | The projects as a drawer and as a view of a phone, a new conversation in a typed, chosen and new folder and in General, the inbox, questions, conversation settings, the actions and search: lost, late and refused answers, the keyboard, names, touch sizes and overflow at every screenshot, and every painted frame while a sheet changes its height or replaces another. A third argument names the views to run |
| `list.mjs` | The project list with an invented snapshot, which the scenario changes itself: the groups and their order, equal names, both lines of a row in two languages at four widths, what a folded project shows and what a device remembers, an older daemon, a row and a project that move while the reader and the focus stay, the menu of a row by a mouse, keys and a finger that stays or scrolls, also for results of the search and in Activity, a conversation that changes or goes while its menu is open, a name that is lost, saved, given back and changed elsewhere, a new conversation from a heading and a menu with its places and folders at four widths, and the rows that a list of 200 conversations draws. A third argument names the cases to run |
| `float.mjs` | A project above the console at four widths: each press that opens it, each way to close it with the place and the focus of the console, older messages below a finger, the way into the full view in every painted frame, sending and stopping, read receipts, what the console below draws and asks for, how soon it is seen to close, its flight out of the pressed row and back, spinners without a script, a deletion, sheets above it, names and overflow. A third argument names the cases to run |
| `deletion.mjs` | Deleting a conversation from the actions and the settings on two devices: both lists, the checkbox, blocked, changed, offline and lost, one request ID across a new process, the return to the console, what each device stores afterwards and an older daemon. A third argument names the views to run |
| `archive.mjs` | Archiving from the actions and the settings, undoing it, the group in the panel, the sheet and the search on two devices: a draft across both, a reader who is still scrolling, what the title and the button count, refused, offline and lost, restored or deleted elsewhere while the sheet is open, the same with a conversation that floats above the console, the place of the message with **Undo**, the order in which its sheets close, both questions of the console in English and Chinese with long titles and paths, and an older daemon. A third argument names the views to run |
| `keys.mjs` | The keys of a browser: a step to each message, back through every page and while a key is held, folded turns, the console and a project above it, sheets, questions and drawers, the list of projects with rows that go and what a row opens, the field, the keys and the tips of the composer with messages on their way, a selection, an input method and another layout, the switch before and after signing out, a phone without a keyboard, names, the tab key and read receipts. A third argument names the cases to run |
| `navigation.mjs` | The header, the way back, the browser's history and addresses, also a former one, the place in a text after a return, every painted frame while a drawer closes and the next place appears, the number of things that wait on the button, in the titles and in the icons of three tabs, and on a phone the bar with its views, the return to the view that something was opened from, what counts as read behind and below the bar, projects that always float and the composer with its way back. A third argument names the cases to run |

```sh
(cd app && EXPO_PUBLIC_AEOLUS_ADDRESS=1 node_modules/.bin/expo export \
  --platform web --output-dir /absolute/app)
CHROME_BIN="$(command -v google-chrome)" node app/tests/settings.mjs \
  /absolute/app /absolute/screenshots
```

A listener without sign-in needs an address of a `tailscale0` interface. Add
that case in a network namespace of its own, never on a real tailnet.

```sh
AEOLUS_TEST_TAILNET=100.64.0.1 unshare --user --map-root-user --net sh -c '
  ip link set lo up &&
  ip link add tailscale0 type dummy &&
  ip address add 100.64.0.1/10 dev tailscale0 &&
  ip link set tailscale0 up &&
  exec node app/tests/settings.mjs /absolute/app /absolute/screenshots'
```

Wait for focus before injecting keys on an emulator. Send long inputs in
short groups and check the address and port before connecting. Keep the token
masked and check only the length of the entry before the daemon verifies it.
Never print the token on a failed check.
For soft keyboard input, find the key in the current window with the
intended editor focused. Check each letter before pressing the next one.
For a new conversation use a missing directory under the fixture home. Check
the whole path again after typing the message and before each submission.
A truncated path could name a real directory. Verify that the daemon
created no project after the refusals.

The connection scenario runs its proxy and its Fast fixture in the same
process as the driver. Read the Android accessibility tree asynchronously
while waiting for a response. Otherwise a slow screen dump can hold up the
very request that the check is waiting for.

The emulator scenario installs the release build and starts a fixture
daemon. It checks rejected addresses and tokens, a message from another
client, one recorded send, the way back with the button in the bar and with
the system's, the composer that Write opens with its keyboard, its cursor after
a return and the keys of an attached keyboard while it is closed, a search typed
on the keyboard, a form with a refused field, a new
process, a message that got lost and one whose answer did, an unreachable daemon,
a daemon restart, the background and the request headers. It fails if the view
hierarchy names a web view. Look at the screenshots. It cannot check a phone's
Tailscale connection.

`app/tests/conversation-emulator.mjs` takes the same arguments. It repeats
the conversation scenario with the native scroll view, the keyboard, the back
action, larger text and the dark mode. It returns to a line after the process
has ended and stays at it when the phone turns. On a phone at least 800
points wide in landscape, `turning` also presses a control in the docked
project list. The browser's `docking` case crosses both panel thresholds
with open and closed drawers. The `swiping` case requires that a
swipe opens nothing on a phone, also above a table. The `writing` case opens
Write, reopens a draft beside Send and follows one numbered line as the
keyboard opens and closes. The `sending` case holds a message back and requires
an empty field, an open keyboard, one visible status and a separate label for
screen readers. Measure the gap to the previous reply with both edges in view
so the keyboard cannot hide the reference point. The `floating` case opens a
project above the console, presses two keys on the software keyboard, lets a
draft grow above it and closes the project with the back action and a swipe.
The `paging` case drags and flings over the beginning of a page
and compares how far the text moves with the finger.
The `holding` case keeps a finger on a conversation of the project list. It
requires the menu without the conversation, nothing after a scroll that rests
on a row, and the back action closing only the menu. It then delegates,
renames, archives and begins a new conversation from there, also in a folder
that it finds in the folder browser. While the daemon has not answered yet, the
new name keeps the focus, and no keyboard stays after the sheet.
The `license` case opens About, checks the start of the served license and
scrolls to its last paragraph. Inspect both screenshots. The `liveReading` case
in both conversation scripts holds a native client open after its public reply.
Check one acknowledgement before exit and the same read entry afterwards. The
browser case also checks a folded turn and a second connected reader.

Run `linkedReading` by itself for all three clients on one fixture daemon.
It needs tmux, Chromium, the debug TUI, the web export and an Android
emulator reserved for tests. Like the other emulator checks, it reinstalls
the test APK. Run from the checkout root.

```sh
pnpm build:web
cargo build --locked --manifest-path tui/Cargo.toml
ANDROID_SERIAL=emulator-5580 CHROME_BIN="$(command -v google-chrome)" \
  node app/tests/conversation-emulator.mjs \
  /absolute/output/aeolus-android-test.apk /absolute/screenshots linkedReading
```

The terminal reads a running reply while the other clients keep it folded
or covered. Each client then reads a separate settled reply. Check the
other two counters or inboxes after each read, the writes from each HTTP
client and the empty inbox after restart. This check runs outside CI.

`app/tests/smoke.mjs` needs no daemon. It sets up an installed app with
[Maestro](https://docs.maestro.dev/), sends a message and starts the app
again, against `app/tests/stub.mjs` on an address that the device can reach.
Run it by hand. No workflow starts the app.

The iOS code is untested. No suite or workflow builds or runs it, so a green
result says nothing about iOS. See the [release guide](mobile-release.md#ios).

| Change | Check |
| --- | --- |
| `client/` | `node --test tests/client-*.test.ts tests/browser-*.test.ts`, the [browser suite](#web-client) and the App suite |
| `app/public/`, the app's configuration or `scripts/build-web.sh` | `node app/tests/build.mjs` and the [distribution job](distribution.md) |
| When and how a checkout builds the browser client | `node --test tests/web-build.test.ts tests/web-client.test.ts` |
| `app/` types, scripts or lockfile | The App suite in [CI](#continuous-integration) |
| A screen of the app | Its browser scenario above |
| Where a press in the app leads, or what floats above the console | `node --test tests/client-trail.test.ts tests/client-card.test.ts tests/client-transcript.test.ts` and `app/tests/float.mjs` |
| Conversation or composer in the app | Also `node --test tests/client-places.test.ts` and `app/tests/conversation-emulator.mjs` |
| Sending, drafts or how a message is confirmed | `node --test tests/client-draft.test.ts tests/client-pending.test.ts tests/client-commands.test.ts tests/client-connection.test.ts tests/web-receipts.test.ts`, `app/tests/sending.mjs` and `app/tests/access.mjs` |
| Android screens, network or storage | `app/tests/emulator.mjs` with a release build |
| The native glass | `node --test tests/client-glass.test.ts` and [its own checks](../../app/modules/aeolus-glass/AGENTS.md#verify) with the gallery on Android 9, 12, 13 and 15 |
| Native configuration or Expo versions | A [`test/mobile-*` build](mobile-release.md#run-a-test-build) and `app/tests/emulator.mjs` |
| Signing, artifacts or publication | `node --test tests/release.test.ts` and actionlint |

### Web client

The browser client is a build of `app/`. `tests/web-client.test.ts` needs none.
It runs a daemon from a copy of the sources without a build, with one and with
an outdated one. It checks the instructions, content types, cache headers, the
content security policy, paths outside the build and the reported state. The
other Node tests pass in a checkout with or without `web/`.

`tests/web-build.test.ts` runs `scripts/build-web.sh` and the helper of the
command line in a temporary checkout with a stub for pnpm and Expo. It needs
Bash, `flock` and no network, and never touches `web/` in this checkout. It
counts the builds for each kind of change and for several starts at once. It
kills or stops a build in each phase, also between the two renames, changes
the sources meanwhile and breaks the export. The earlier client must stay the
same byte for byte. Without `setpriv` it reports that it could not check the
tools of a killed script.

`tests/daemon-start.test.ts` and `tests/web-command.test.ts` start the command
line from the copy in `tests/web-checkout.ts`. Its build script is a stub that
a test can hold or let fail, so neither suite downloads anything. They compare
bytes over HTTP before and after a restart, look for a second daemon in
`/proc` and put other services at the address. The wait for a build that
outlasts the health check takes real time.

Check the build itself with pnpm, the daemon's dependencies and an empty
directory. The script builds into it and checks that the output is complete,
names no local path, contains no development screen and that every bundled
package has a license text. App in [CI](#continuous-integration) runs it.

```sh
node app/tests/build.mjs "$(mktemp -d)"
```

Runtime discovers the browser model, catalog and HTTP transport tests.
The [HTTP checks](../../tests/web.test.ts) compare plain, compressed and
compact responses for the same revision. Wait for automatic naming to
settle before comparing them. A failed title request also advances the
event sequence after the run completes.
The `tests/client-*.test.ts` files check the decisions of the
[shared modules](../../client/AGENTS.md) without a page: rows and their
order, both languages, exact requests, replaced attempts, lost responses
and snapshots from an older daemon.
`tests/client-connection.test.ts` drives the connection like a browser tab
beside the app. `app/tests/access.mjs` repeats a hidden tab, a redirect, a
malformed reply and a timeout in Chromium. The
[access scenarios](../../tests/browser-access.mjs) open the page of the
listener itself. They sign in with the keyboard, count one snapshot, fail on
any console message, also about the content policy, and follow the cookie of a
remembered browser until a copy of its profile is refused.
The browser script checks native child rows at phone and desktop widths.
It also runs [workspace scenarios](../../tests/browser-workspace.mjs) for
both themes, the width of each panel, hiding a panel and its movement, drawers,
the search, the settings, the usage sheet and attempt replacement. They follow
the keyboard focus through all of it, also with a project that changes its
group.
The [reading scenarios](../../tests/browser-reading.mjs) scroll a reply
several screens long at both widths with native frames, jump with End,
select text, open the reply from the inbox and lose a receipt.
The [thread scenarios](../../tests/browser-thread.mjs) write, read and answer
with a mouse, a keyboard and a touch screen. They replace a run or a question
below the pointer and compare every request, press each key of the composer,
drag across a folded message, turn the wheel while the list moves to its end
and keep a selection far back in a long history.
The [activity scenarios](../../tests/browser-progress.mjs) play the daemon
and hold each answer back. They restore three unfinished helpers, resume two
and check that the third stays outside current counts until the same slot
resumes. Captions expire to the millisecond on a stopped clock. Activity
answers arrive out of order, late, for another run or not at all, and every
request is counted. Replacing the attempt retires its open detail view.
[Conversation scenarios](../../tests/browser-conversation.mjs) operate the
delegation switch against a separate fixture daemon at both widths and in
both themes. They lose a response and count one stored change, let a second
client win, restart under the open dialog and hide the entry from an older
daemon. The state machine behind it runs in `tests/browser-delegation.test.ts`.
The [project scenarios](../../tests/browser-projects.mjs) follow live counters,
tool calls and public milestones of real workers through the daemon stream.
They compare worker counts, limits and resource
owners, amend a dependency, reconnect and cancel only the selected job
with a sibling still running. With
the locked development dependencies and Chrome or Chromium installed, run
`pnpm build:web`, then `CHROME_BIN="$(command -v google-chrome)" node tests/browser.mjs`.
Name scenarios such as `reading activity` after it to run only those.
CI uses the runner's stable Chrome. A headless build of Chromium has no gesture
that goes back and reports less about a page, so repeat a failure and the final
run of both browser suites with stable Chrome. The script starts a disposable daemon, exercises
the desktop and phone layouts against a fixture architect, answers a
multi-select question, checks Markdown isolation, restarts with a draft,
compares the license to the source file and switches language and theme.
Set `AEOLUS_SCREENSHOTS` to an existing temporary directory for screenshots.
No credentials or live inference are required.
