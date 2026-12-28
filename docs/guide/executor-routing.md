# Executor accounts and routing

Use `delegation.yaml` beside `config.json` for executor policy. The
[delegation module](configuration.md#enable-built-in-modules) owns these
settings. The console and architect keep their own providers and limits.
Restart the daemon after changing account settings.

## Read an account

Use one account per shared allowance, even across models. An account
supplies observations for display and optional budgets. Adding one starts
periodic checks when delegation is enabled. It does not switch executors
or override the provider's spending settings.

### Private credentials

Built-in readers accept a credential name. Put the token alone on one line
in `credentials/NAME.token` beside `config.json`, outside the project.
For example, `credential: personal` resolves to
`~/.config/aeolus/credentials/personal.token` with the default configuration.
The daemon user must own both the directory (0700) and the regular file
(0600 or 0400). Symlinks are rejected. Keep tokens out of YAML, command
arguments and logs. Replacing a token invalidates its cached observation
on the next check or restart. Use a new account ID for a different payer.

### GitHub Copilot

For [execution through Pi](delegation.md#use-pi-coding-agent), register a
Pi alias such as `pi-copilot`. Sign into the private alias from a terminal.

```sh
agent="${AEOLUS_HOME:-$HOME/.local/state/aeolus}/executors/pi/pi-copilot"
mkdir -p -m 700 "$agent"
pi --agent-dir "$agent" auth login github-copilot
pi --agent-dir "$agent" auth check --provider github-copilot --no-refresh
pi --agent-dir "$agent" --list-models
```

For GitHub.com, press Enter at the GitHub Enterprise domain prompt. On
a machine without a browser, append `--no-browser` to the login command.
Open the verification URL printed by Pi on another device and enter the
one-time code there.

Set `defaultProvider` to `github-copilot` in that alias's `settings.json`.
Map one or more supported model IDs under the platform. A fixed assignment
also needs `defaultModel`. Pi owns its login and session history.

For **account usage**, use a [supported GitHub token](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli)
for the same payer, such as a personal fine-grained token with Copilot
Requests permission. The reader never extracts tokens from Pi. If you
already authenticate Pi with a compatible API key, Pi can reference
the same private file through its [credential command](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md#load-an-api-key-from-a-command).
Do not overwrite an existing OAuth login.

```yaml
accounts:
  coding:
    provider: github-copilot
    credential: personal
    billing: ai-credits
```

Use `billing: ai-credits` for AI credits or `billing: premium-requests`
for a request plan. The chosen value is also the budget item ID. Omit
`billing` to keep the raw `premium` counter in provider units. Confirm the
unit with the payer before setting a reservation. Overage permission adds
no capacity to the included amount. Chat and completion windows are
independent. An unlimited item is for display only.

The optional Microsoft Copilot SDK ships with its native runtime on
supported platforms. Only a configured reader starts a short-lived helper
and calls [account.getQuota](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing).
It creates no agent session and sends no prompt. Without the SDK,
a usable token or a valid snapshot this account is unavailable. Other
readers and Pi execution remain independent.

### New API

Use your site's [system access token](https://docs.newapi.pro/en/docs/api/management/auth)
and numeric user ID for account queries. Keep the model API key in Pi's
private execution profile. Only give a system token to a site you trust.
It may grant more access than these read-only requests need.

```yaml
accounts:
  platform:
    provider: newapi
    baseUrl: https://api.example.org
    userId: 123
    credential: platform
```

Use the site root, including a reverse proxy prefix when required. HTTPS
is required except on loopback. Each refresh makes one public request to
`/api/status` and authenticated requests to `/api/user/self` and
`/api/subscription/self`. Redirects and partial results fail the entire
refresh. Check the site's management API version if a lookup fails.

The wallet item is `wallet`. Each active subscription has its own
`subscription-ID` item, usage, limit, reset and expiration. For example,
use `subscription-42` for subscription 42. Budgets select one item.
Expired, unlimited or explicitly excluded funding sources cannot grant a
metered start. Charging order remains a site setting. Aeolus never sums
balances or switches the site's billing preference.

Amounts use the site's display unit and exchange rate. Sites without a
declared currency report native units. A missing required exchange rate
fails the refresh. Review budgets before changing the site's unit. Use a
new account ID when amounts change meaning.

### Local command

A single script can report several subscription windows, balances and
other counters. Put this example in `delegation.yaml`.

```yaml
accounts:
  shared:
    command: ./quota/read
    refresh: 10m
    timeout: 10s
```

Make `quota/read` executable. This example uses GNU `date` to set the next
reset to the start of the following month in UTC. It returns synthetic
values. Use a trusted local program that queries your provider for real
observations.

```sh
#!/bin/sh
set -eu
month=$(date -u +%Y-%m-01)
reset=$(date -u -d "$month +1 month" +%Y-%m-%dT00:00:00Z)
cat <<JSON
{
  "version": 1,
  "items": [
    {"id":"premium","name":"Premium","type":"subscription","unit":"requests","remaining":120,"total":250,"resetAt":"$reset"},
    {"id":"funds","name":"Balance","type":"balance","unit":"USD","remaining":12.75}
  ]
}
JSON
```

- Use unique item IDs. Identifiers start with an ASCII letter or digit,
  followed by letters, digits, underscores or hyphens, up to 64 characters.
  `type` accepts `subscription`, `balance`, `credits`, `requests`,
  `tokens` or `window`. Keep each item's unit stable.
- Return nonnegative numbers in the named unit. Optional `total` must cover
  `remaining`. Use an ISO 8601 timestamp with an explicit time zone for
  `resetAt`. The next check runs at reset or the refresh deadline.
- The daemon starts the executable directly from the configuration directory.
  It passes `{"version":1,"account":"shared"}` on stdin. Print one JSON object
  with 1 to 128 items on stdout, within 64 KiB. Exit zero on success.
  Unknown fields, malformed output and timeouts fail the entire observation.
- Commands run with your account permissions. They receive only the daemon's
  path, home, language, time zone and XDG configuration location when set.
  Keep credentials in your private credential store. Never print secrets.
- Durations are positive integers with `s`, `m`, `h` or `d`. The defaults
  are ten minutes between checks and a ten-second timeout. The maximum
  interval is 30 days and the maximum timeout is one minute.

### Subscription of a Codex executor

A platform whose [Codex alias](delegation.md#use-codex-cli) is signed in to a
ChatGPT subscription needs no entry in `accounts`. The daemon asks Codex every
ten minutes and lists the windows under the name of the alias. A login without
a subscription lists nothing and is checked again after an hour. The entry
is for display only, so no budget can use it. A platform with an `account` and
a configured account with the name of the alias take its place.

## Inspect usage

Press `Space u` to see architect usage, executor accounts and platform
health. Each account has its own card with budgets and wallet balances
above the subscriptions. A timestamp such as `3m` means three minutes
since the last successful check. Account headers flag checks in progress,
stale data and failed or unavailable readings. Select a frame with `j/k`, page through long frames
with `PageUp/PageDown`, use `g/G` for the top or bottom, and press Esc to close.

Items show the remaining amount and, when available, the total,
percentage left and amount used. Usage rounds amounts to at most two
decimal places. For example, `49.999998` displays as `50`. A positive
amount below `0.01` normally appears as `<0.01`. For finite USD and CNY
subscriptions, a remainder strictly below `0.005` displays as zero in the
amount, percentage, color and bar. Exactly `0.005` still shows `<0.01`.
A real `0.01/3000` shows `<0.1%`. Small wallets and custom units retain
their original display rules. The daemon uses the original
values for routing and reports them through `./bin/aeolus quota`.

A renewal (↻) resets the allowance. An expiration ends the subscription.
`Unlimited` means there is no finite entitlement to reserve. Usage hides
unlimited items until they report positive use. The quota command still
lists them.
`display only` marks an item excluded by the site's billing rules.
A budget shows its available amount, holds and recorded spending against
the allowance. Bars and percentages use the reported remaining amount
divided by a positive allowance. Account floors, balances and holds can
reduce this amount. Holds are already included. Narrow views can omit
the bar or wrap fields. Missing or zero limits have no percentage.

The platform list marks running delegated tasks with `● Active` or a count
such as `● Active × 3`. Several platforms can be active at once. This
indicator follows task updates independently of account refreshes and
disappears while the terminal is offline.

Press `r` for the selected account. Press `R` or run `./bin/aeolus quota` for all sources. The daemon shares concurrent
lookups, reuses observations across restarts, and backs off after errors.
A failed check retains the last successful values and marks them stale.
An observation also expires after two refresh intervals. The daemon stores
validated values and timing in its private database. It discards diagnostics.
Disable delegation to stop executor queries.

## Plan a shared allowance

Each metered rule tracks one item on one account. Share the rule across
all platforms and models drawing on it. Add this section beside `accounts`.

```yaml
budgets:
  daily:
    account: shared
    item: premium
    strategy: distribute
    timezone: Europe/London
    reservation: 1
    hardLimit: 18
    emergency:
      multiplier: 3
  balance:
    account: shared
    item: funds
    strategy: reserve
    reserve: 5
    reservation: 0.25
  unrestricted:
    strategy: unlimited
```

| Strategy | How it controls starts |
| --- | --- |
| `distribute` | Divide the first fresh remaining amount of the local day by the calendar days until `resetAt`, including today and excluding the reset date. Count at least one day. |
| `fixed` | Set `limit` and optionally `period: day` (default) or `period: cycle`. A cycle requires `resetAt` and includes already reported consumption when `total` is present. |
| `reserve` | Keep at least `reserve` units unspent. |
| `unlimited` | Apply no local limit. No account item is required. |

A day starts at local midnight in `timezone` (default UTC). A reset within
the day also starts a fresh period. Use a new item ID if the unit changes.
The first observation after midnight or reset establishes a new baseline.
Each successful refresh records the change before another query can
replace the balance. A top-up does not erase consumption already observed
in this period. Failed, missing and expired observations block metered starts.

`reservation` estimates the cost of starting one task in the item's units
(default 1). The allowance covers observed spending and outstanding
reservations, including uncertain attempts. The daemon requests a new
observation after completion. An older in-flight query cannot release the
hold. Check the normal amount left and held in Usage.

For a daily limit of 10 with 8 spent and 1 held, a multiplier of 3 allows
21 more units during an eligible outage. A `hardLimit` of 18 reduces that
to 9. Neither the hard ceiling nor the account balance is multiplied.
Only daily fixed and distributed rules allow emergency capacity.

> [!IMPORTANT]
> These checks govern new starts. A native task can make several requests
> and the provider may report usage late. Use provider-side controls for
> a guaranteed billing limit.

## Prefer a daily allowance

The following standalone `delegation.yaml` uses a credit plan and an
alternate provider. Register `pi-copilot` and `pi-endpoint` in
[the executor catalog](delegation.md#use-pi-coding-agent). Configure the
two private Pi profiles, replace the model IDs and supply credentials for
the same payers that the executors use. Choose a reservation appropriate
for the expected cost of one assignment.

```yaml
accounts:
  copilot:
    provider: github-copilot
    credential: personal
    billing: ai-credits
  site:
    provider: newapi
    credential: platform
    baseUrl: https://api.example.org
    userId: 123

budgets:
  daily:
    account: copilot
    item: ai-credits
    strategy: distribute
    timezone: UTC
    reservation: 2
    emergency:
      multiplier: 3

platforms:
  primary:
    executor: pi-copilot
    budget: daily
    models:
      code: COPILOT_MODEL_ID
  secondary:
    executor: pi-endpoint
    account: site
    models:
      code: ENDPOINT_MODEL_ID

routes:
  development:
    priority: [primary, secondary]
    emergency:
      when: secondary.unhealthy
      use: primary
    onUnavailable: ask

assignments:
  code:
    scope: Implement the reviewed change
    model: code
  tests:
    scope: Add and run the requested tests
    model: code
```

Both assignments share the daily allowance. When the next reservation
would exceed it, the secondary platform takes new work. Its account is
for display and has no local cap. Only an observed outage of that platform
or the requested model enables the higher primary limit. When service
recovers, the next decision uses normal limits again. A failed quota
lookup alone cannot trigger emergency spending.

## Route an assignment

Register two [Pi executors](delegation.md#use-pi-coding-agent) named
`worker-a` and `worker-b` in `config.json`. Each alias has its own native
provider, credentials and session directory. Replace the example native
model IDs with exact IDs from that profile. Append these sections to the
account and budget examples.

```yaml
defaultRoute: development
platforms:
  primary:
    executor: worker-a
    budget: daily
    models:
      code: provider-model-1
      compact: provider-model-2
  secondary:
    executor: worker-b
    budget: unrestricted
    models:
      code: alternate-model-1
      compact: alternate-model-2

routes:
  development:
    priority: [primary, secondary]
    onUnavailable: wait
  verification:
    priority: [secondary, primary]
    onUnavailable: ask

assignments:
  code:
    scope: Implement source changes
    model: code
    fallbackModels: [compact]
  tests:
    scope: Run focused tests
    model: compact
    route: verification
```

For a code task, Aeolus tries `code` on primary, then `code` on secondary,
then `compact` on primary and secondary. Only models explicitly listed in
the assignment are eligible. Test tasks use the verification order and
have no model fallback. A sole route is the implicit default. For several
routes set `defaultRoute` or choose one per assignment. Fixed `executor`
assignments can coexist with routed categories. Choose one form per
category. A command executor supports only the fixed form.

A platform can name a display-only `account`. A metered `budget` supplies
its account automatically. Specify the same account if both are present.
The platform map selects the exact model under Pi's private
`defaultProvider`. Multiple tasks can use different models without
rewriting the profile. A revision stays on its original platform, alias,
native model and session.

The default `onUnavailable: wait` releases the workspace when no candidate
qualifies. Refresh Usage to recheck a balance. If the workspace changed,
the parent asks for review. With `ask` it asks immediately. Cancel with
`X` or the CLI. Open the subject details to see the selected platform,
model and reason. The daemon records the selection with its attempt.
Restart after changing routes, platforms, the private provider or its
`models.json`. A pending request that no longer matches the loaded policy
or provider requires review. A result from an older profile still belongs
to the job that produced it. It cannot change the new profile's health.

### Executor reasoning effort

In a platform's `models` map, use an exact ID or an object with `id` and
optional `effort`. For example, two tasks can select different levels on
the same Pi executor without changing its private settings.

```yaml
models:
  implementation: { id: provider-model-1, effort: high }
  verification: { id: provider-model-1, effort: low }
  ordinary: provider-model-2
```

Codex accepts `minimal`, `low`, `medium`, `high`, `xhigh`, `max` and `ultra`,
depending on the model. Aeolus sends the level with the task.

Pi accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`.
Check the model's supported subset. A custom provider may need
`reasoning: true`, a `thinkingLevelMap` and protocol settings in its
private [Pi model definition](https://docs.pi.dev/latest/models-configuration).
These describe what the endpoint accepts. The assignment's level belongs
in `delegation.yaml`.

For Pi, Aeolus passes an explicit level with `--thinking` and stops before
sending the request if Pi resolves a different level. A gateway can still ignore
or translate the parameter. Without an override Pi handles its own
defaults and session restoration. A fallback takes the new model's
setting. A revision retains the selected model and effort. Restart after
policy changes and review pending assignments before resubmitting them.
Fixed aliases and health checks keep their own settings.

### Bound effort by task

To let an architect classify work, give **every** reachable model an
`effortRange` and set a local `maxComplexity` on the assignment. The next
example uses one route with a second model for fallback.

```yaml
platforms:
  pool:
    executor: worker-a
    models:
      build:
        id: provider-model-1
        effortRange: { min: low, standard: medium, max: high }
      spare:
        id: provider-model-2
        effortRange: { min: high, standard: high, max: max }
routes:
  local: { priority: [pool] }
assignments:
  changes:
    scope: Implement a scoped change and test it
    model: build
    fallbackModels: [spare]
    maxComplexity: complex
  checks:
    scope: Run existing checks without edits
    model: build
    fallbackModels: [spare]
    maxComplexity: routine
```

| Task complexity | Effort on the selected model |
| --- | --- |
| `routine` | `min` |
| `standard` | `standard` |
| `complex` | `max` |

The three levels must be in ascending order and may coincide. Each
serial assignment or batch job may propose a complexity. Omitting it
requests `standard`. The assignment's ceiling always wins and a
verification-only batch job always uses `routine`. A fallback resolves
the same tier against its own range. Native session revisions keep the
previous level. Without `maxComplexity` the assignment uses fixed
`effort` if set, otherwise the range's standard level or the default of the executor.
A fixed effort alongside a range must be inside it. The architect cannot
set a native level, model or ceiling.

## Split assignments by responsibility

This standalone `delegation.yaml` example uses the two [Pi
aliases](delegation.md#use-pi-coding-agent) above. Replace the native IDs
with models available on each provider. Rename or omit categories to
match your workflow. The architect selects a category after inspecting
the work. The daemon checks the category and selects an eligible model.

```yaml
platforms:
  primary:
    executor: worker-a
    models:
      specialist: provider-model-1
      general: provider-model-2
  secondary:
    executor: worker-b
    models:
      local: alternate-model-1
      reserve: alternate-model-2
routes:
  development:
    priority: [primary, secondary]
    onUnavailable: wait
assignments:
  complex-code:
    scope: Change shared contracts, concurrency, persistent state or other high-risk behavior across components. Include related tests.
    model: specialist
    fallbackModels: [general, local, reserve]
  code:
    scope: Implement bounded changes within one component and include related tests.
    model: general
    fallbackModels: [local, reserve]
  test:
    scope: Reproduce a defect or write and run standalone tests without changing production code.
    model: general
    fallbackModels: [local, reserve]
  verify:
    scope: Run existing checks, builds or coverage and report results without editing sources or tests.
    model: local
    fallbackModels: [reserve, general]
  docs:
    scope: Write or revise documentation, usage examples and comments.
    model: general
    fallbackModels: [local, reserve]
```

A one-line change to a shared contract can warrant `complex-code`.
The implementation assignment includes its regression tests. Choose
`test` for a separate request to add coverage and `verify` to run the
existing suite. If verification finds a failure, report it and let the
architect decide what to change. These boundaries are instructions.
They do not alter the client's tool permissions.

## Recover from service failures

Each platform and each native model on that platform has a separate
health record. Add `health` under the affected platform. These are the
defaults.

```yaml
health:
  failures:
    consecutive: 3
    window: 2h
    samples: 10
    minimumSamples: 5
    threshold: 4
  cooldown: 10m
  recovery:
    mode: task
    consecutiveSuccesses: 3
```

Three consecutive failures or four failures in the most recent ten
observations within two hours open the circuit. The second test needs
at least five observations. Aliases of the same native model on the same
platform share evidence. A platform outage prevents normal use of all
its models. A model outage affects that model alone.

Under `task`, the first eligible real job after cooldown tests the affected
source. One trial can run at a time. Three consecutive successes restore
normal use. A service failure restarts cooldown. This mode sends no
synthetic requests. An idle service can remain in recovery until needed.

Add this field under `routes.development` to use the multiplier on the
primary budget while the secondary platform or matching model is unhealthy.

```yaml
emergency:
  when: secondary.unhealthy
  use: primary
```

Normal candidates for a model come first, then emergency capacity for
that model, then the next explicitly listed fallback. Recovery removes
the extra capacity for future starts. Running work stays where it began.

Native service errors and explicit model errors contribute separate
evidence. Rate limits honor `Retry-After` or pause for one minute. An
authentication or quota refusal pauses the platform for cooldown unless
the service gives a retry time. None of these account restrictions,
script errors, cancellations or application failures qualify as outages.

A new task can try another eligible target after a definitive initial
refusal before tools or response content. The workspace must still match.
Each platform and native model pair can be refused only once per job.
Pi and Codex can create a private session even for a rejected request. A fallback
starts a separate session. The next revision resumes the successful one.
For Codex a refusal counts only if the service declined every request of the
job. An answer 503 counts too, except for a provider of Codex itself or one with
`request_max_retries` above 0, where some attempts are not reported.
Revisions, connection loss, possible effects and ambiguous results require
review. A pause or failure never rolls back project changes.

### Check a service without waiting for work

Choose one recovery mode per platform. Replace the `health.recovery`
object in the default example to opt in. Script and inference checks
start after cooldown, only on affected sources. They default to a
15-minute interval, a 15-second timeout and three consecutive successes.
Checks on one platform run one at a time. The daemon records outstanding
checks before launching them, including their deadline across restarts.

```yaml
recovery:
  mode: script
  command: ./quota/check-health
  interval: 5m
  timeout: 10s
  consecutiveSuccesses: 3
```

The script follows the [account program rules](#read-an-account). Its
request contains `version: 1`, `scope` (`platform` or `model`), `platform`,
`model`, `modelId`, `executor` and the account alias when configured.
Return `{"status":"healthy"}` or `{"status":"unhealthy"}`. A missing
or malformed response cannot restore the service. A script can itself
make paid requests. Review what it does before enabling it.

> [!WARNING]
> Inference checks send real model requests and may incur costs. Enable
> them only for profiles where you authorize automatic usage.

```yaml
recovery:
  mode: inference
  interval: 15m
  consecutiveSuccesses: 3
```

An inference check uses the affected model and private credentials
in a disposable working directory. It requests a short reply without
project context, shared MCP, skills and session storage. It
requires a normal budget reservation where a metered rule applies.
For Pi it uses Bubblewrap to mount temporary settings with retries and tools
disabled. For Codex it uses a temporary home with a read-only sandbox and
stops at the first error or tool, so that one check is one request.
Local launch errors or unsupported responses cannot restore availability.

Usage shows platform states, blocked models and retry times. A manual
balance refresh never forces inference. Check the setup with
[local integration probes](../PROBES.md#executor-routing).

## Choose with a local program

A route can use its own selection policy. Add this under
`routes.development` to choose from the eligible candidates.

```yaml
selector:
  command: ./quota/select
  timeout: 10s
```

The shorthand `selector: ./quota/select` uses the default ten-second
timeout. The [account program rules](#read-an-account) apply. Aeolus
invokes the program only when it has at least one candidate. It supplies
one JSON object on stdin with these fields.

| Field | Meaning |
| --- | --- |
| `version`, `category`, `route` | Version 1 and the assignment and route keys |
| `accounts` | Accounts referenced by eligible candidates, with items, `stale`, `failed`, `checking` and observation times in Unix milliseconds. Items keep their original ISO `resetAt`. |
| `candidates` | Eligible choices in built-in order. Each has `platform`, `executor`, logical `model`, native `modelId`, `reason` and an optional `account`. |
| `candidates[].budget` | Applicable allowance, including estimated `reservation`, `reserved`, `spent`, `remaining` and `emergency` for a metered choice |
| `candidates[].health` | Separate `platform` and `model` observations |
| `candidates[].inFlight`, `executorInFlight` | Running or uncertain jobs for this native model on this platform and for this executor across models |

For example, make `quota/select` executable with the following contents.
This policy keeps the first available logical model, prefers ordinary
capacity and breaks ties by executor load, then route order.

```python
#!/usr/bin/env python3
import json
import sys

choices = json.load(sys.stdin)["candidates"]
preferred = (c for c in choices if c["model"] == choices[0]["model"])
choice = min(preferred, key=lambda c: (
    c["reason"] == "emergency", c["executorInFlight"]
))
result = {key: choice[key] for key in ("executor", "platform", "model")}
result["reason"] = "Least busy eligible executor"
print(json.dumps(result))
```

Return an `executor` and enough of `platform` and logical `model` to identify
exactly one choice. A selector may choose an explicitly allowed fallback.
A revision has only its original target. The optional `reason` is visible
in task details. Keep it to 160 characters without secrets or line breaks.

Return `{"action":"wait","retryAfter":300}` to ask again in five minutes.
The delay accepts 1 to 86400 seconds and survives a daemon restart.
During selection and pauses, the job holds neither a reservation nor
the workspace. A changed candidate snapshot invalidates the proposal.
An ambiguous or ineligible answer, timeout or program error stops the job
for review. Aeolus never passes the task text or project directory in the
request. As with account readers, use only trusted local programs.
