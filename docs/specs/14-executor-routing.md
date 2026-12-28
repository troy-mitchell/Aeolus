# Executor routing

## Admission

The [architect](08-orchestration.md#serial-handoff) supplies a category and
an assignment. It cannot choose a platform, change credentials or override
limits. A fixed assignment binds its executor when staged. A routed
assignment captures its model order and route for the run. The daemon
selects a concrete launch just before the child acquires the workspace.
No account data enters the console or architect prompt.

1. Resolve the assignment's route or `defaultRoute`. For each logical
   model in order, try platforms in route order. Each maps the logical
   name to an exact native ID and optional reasoning effort on a
   particular executor alias.
2. Check the platform, that model on the platform, the shared account and
   the applicable budget. A blocked primary platform can activate the
   route's emergency allowance before the next model is considered.
3. A selector can choose an eligible candidate or request a wait. It
   cannot grant eligibility. No asynchronous operation holds a database
   transaction or a workspace. Recompute eligibility before committing.
4. Record the choice, reason, reservation and attempt together. Keep the
   binding through launch. A revision requires a matching completed child
   or an [eligible interruption](15-execution-supervision.md#interrupted-continuation).
   Keep its original platform, executor, model, effort and private profile.
   An incompatible configuration requires review.
5. Wait without a writer claim when no candidate is available. Check the
   request, cancellation and workspace again on wake. Never preempt a
   running process. Never replay a task on uncertain delivery or after
   possible tool effects. Preserve the evidence for review.

A temporary fingerprint read failure with an existing baseline gets one
recheck after five seconds. Missing proof, a second failure or a mismatch
returns the job for review. A stale route cannot launch. If no worker
started, a new proposal after review can adopt the running configuration
only with unchanged scope, model order and route name. The old receipt
stays pinned. A completed session that disappears during collection
gets one fresh planning turn. A fresh assignment needs its own proposal.

Reasoning effort belongs to a platform's logical model entry. A fallback
uses its own setting. The selector can choose a candidate but cannot
supply a different effort. Include an explicit effort in the policy
revision and executor binding. Preserve the previous identities for
string IDs and entries with no effort. Health and recovery probes stay
scoped to the platform and native model, independent of task effort.

An adaptive assignment has a local `maxComplexity`. Validate the ordered
effort range against the adapter on every reachable platform and model.
Include ranges in the route digest. Bound a proposed complexity to the
assignment ceiling at collection and again at admission. Use the standard
tier when omitted. Verification-only batch jobs take the minimum.
Persist the effective tier on the job and the concrete effort on the
selected target. Keep both on native revision. Legacy assignments without
a ceiling retain their fixed setting. See [task tiers](../guide/executor-routing.md#bound-effort-by-task).

For an existing waiting parent, accept an effort-only upgrade on a
confirmed user answer before its first delegation or after a settled
serial interruption. For a first delegation, verify the finished
architect attempt, session, generation and absence of prior jobs. Compare the
loaded daemon revision with disk. Removing only ranges and category
ceilings must reproduce the captured policy and previous route digest.
Never rebind a child, adopt an executor session from another revision
or change a pending group. An invalid configuration leaves the snapshot
intact and the answer deliverable.

## Observations and accounting

Account readers validate observations before they enter the routing cache.
Choose exactly one source per account. A trusted local command supplies
versioned JSON. A built-in reader has a provider and a private credential
reference. Changes in source identity invalidate cached observations.
A Copilot reader asks the SDK for account quota in a fresh process.
Preserve the configured unit. Exclude paid overages and unlimited
counters from finite allowances. A missing reset blocks distribution.

The New API reader validates the site settings, wallet and subscriptions
as one observation. The site owns billing preferences. Honor explicit
payer exclusions, preserve independent subscription IDs, and invalidate
an expired balance even when its next reset is later. Keep
each item's unit, remaining amount, optional total and reset independent.
Several platforms can share one account observation and its reservations.
Store only validated values and timestamps. Coalesce refreshes, bound
process lifetime and output, keep failed or expired observations visible
and never treat them as new capacity. An account without a spending rule
can be used for display alone.

An executor module can read the subscription that its alias is signed in to.
Use it for a platform without a configured account. The answer has the
windows of the subscription, is empty for another login and is an error when
nothing is known. An empty answer is never listed as an account and never as an
error. A failed read keeps earlier values and marks them. No budget can name
such an entry. A change of the settings or the home drops its values.

Use the first fresh observation of a local calendar day as the baseline.
Distribute the opening amount over the remaining calendar days, counting
today and excluding the reset date, with a minimum of one day. Subtract
observed consumption and in-flight reservations. Respect the time zone,
item and billing cycle, including a reset within a day. Recompute at the
next boundary. A fixed allowance, minimum remaining balance or unrestricted
policy can replace distribution. Emergency capacity multiplies the original
soft allowance once. Never multiply a hard limit or the remaining balance.

Budget checks govern starts. A native task can make multiple requests.
A reservation estimates its cost and cannot enforce an exact billing cap.
The daemon owns durable snapshots, day boundaries, reservations and health
evidence. Recovery reconciles them with the recorded attempt, including
workers still running when the daemon restarts.

## Health and recovery

Keep separate circuits for a platform and for each native model on it.
Scope evidence to the private provider configuration used for admission.
Do not credit an old worker's service observations to a changed profile.
A healthy source accepts normal work. A threshold of service failures opens
its circuit. Temporary throttling honors retry timing separately from
authentication errors, quota exhaustion and task failures. Never use model
output, compiler diagnostics or a failed balance lookup as outage evidence.

After cooldown, admit one trial at a time. Use a real assignment by default.
An explicit configuration can instead schedule a trusted script or a
minimal tool-free inference on the affected source. Only the latter mode
authorizes automatic model requests by Aeolus. Stop probing on recovery.
Count consecutive successes, restart cooldown on failure and reject stale
results. Revoke emergency eligibility for new work on recovery.
An automatic check holds the only check slot on its platform through
completion or its deadline, including when the daemon restarts. Respect
platform-wide retry times when checking individual models.

## Script boundary

Programs run as the daemon user. The user configuration owns their paths.
Resolve relative paths from the configuration directory. Pass JSON via
stdin, use bounded JSON stdout and discard raw diagnostics. Do not pass
project text, transcripts, workspace paths or credentials in the request.
A selector receives category, eligible identities, account observations,
budgets, reservations and health. Validate its answer against the same
policy immediately before dispatch. A bad script cannot silently choose
another target. Scripts are trusted local code and can access user files.

Persist a selector's requested retry time. Discard outstanding decisions
on shutdown or cancellation. A changed candidate, account observation,
load, health state or private binding invalidates the proposal. Only the
daemon can reserve the allowance and start the task. The
[selector guide](../guide/executor-routing.md#choose-with-a-local-program)
describes the request and response formats.

See [integration probes](../PROBES.md#executor-routing) for the client
capabilities used at this boundary.
