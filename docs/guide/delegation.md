# Delegating project work

By default, the architect can carry out a request directly. Add assignments
when you want a particular executor to handle a category of work. The
architect supplies the task and reviews the resulting report.

> [!IMPORTANT]
> Assignments are prompt instructions. Even when delegation is required,
> the architect retains its native tool permissions. Only configure commands
> you trust to run with your account's permissions.

Use [executor accounts](executor-routing.md) to collect independent usage
from a built-in reader or a trusted local program. See the
[Copilot setup](executor-routing.md#github-copilot) for a private Pi login.

Choose the program that does the work with an alias. It can be
[Pi](#use-pi-coding-agent), [Codex CLI](#use-codex-cli) or
[a command of your own](#register-a-command).

## Use Pi Coding Agent

Pi is optional. The integration has been tested with Pi 1.9.1. Use
`aeolus pi status` to list system and managed installations and configured
aliases. This command runs no discovered program. To check a trusted
executable, run `aeolus pi check /absolute/path/to/pi`. It reads the
version and required command options in an empty temporary home with
startup networking disabled. Installation, setup, compatibility and local
auth checks allow up to 15 seconds per offline Pi command for a cold start.
The compatibility check cannot certify login or model access.
Both commands accept `--json`.

An alias with just the adapter keeps using `pi` on the daemon's `PATH`.
To select a particular installation, give that alias an absolute
`runtime` path. The same selection applies to direct launches, shared
MCP views and explicit recovery probes. Point at a versioned executable,
not a moving link. Replacing the pinned executable invalidates its queued
work and revisions. Review outstanding work before changing it. An older
daemon rejects the additional field. Keep the original configuration to
restore it after the pinned jobs have settled.

```json
{
  "executors": {
    "worker-a": { "adapter": "pi" },
    "worker-b": { "adapter": "pi", "runtime": "/opt/pi/bin/pi" }
  }
}
```

After [setup](setup.md) you can use the selected runtime directly.
Use only trusted clients, including any wrappers and profile extensions.

```sh
aeolus pi login worker-a
aeolus pi auth worker-a
```

For device login add `--no-browser`. For key-based providers use
`--api-key` and enter the key at Pi's prompt. Never pass a key as an
argument. For `aeolus pi auth ALIAS [--json]` the native check runs
with `--no-refresh`. A `ready` result only describes local credential
resolution. It cannot establish provider access, freshness or quota.
The wrapper requires an owned private profile and Pi's auth subcommands.

To configure a system Pi manually, use its own Pi agent directory for
each alias. Use the same state
root as the daemon. Replace `PROVIDER` and `MODEL_ID` with the identifiers
for your provider.

```sh
agent="${AEOLUS_HOME:-$HOME/.local/state/aeolus}/executors/pi/worker-a"
mkdir -p -m 700 "$agent"
pi --agent-dir "$agent" auth login PROVIDER
pi --agent-dir "$agent" --list-models
```

Set the following fields in that directory's `settings.json`.

```json
{
  "defaultProvider": "PROVIDER",
  "defaultModel": "MODEL_ID"
}
```

For a custom endpoint, define the provider and its models in Pi's
`models.json` in the same directory. Pi manages credentials in `auth.json`.
Keep credential files private (mode 0600). Only the native Pi client
handles login credentials. Fixed assignments require both settings. [Routed assignments](executor-routing.md#route-an-assignment)
use the private provider and an exact configured model ID. Neither uses
console model roles. Changing the selected provider, model or
contents of `models.json` invalidates a pending execution or revision.
Then [assign a category](#assign-a-category).

Pi jobs use the service's response allowance. On supported APIs Aeolus
omits optional output token limits, including Pi's implicit default for
custom models. Where a count is required, such as Anthropic Messages,
Pi supplies the model maximum subject to the remaining context. Other
protocols retain their native limits. Servers can still truncate a response.
Account budgets, context windows and short service probes remain in force.

The adapter sets both `--agent-dir` and `--session-dir`. It loads the
[shared work profile](profiles.md#pi-coding-agent) and project rules,
skills and extensions. Review project extensions before delegating.
The executor runs in the subject's checkout. The private directory separates
configuration and history but does not sandbox file or command access.
A child remains part of its parent subject. Its private transcript does
not appear in the normal Pi session picker or console model history.

The delegation tool shows whether the current parent has an eligible
executor category. Continuing an architect conversation after cancelling a
parent starts a new run. Inspect existing changes and assign the remaining
work in a fresh executor session. An ineligible resume request leaves the
tool available for correction in the same turn. When the architect ends
without correcting an unavailable session proposal, one automatic review
can inspect existing effects and issue a fresh, self-contained assignment.
The daemon never replays the rejected task. Uncertain work, a real question,
a second rejection or a cancelled parent cannot trigger this retry. Aeolus never silently
substitutes a new session.

A fresh task gets a new session. For a revision, the architect can request
`resume: true` for the most recent completed child in the same parent run
and category. A [reviewed interruption](#recover-interrupted-work) can also
qualify. The executor configuration must still match. A failed resume
does not silently start over. Keep private session files for as
long as you need to resume or inspect them.

## Use Codex CLI

Codex CLI can carry out assignments as well as act as the
[architect](configuration.md#configure-the-architect). The two roles share
nothing but the installed `codex` command. The integration was checked with
Codex CLI 0.180.0. Add an alias to `config.json`.

```json
{
  "executors": {
    "worker-a": { "adapter": "codex" },
    "worker-b": { "adapter": "codex", "home": "~/.codex-worker" }
  }
}
```

`home` is the Codex home of this alias, the directory with its `config.toml`
and `auth.json`. It is an absolute path or starts with `~/`. Without it the
alias uses `$AEOLUS_HOME/executors/codex/worker-a`. A `CODEX_HOME` in the
environment of the daemon has no effect. The home and its login must belong to
you, nobody else may write to the home, and `auth.json` needs mode 0600.

Sign in from a terminal, then look at the result.

```sh
aeolus codex login worker-a
aeolus codex status worker-a
```

The command runs the native login for the home of this alias and creates the
home if needed. Add `--no-browser` to confirm on another device or `--api-key`
to type a key that nobody can see. The status is `logged_in`, `not_logged_in`
or, for a provider that needs no login, `not_required`. It says nothing about
access to a model or remaining quota. Add `--json` for scripts.

Put the model, the provider and other native settings in `config.toml`. This
example uses a provider of your own.

```toml
model = "MODEL_ID"
model_provider = "PROVIDER"

[model_providers.PROVIDER]
name = "PROVIDER"
base_url = "https://example.org/v1"
wire_api = "responses"
requires_openai_auth = true
```

[Routed assignments](executor-routing.md#route-an-assignment) name an exact
model ID and can set its [effort](executor-routing.md#executor-reasoning-effort).
A fixed assignment uses the model in `config.toml`. Changing this file
invalidates a pending job or revision. Then [assign a category](#assign-a-category).

> [!WARNING]
> Codex runs assignments with `danger-full-access` and approval policy `never`.
> It can run commands and change files with your account's permissions.

Aeolus reads your home and never writes to it, except that Codex renews the
login there. Each task session has a private directory of its own below
`$AEOLUS_HOME/executors/codex/ALIAS/sessions`, with a copy of your settings
and a link to the login. Codex keeps the conversation, its history and its
trust decisions there. A revision continues the same conversation. If its
directory is missing, the job fails instead of starting over. Deleting the
project conversation removes the directory. Your home and login stay.

The copy leaves out personal MCP servers, plugins, connected apps, skills,
hooks, memories and notification programs. Codex gets the
[shared work profile](profiles.md#codex-cli-as-an-executor) and the project's
own instructions instead. It does not start agents of its own.

For a provider of your own, Codex repeats a failed request on two levels and
reports only one of them. Aeolus sets `request_max_retries` to 0 unless your
settings name a number. An unavailable service then ends a job after about half
a minute, and Aeolus knows that no request was accepted. `stream_max_retries`
stays as it is.

A platform that uses a ChatGPT subscription shows its remaining windows in the
[usage view](executor-routing.md#inspect-usage) without further settings. For
any other login add an [account reader](executor-routing.md#read-an-account).
Without one the view shows only the health of the platform. Architects and
executors that sign in to the same subscription share its allowance. Sign in
once for each home. Never copy `auth.json`, because renewing one copy can
invalidate the other.

## Register a command

Add the following top-level `executors` field to your
[configuration file](configuration.md). Keep any existing model and
architect settings. Replace the placeholder with an absolute executable
path. Put individual command arguments in `args`.

```json
{
  "executors": {
    "worker-a": {
      "command": "/absolute/path/to/tool",
      "args": []
    }
  }
}
```

The command runs in the subject directory and manages its own configuration.
Aeolus passes no work profile to external commands. A command must stay in the foreground,
read the task from stdin, write a nonempty report to stdout, and exit
successfully. Put the verification results near the end of the report.
See the [executor protocol](../specs/08-orchestration.md#executor-protocol)
for output limits.

## Assign a category

Create `delegation.yaml` beside `config.json`. The category below directs
source changes to the registered alias.

```yaml
requireDelegation: false
assignments:
  code:
    scope: Implement source changes and run the relevant tests
    executor: worker-a
```

With this policy, the architect may handle small, low-risk changes directly.
With active assignments, parallel work goes to Aeolus executors. The
architect is instructed to keep native subagents out of this path.
An explicit request to delegate still applies. Set `requireDelegation` to
`true` to instruct the architect to delegate even minor execution work.
That setting requires at least one assignment.

For a new turn Aeolus checks each executable and each private Pi or Codex
profile locally. An optional category is omitted if none of its executors
is usable. With no assignments the architect can do the work directly and
use its native subagents at their default effort where supported. When a
required category is unavailable the turn stops before launching the
architect. Run `aeolus doctor` and repair the listed prerequisite. The
per-conversation switch below can override the policy explicitly.
Local checks cannot confirm an account login or predict remaining quota.

To choose by model across platforms, see [executor routing](executor-routing.md#route-an-assignment).
For separate coding, test, verification and documentation preferences, see
[the five-scope example](executor-routing.md#split-assignments-by-responsibility).

## Turn delegation off for one conversation

A conversation can stop delegating while `delegation.yaml` stays as it is.
Open **Conversation settings** in the [terminal](terminal.md#configure-a-conversation)
with `c`, or in the [browser](web.md#configure-a-conversation) from the
project header. The menu of the conversation in the project list has the switch
too. To use the API, send `POST /v1/subjects/<id>/configure` with
`{"requestId":"...","delegation":"off"}`, and `"inherit"` to follow the
policy again. See the [local API](../specs/07-event-delivery.md#conversation-settings).

The switch controls Aeolus executor jobs. It overrides
`requireDelegation: true` for this conversation only. The architect keeps
the design, integration, review and final checks. For independent tasks
the switch itself requests parallel work with the client's native
subagents. You do not need to repeat that request in chat. The architect
is asked to start independent tasks together, even when each is quick,
review each result as it arrives and start newly unblocked work. It leaves
the model and reasoning effort at the client's defaults. It can handle a
single indivisible task directly or work alone when the tool is unavailable.
Project rules and explicit user restrictions still apply.

Native subagents use the client's own permissions and quota. They do not
create Aeolus jobs, reserve worker slots or receive separate Aeolus
worktrees. A shared device check can wait until the edits are ready.
Conflicting writes stay serial unless the architect can isolate them.
The model judges independence. Aeolus does not infer task counts from
message text or guarantee a particular number of concurrent agents.
Tell the architect explicitly if you also want it to work alone.

The current setting applies on the next launch or resume, including after
a restart or an architect handoff. An active process keeps its original
native tools. Aeolus still checks new executor requests against the latest
switch. Switching paths does not cancel or restart existing helpers.
A new request does not reopen an earlier proposal with missing results.
The architect needs a continuation from you or Aeolus to take it over.

- Claude Code removes native launch, workflow and messaging tools when
  assignments are active. The compact hook restates the current path.
- Codex CLI disables agents when assignments are active and requests its
  collaboration tools when you turn assignments off. This requires a client
  supporting the corresponding options. A resumed thread receives the
  current guidance before the next message.
- Antigravity receives the current instructions on each ACP session start
  or resume. The adapter cannot enforce native tool removal there. Child
  event reporting remains available regardless of the switch.

With Claude Code, a reply while native background work continues can
be an interim update. You can add context to the same turn. An interrupt
(`Ctrl+X`) asks the client to stop its current work, which can include
background subagents, before sending your correction. Queue the next
turn with `Ctrl+E` to let the current checks and review finish.

If the client exits after an interim reply with no final review, Aeolus
can ask the architect once in the same run to verify existing results
and continue only missing work. A second interruption requires your
guidance. Cancellation, unconfirmed delivery and unresolved processes
prevent automatic review.

After a quota interruption the architect checks which work finished,
including commands that may still run remotely. In the original native
session it can ask an unfinished subagent to continue if the current
setting permits native work. Claude Code uses
`SendMessage` with the original agent ID when available. A new client
or a different architect receives the work evidence Aeolus recorded.
It may have to inspect partial results or finish a missing step itself.
An interrupted command has no automatic replay guarantee.

You can turn delegation off at any moment, including while the architect
is working or jobs are delegated. The conversation keeps going without
your help:

- An architect step that is already running keeps its tools, but an
  assignment it tries from then on is declined with the updated guidance.
  A previously staged assignment starts no job. Aeolus continues the
  same run with the new instructions.
- Jobs that never started, such as jobs waiting for a free slot, are
  withdrawn. Their result reads "Withdrawn before it started". Nothing ran
  for them, and the architect takes responsibility for that work.
- Jobs that are already running finish normally. The architect reviews
  those results first, then takes over withdrawn tasks in dependency
  order. It confirms each task separately with evidence. A failed or
  unconfirmed prerequisite blocks its dependents. Independent work continues.
- The switch receipt records how many jobs were in progress or withdrawn
  when you changed the setting. The live card counts jobs still running.
  It distinguishes pending work, an executor review and the architect
  resuming work. An aggregate handback alone does not mean a review is open.

Turning delegation back
on does not restart withdrawn jobs. The architect can delegate again from
its next step. A continuation that has not started yet is told that
delegation is available again and may propose its assignment again. The
setting survives a daemon restart.

## What the architect checks

Before handing off work, the architect reads the relevant design documents,
locates the implementation and tests, and checks the project instructions
down to each affected directory. This applies even with `requireDelegation`
enabled. If the scope is unclear, the architect investigates further or
asks you for a decision.

For example, a request to fix an invoice total might lead to this assignment.

> In the billing subsystem, update `sumLines` in `src/billing/totals.ts`.
> Preserve an explicit zero quantity and default only missing quantities
> to one. Keep rounding in the existing money helper. Leave the display
> code unchanged. Cover both cases in `tests/billing/totals.test.ts` and
> run the billing tests.

Specify the distinction a test must catch. For the invoice example,
an item with quantity zero contributes nothing, while an item with no
quantity counts once. Testing only a quantity of one would miss a bug
that treats zero as missing. Ask the executor to check both cases and
report which checks ran, failed or were skipped.

The architect reviews the diff and verifies that the assertions distinguish
these outcomes. It can request a revision for missing evidence. The
executor still follows the project's own instructions. See
[assignment responsibilities](../specs/06-execution-policy.md#assignment-responsibilities).

## Review one outcome at a time

The architect owns cross-module contracts, failure modes, sequencing and
acceptance. Keep each implementation with its targeted regression tests.
Give the executor a stopping point, deferred work and reusable build and
test evidence. Select the configured high-risk scope for lifecycle or
concurrency changes, even for small diffs. Check changed consumers. Repeat
a full suite only at integration or when risk or a binding rule demands it.

Pi adds a private corrective hint on the next tool turn after a repeated
failure or large rewrite. It never starts another turn for this. The
architect receives a boolean advisory on review, with no tool arguments.
Check the first error and actual effects before revising the assignment.
Narrow fault injection to the risk in question and restore changes first.

## Delegate independent work

At each assignment the architect identifies independent outcomes, shared
writes and prerequisites. The current tools supersede single-task wording
from earlier turns. One proposal may contain multiple jobs. A serial
`delegate` call records `serialReason` as `single_outcome`, `dependency`,
`shared_state`, `isolation_unavailable`, `user_requested` or `revision`.
A resumed correction defaults to `revision`. These are the architect's
stated constraints. After three consecutive serial assignments on a run,
the tools ask the architect to reassess parallel work. The reminder never
halts the run or forces unrelated work into a batch.

For a project containing several checkouts, `inspect_workspace` can
identify clean development branches and distinguish dirty, detached
and protected checkouts. The list is partial. Filter a large list with
`keyword` or check a known relative path directly if needed. Choose an
authorized target and pass its relative path as `repository` in the
batch. If it can no longer provide an isolated checkout, Aeolus returns
the proposal for review and keeps the enclosing project untouched.
Aeolus never switches the source checkout or discards edits to make
isolation possible.

The architect may use `delegate_batch` to propose up to 12 jobs at once.
Each has a short name, category and a distinct task. Put common
constraints or evidence in the optional `shared` field once (up to 2,048
UTF-16 code units). Aeolus appends it to each worker's assignment before
staging. Each expanded task must fit 32,000 units. The batch limit of
64,000 counts each whitespace run within a task once. Prefer a symbol,
a stable revision and focused checks over copying files or entire reports
into the proposal.

Use `after` for prerequisites in the same proposal. For example, two
independent consumer changes can both depend on a reviewed interface.
List the same name under `resources` for every job needing exclusive access to
a physical device or shared build directory. These names are coordination
claims. They cannot detect unreported access by arbitrary shell commands.

If only an integrated check uses a shared output, keep that claim on the
check. For example, jobs `parser` and `renderer` can edit and run private
tests concurrently. A third job can set `verificationOnly: true`,
`after: [parser, renderer]` and `resources: [test-rig]`. It waits for both
reviews and tests their integrated revision. Other jobs needing the rig
wait while the check runs. A private check can run without a claim.

Verification jobs report their revision and results without editing or
committing source. Aeolus refuses a changed verification tip in a managed
checkout. In a plain workspace the conversation serializes its own jobs.
Other conversations can edit the same files. The architect must still
review the result. The tool does not sandbox arbitrary commands.

Each return requires an explicit review. Check the actual files, diff and
test results before accepting. If an output is missing, request a focused
revision in the existing checkout. An empty report or a process exit
cannot release dependent jobs. During takeover, finish the review without
adding assignments.

Optional settings in `delegation.yaml` limit simultaneous executors.
Each value defaults to three and accepts an integer from 1 to 32.

```yaml
concurrency:
  global: 6
  project: 3
  account: 2
```

Serial and batch assignments draw from the same limits. A running or
unresolved worker counts across projects, including during cancellation.
The project limit covers overlapping project roots. When both tasks
have an account mapping, compare accounts. Otherwise compare executor
aliases. Budget, account health, exclusive resources and workspace checks
can reduce concurrency further. The lower of the captured and current
limits applies on restart. Existing workers finish normally.
A waiting task starts automatically once it can be admitted.
The [orchestration contract](../specs/08-orchestration.md#batch-handoff)
describes review, revisions and cancellation.

## Follow a handoff

Restart the daemon after changing executor settings. In the console,
send the project path and a task in the configured category. Use `Space f`
to follow the handoff or `./bin/aeolus status` to inspect the parent and
child runs.

A staged proposal reserves an ID. Only the daemon can accept it after
the architect exits. Check the child status for actual execution. A queued
job can still be waiting for capacity. If the architect leaves a rejected
proposal uncorrected, the project asks for guidance.

The parent yields the workspace while the child runs. A successful child
returns a report for review. With [executor routing](executor-routing.md),
an unavailable target can wait for capacity without holding the workspace.
If an assignment is missing or the architect repeats a task, check
`Space n` for a question.
Inspect any changes before retrying.

Assignments are captured per run. Editing the YAML does not replace a
policy already attached to a run. Aeolus writes the generated instructions
under `$AEOLUS_HOME/instructions/<run-id>/` and leaves project instruction
files unchanged. See [execution policy](../specs/06-execution-policy.md)
for the fixed instructions and assignment validation rules.

## Check project instructions

Pi receives the project instructions through its working directory at startup.
Before composing changes it can call `aeolus_instructions` with up to 32 planned
file paths, including new files. This lists outstanding nested instructions.
Pi can batch independent native `read` calls and must wait for their results
before writing. Discovery and shell commands do not register reads. Native
`write` and `edit` recheck revisions, including after context compaction.
The same guidance applies to shell changes, but the extension cannot enforce
it inside arbitrary shell commands.

## Choose checks

After each return or interruption, the architect checks the current work
and chooses one independently reviewable outcome. For example, if a broken
test fixture blocks two pending features, repair the fixture and run its
focused checks first. Review the result before assigning behavior changes.
Keep changes that must ship together in one assignment with their tests.

Each assignment identifies where to stop, which evidence to return and what
to leave for later. Check direct consumers of a shared contract in the same
assignment. Expanding test coverage does not authorize new consumer features.
After integrated review, group outstanding release checks in one verification
assignment when the configured scopes allow it.

Architects plan verification by risk. Documentation changes can use link
and example checks. A local fix needs focused tests and a change spanning
components needs integration checks. Shared contracts and lifecycle
changes may require wider coverage. Reserve full regression for final
acceptance unless risk, project instructions or the user require it earlier.

Pi and Codex receive verification guidance on assignment and revision. Review the
tested changes, build configuration, counts and failures before repeating
work. A successful build or a run selecting zero tests leaves a gap.
Custom commands receive their assignment on standard input and remain
responsible for their own checks.

When using `aeolus_check`, Pi can record a verification level
(`documentation`, `focused`, `integration`, `risk` or `full`),
configuration and environment identity. Label each command by its coverage.
A documentation check covers prose, links or examples. A focused check can
cover one module. Testing a public contract with its consumers is integration,
even in a single command. Use risk for fault injection or lifecycle checks,
and full for a complete regression suite. Include the target, toolchain
and remote source digest when relevant. Never include secrets.
With `compareOnly`, the same command and evidence look up the latest
matching receipt in the last 2,000 entries of the current session branch.
Comparison never runs the command. A normal request always executes.

A match needs a zero exit and the same bounded workspace fingerprint
before, after and at lookup. The fingerprint covers Git revision, index
status and dirty path metadata. For other workspaces it uses file metadata.
Ignored files, toolchain state and remote inputs are not observed automatically.
Check those separately and review the original output and actual test counts.
A match cannot waive required tests. An interrupted or failed check supersedes
prior success for that key. Older clients can ignore the optional custom
entries. Missing entries produce no match.

After a fault injection, compare the restored files with their original
contents. A restored timestamp can be older than an object built from the
faulty source. Rebuild the affected targets and verify that the restored
inputs were compiled before trusting the next test. Retain unrelated
builds and check restoration after an interrupted run.

## Run long jobs

Aeolus resumes the architect when the executor returns. The architect
does not need to poll. Within the task, Pi is instructed to reuse compatible
builds and wait for foreground commands to finish. A command should return
its exit status and a bounded summary. Run the real command in the foreground of the native
tool, even when the check runs in the background of the conversation.
The Pi extension rejects common detached launches and marker polling
loops before execution. This heuristic does not inspect arbitrary scripts.

For long commands Pi can use `aeolus_check`. It calls native Bash under
the existing tool permissions with a timeout in seconds (default 900,
maximum 7,200). Use a foreground command with an accurate exit status.
For SSH pass an SSH host alias in `host` and the remote foreground
command separately. For example, use `host: "build"` and `command: "make test"`.
The tool rejects a direct `ssh build ...` wrapper for that same alias before
opening a connection. A different destination or an explicit routing option
such as `-p` or `-J` can select another hop. Remote checks use Bash with
errexit and pipefail, GNU timeout and a unique supervisor tag. Limit output
at the source when possible. Closing a pipeline early can fail its producer.
The transfer must return a matching completion receipt and native exit
code. A submission receipt does not prove startup. `cancel` takes one pending numeric check ID.
After a disconnect, pass the original `host` and the remote token as
`inspect` to check for a surviving supervisor with pgrep. A missing
supervisor cannot prove success or that all descendants have stopped.
Never replay uncertain work without verifying the actual effects.
Up to four background checks can overlap independent work. Pi receives
the outcome, duration and an output handle at a tool boundary. A single
empty call waits for outstanding work. If a reply finishes first, the
extension waits and requests one continuation with the results. No model
polling is required. Background output handles last for this executor
process, up to the latest 16 results. Keep permanent logs separately.

Cancellation requests native cancellation. After a disconnect, verify remote
state before retrying. Detached processes started outside this tool do not
send notifications. A daemon restart leaves the running worker in charge.
A lost worker does not replay the command.

Avoid estimating completion with fixed sleeps. Keep delays that are part
of a test, such as a watchdog interval. These checks do not provide a shell sandbox.

A delegated job has no elapsed time limit unless you set `timeoutMs` in
`config.json`. That setting stops every attempt after the given number of
milliseconds, including architect turns. Instead, Aeolus checks a job
that has made no progress for the inactivity interval. Progress means a
completed tool call or a finished reply. Output alone does not count, and
neither does a repeated identical failure.

```yaml
supervision:
  idleTimeout: 60m
  deferralLimit: 3
```

The interval accepts a whole number with `s`, `m`, `h` or `d`, from `10s`
to `7d`. When the architect knows a step will wait, for example eight
hours for a scheduled measurement, it can pass `checkAfter: 8h` to
`delegate`. The first check then waits at least that long after the job
starts, even if setup finishes earlier.

Open the subject, focus the reader and press Enter to see when the next
check is due. At the deadline, the architect's client can inspect a short
activity summary in an isolated session with no project access. A check
can use the architect's subscription. It can recommend continuing, give
a reason to check later, ask a question or propose a stop. For example,
if a measurement is due seven hours from now, it can request a check in
seven hours. New progress cancels that deferral. At the configured deferral limit you receive one review reminder.
While the job remains quiet, further checks are at least one hour or
one idle interval apart, whichever is longer. A later declared deadline
remains in effect. A pending decision still waits for your answer.

If inspection is unavailable, checks retry after 5, 10, 20, 40 and then
every 60 minutes. The job keeps running. Answer a current question in
the subject or `Space n`. Your answer goes to the architect's next turn.
Only an explicit approval of a stop proposal interrupts the executor for
review. Cancelling the parent ends the task without a review. An explicit
`timeoutMs` can still stop an attempt before a planned check.

## Recover interrupted work

When a job fails, the architect receives the assignment, known operations,
partial report and any gaps once the writer has stopped. It checks the
workspace before deciding what remains. If the process might still be
writing, verify it has stopped before releasing the workspace.

An interruption count alone never requires your decision. After a
truncated response, check existing changes and results first. The
architect can assign one smaller remaining checkpoint. A fresh adaptive
job in the same category uses the minimum effort. Resuming a native
session preserves its original effort.

If a recovery repeats the failure on the same target without reliable
evidence of changed files, the architect takes over the review. It can
finish work within policy or explain the blocker. Only a genuine decision
or permission needs user input. A changed file alone cannot establish
success. In a batch, the architect
reviews each returned job separately. Cancelling one job leaves its
siblings active. See [recovery](../specs/15-execution-supervision.md#recovery).

For an eligible Pi job the architect can request only the remaining
steps in the original session. Aeolus checks the previous attempt,
project, session, executor configuration, route and reviewed checkout.
A missing log, changed binding or uncertain effect prevents continuation.
A Codex or command executor needs a fresh assignment. Review any existing
changes before authorizing another attempt.

## Inspect progress and review

Activity keeps one row per request. During a handoff it shows the current
child's status, category, and elapsed time. Open the subject, focus the
reader, and press Enter for parent IDs, executor aliases, failures, and
review history. A queued review has not started. A child records
`reviewStartedAt` when the dispatcher starts the architect's review attempt.
This marks the start of an attempt, not successful verification.

### Inspect long command results

Pi keeps the original Bash result in its private session. For plain text
over 6,000 characters within Pi's normal output limits, the model sees the
start, first diagnostic neighborhood and tail. The error flag is preserved.
The `aeolus_log` tool retrieves slices of the last 16 such results in
current context by opaque handle. Compaction can retire a handle. Keep
the original build log for later checks and for output Pi itself truncated.
Native reads of code or instructions are unchanged.

### Search and shell deadlines

The Pi extension checks common recursive searches before shell execution,
including quoted SSH commands. It rejects broad parent traversals, root and
virtual device trees. For example, narrow a recursive search of `..` to
`../include` or another explicit source directory. This heuristic cannot
expand arbitrary shell scripts, variables or remote aliases.

When writing a source file from Bash, use a simple file redirection and a
quoted here-document delimiter, such as `cat > probe.c <<'SOURCE'`. Pi
treats the body as literal file content. A C address expression such as
`&value` cannot start a background job there. Checks resume after the exact
closing delimiter. Shell scripts passed to an interpreter, pipelines and
unquoted here-documents can execute commands and remain subject to checks.

Check a launcher's version before selecting a test runner. Some West
extensions accept unknown flags. In particular, `west twister --version`
can start the entire test matrix. Pi rejects this probe, including the
`-V` spelling, in local and SSH commands. Use `west --version` for West,
read the Zephyr `VERSION` file for the project, or use `west twister --help`
to check the available filters. Scope builds to the intended tests and
platforms and check available space on the build host.

Search-only commands have a 120 second limit. Native Bash defaults to 30
minutes for recognized builds and 15 minutes otherwise. Explicit timeouts
can shorten these or extend non-search calls up to two hours. Aeolus checks
keep their explicit verification budget. Pi times out the individual tool,
so the executor can inspect partial effects and narrow the next call. Check
remote jobs before retrying because closing SSH cannot prove remote exit.

## Temporary resources

Before each assignment and at review, inventory existing local and remote
builds, users of shared outputs, retained evidence and reclaimable artifacts.
Estimate peak demand on each filesystem. A test runner that renames the
previous output directory on startup needs space for both copies. Include
other simultaneous builds. After a storage failure, keep the diagnostic
evidence and verify space again before retrying. A completion marker with
a missing or empty exit record cannot establish a pass.

Reuse compatible incremental builds. Restore fault injections and clean up
only explicitly disposable resources that no other job uses. A low disk
warning never authorizes deleting user files or unrelated builds.

On Linux, executors may use `$AEOLUS_SCRATCH` when present. It is private to
one attempt. Keep required logs, changes and reusable caches elsewhere. The
daemon reclaims the directory after a terminal result and process drain.
A private SQLite journal associates the attempt with the directory identity.
Settlement schedules a check after commit. A clean shutdown runs a final
pass before closing storage. Restart retries collection. Uncertain
writers, substituted paths or nested mounts prevent removal. Deleting the
conversation reclaims its directories under the same rules.

Before reclaiming scratch or an accepted worktree, Aeolus also checks for
visible processes of the same local user that still have a working
directory, executable or open descriptor inside it. An active reference
defers collection. The check consults process links without reading file
contents or arguments. It cannot see processes hidden by permissions,
other machines or a program that opens the directory after the check.
Declare shared resources and keep important files outside temporary
storage.

Older daemons ignore the journal and may leave
temporary files behind. Remote storage is outside this automatic local
cleanup mechanism.
