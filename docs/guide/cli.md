# Command-line guide

Run `aeolus --help` for the command list and [setup](setup.md) for the
first start. Use `aeolus web status` to check the
[address and the client](web.md#check-the-web-ui) that a browser gets. See
[browser access](web.md) for enabling or disabling it.

Run `aeolus doctor` for local setup checks, or `aeolus doctor --json`
for the same checks with stable IDs and issue codes. The command also
works before the first daemon start. It returns 1 for missing requirements,
including a missing Fast model, a missing default architect executable or
a required assignment with no local executor. Missing optional peers,
unused aliases, optional Pi and a disabled Web UI do not block startup.
The checks inspect the current CLI environment and settings on disk.
The daemon can have an older build, a different PATH or earlier settings.

The report excludes keys, endpoint addresses and client output. It does
not start clients, run quota scripts, make a model request, verify login
or guarantee that the operating system allows a sandbox. Sign in through
the selected native CLI. A working Fast model and a signed-in project
architect are separate requirements even when both use the same command.

For an installed Linux build, use `aeolus` wherever this guide uses
`./bin/aeolus`. It runs the bundled terminal and runtime. The CLI and
daemon identify the build from its manifest, even outside Git.

Use `aeolus codex login ALIAS` and `aeolus codex status ALIAS` for the
[login of a Codex executor](delegation.md#use-codex-cli). The login needs a
terminal and takes `--no-browser` or `--api-key`. The status takes `--json`,
changes nothing and starts no model request.

The interactive terminal starts the daemon automatically. For a source
checkout keep Cargo on PATH. The source launcher uses
the locked release profile and checks for source changes on each start.
Use `./bin/aeolus tui --debug` for a development build. For command-line use, start it explicitly.

```sh
./bin/aeolus daemon start
./bin/aeolus daemon status
```

The first command does nothing if a daemon already runs. With Web access
enabled, a source checkout first
[builds a changed browser client](web.md#build-the-client-in-a-checkout).
The second command reports the running daemon's health and startup version.
Use `./bin/aeolus status` for a snapshot of conversations and tasks. The
snapshot can include private prompts, directory names, and results.

Run `./bin/aeolus metrics` to group retained executor runs by subject,
executor alias and routed model ID. Fixed profiles omit the model when
the snapshot does not identify it. Totals cover observed events only.
`partialJobs` counts incomplete observations. Expand a card or open
`Space f` to see request timing, tool outcomes, last and peak response
size and cache reads where available. Optional `reasoning` counts have
their own `reasoningSamples` coverage. The output count can already
include reasoning. Never add the two. Token counts include repeated
context and cannot establish individual subscription charges.

Use `./bin/aeolus metrics handoff` for the latest 100 recorded checkpoint
and delta attempts. Match `attempt` and `run` to the project snapshot.
A provider transfer includes `from` and `to`. Other deliveries, such as
rotation or review, can have only `to`. Check delivery `status` first.

- `promptEstimate` estimates the prepared request, including the current
  instruction and any review. It excludes the system prompt and native history.
- `history.searches` and `history.reads` count observed successful lookups.
  `history.estimatedTokens` estimates the JSON text returned by both tools.
  Clients may filter or reformat it before inference.
- `elapsedMs` and `usage` describe the entire receiving attempt through
  settlement, including investigation. Cache accounting varies by client.
  Estimates and reported usage can overlap. Do not add them together.

Missing fields mean unavailable observations. Older attempts without estimates
are omitted. The counters cannot identify source-reading costs, measure every
model request or determine subscription charges.

## Send a project request

Use `ask` to send a project request through the [console](configuration.md#configure-the-main-console).
Include a trusted, existing directory. Claude Code, Codex CLI and Antigravity CLI can
[run commands and edit files](../ARCHITECTURE.md#trust-boundary) with
your account's permissions without asking first.

```sh
./bin/aeolus ask "In ~/projects/example, explain how the test suite starts"
./bin/aeolus status
```

The receipt contains an `exchangeId`. Find the corresponding record in
`exchanges` after routing completes. For a dispatched request, `subject`
identifies the conversation and `run` identifies the task. If the console
asks for a missing project, reply with just the path, for example
`./bin/aeolus ask '~/projects/example'`. Use the full IDs for follow-ups.

```sh
SUBJECT_ID='replace-with-subject-id'
RUN_ID='replace-with-run-id'
```

Follow-ups use the same architect unless an
[automatic quota handoff](configuration.md#automatic-quota-handoff)
transfers the subject to another provider.

## Continue or intervene

Choose the command that matches the current state. A receipt confirms
acceptance. Check `./bin/aeolus status` for completion.

| Goal | Command |
| --- | --- |
| Ask a follow-up in the same directory | `./bin/aeolus send "$SUBJECT_ID" "Which tests exercise that path?"` |
| Reply to a waiting run | `./bin/aeolus answer "$RUN_ID" "Use the smaller change"` |
| Request a fresh native session for future work | `./bin/aeolus rotate "$SUBJECT_ID"` |
| Request cancellation of a task | `./bin/aeolus cancel "$RUN_ID"` |

When a subject is busy, the architect CLI may accept a follow-up on its
existing input stream. If delivery is unclear, [check the recorded outcome](maintenance.md#recover-an-interrupted-request)
before sending another copy. Cancellation cannot undo completed edits.

## Ask the main console

With [a fast model configured](configuration.md#configure-the-main-console),
you can ask the console to route a request.

```sh
./bin/aeolus ask 'Explain the architecture of ~/projects/example'
./bin/aeolus status
```

Find the returned `exchangeId` in `exchanges[].id`. A reply may be a direct
answer, a clarification, or an acknowledgement of dispatch. A dispatched
task can keep running after the exchange finishes.

No command deletes a conversation. Use the
[terminal](terminal.md#delete-a-conversation) or the
[browser](web.md#delete-a-conversation), which show first what goes and what
stays.

## Restart the daemon

Run `./bin/aeolus daemon restart` to reload the configuration and modules
from the current shell environment. If the daemon is stopped, this command
starts it. Otherwise it first does everything that can fail while the daemon
still serves. It checks the settings and the browser listener and, in a source
checkout with Web access enabled, builds a changed browser client. An error
in one of these steps cancels the restart, and the running daemon stays as it
was. Then it requests shutdown, waits for the old instance to exit and checks
the replacement's health. With Web access enabled it also requests the client
from the address and compares it with the build. A shutdown timeout returns an
error without forcing termination.

Detached workers continue their current attempts. The new daemon collects
their results. Let outstanding console replies finish first because
in-process model calls can be interrupted. The command says so if the new
daemon does not start. Run `./bin/aeolus daemon` in the foreground for
diagnostics.

## Stop the daemon

Run `./bin/aeolus daemon stop` when work is idle. Detached workers can
survive daemon shutdown. To troubleshoot startup, run `./bin/aeolus daemon`
in the foreground. See the [local API](../specs/07-event-delivery.md) for
command receipts, snapshots, and event streaming.

## Inspect architect quota

Run `./bin/aeolus quota` with the daemon running or press `Space u` in
the terminal. The command refreshes configured [executor accounts](executor-routing.md)
and returns them under `executorAccounts`. Each account may include its
billing preference and multiple items. Item reset and expiry times in
`resetsAt` and `expiresAt` are Unix seconds. An unlimited item omits
`remaining`. A `displayOnly` item cannot fund metered work. Platform and model health
appear under `executorPlatforms`. Both sections remain available when
architect checks are disabled. Manual refresh does not schedule an
inference health check.

With the [quota module](configuration.md#enable-built-in-modules) enabled,
the usage panel also shows architect capacity and time until reset.
Each architect's header shows how long ago its quota was last
queried or reported. Reading cached data leaves that timestamp unchanged.
The terminal fetches a snapshot when it connects, then refreshes
every 15 seconds while the panel is open and every minute while closed.
Use `j/k` or the arrows to select a frame. The view follows the highlight.
Use `PageUp/PageDown` for a long frame and `g/G` for the first or last frame.
Press `r` to refresh the selected source or `R` for all sources. Each
affected card shows **Refreshing** in place of its update time until its
result arrives. A failed request leaves the last snapshot visible.
You can navigate and close the panel during refresh. Further refresh keys
are ignored until the current refresh finishes. Both
Antigravity groups share one native query. The platforms frame reads cached
health without starting a model probe. Press `Esc` to close. Cached values
are for display only. Expired windows are hidden after their reset.
If the daemon predates the quota endpoint, run `./bin/aeolus daemon restart`.

Each adapter reports `available`, `exhausted` or `unknown`.
The response includes observation time in milliseconds, usage percentages,
window lengths in minutes and reset times in Unix seconds when provided.

The daemon queries eligible adapters in parallel using Claude Code `get_usage`,
Codex `account/rateLimits/read` and Antigravity
[`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/).
One Antigravity query returns `agy.groups` with separate Gemini and
Claude/GPT allowances. Each group has its own five-hour and seven-day
windows. A percentage in the terminal is the amount left. The JSON
`usedPercent` measures consumption. Unused windows can omit the reset time.
If a named window explicitly refused use (`limited`) but supplied no
measurement, the usage panel shows **0% left** without inventing a
measured value in JSON. A missing reading alone stays unknown. A period
omitted from a refusal can show its previous balance as **cached** until
its own reset. That row keeps its original `observedAt` and cannot authorize
a launch.

The top-level `agy.state` and `agy.windows` describe the configured
model's group. The [per-adapter pin](configuration.md#per-architect-models)
applies even when another client is the default. Project transfers check
the configured model for the next launch, including a return to a parked
session. Without a model pin, the state requires agreement between
groups and the windows stay on each group. A missing CLI, failed login or
unsupported account can yield `unknown`. The separate `claude` entry
measures Claude Code. An Antigravity Claude model uses the Claude/GPT
group even when the `claude` adapter is disabled.

Claude Code reports subscription windows separately from usage credits.
In `Space u`, **Usage credits · disabled** can appear beside an available
subscription. The five-hour and seven-day percentages still describe
the subscription. A model listed as requiring credits cannot use those
remaining percentages. Switch to an eligible model or check the account
settings. Aeolus never enables extra spending.

The CLI exposes `claude.usageCredits` when the client reports a known
credit status, and `claude.creditLimits` for models with an outstanding
refusal. A credit reset belongs to the named model. It does not measure
the remaining subscription. Unknown credit amounts have no percentage.

Automatic panel polls share a one-minute
cache per adapter across terminals, subject to reset and retry times. Manual refresh and the CLI bypass the
interval for eligible adapters. A [run waiting for quota](configuration.md#when-all-architects-are-exhausted)
can schedule its own checks even with no terminal connected.

If a period unexpectedly reports zero usage without a reset time before
its previous reset, the panel shows `confirming`. The percentages and
timestamps belong to the previous reading for that group. A new check
is eligible within 15 seconds. Press `r` to check sooner. First use and
a new period can legitimately show 100% left without a countdown.

Claude Code and Codex can supply updates through `rate_limit_event` or
`account/rateLimits/updated`. Antigravity's live token counters measure
context and usage separately from its account limits. The panel, CLI and
handoff share independent read-only queries, including during a turn.
Clients without an independent query rely on live reports while busy.
A failed refresh can leave earlier windows visible at their original age. These updates can be partial or absent. The panel
can show reported percentages without proof of availability. Observations
expire for scheduling after one minute or at reset. A waiting subject and
an executor running on its own do not keep an architect active.
These checks do not create model conversations or impose a spending budget.
