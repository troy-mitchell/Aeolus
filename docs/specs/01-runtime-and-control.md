# Runtime and control

The daemon owns the SQLite database, validates commands, and launches workers.
Run `./bin/aeolus daemon` in the foreground for startup diagnostics.
See [configuration](02-capability-hub.md) for paths and permissions.

## New work

All transports use the same local admission check inside the command
receipt transaction. A fresh console request, explicit project or idle
subject turn requires an enabled console with configured Fast and the
local default and selected architect clients. A missing prerequisite
returns a setup command before recording the message. A direct turn
does not call Fast to route the text. The check does not contact providers.

This tightens admission for installations that previously used direct
messages with the console disabled. Restore the required roles with
[setup](../guide/setup.md) and restart when idle. No state conversion is
required. Existing receipts still replay, admitted turns can settle and
recover, and the user can read history, answer questions, deliver input
to an active turn and cancel. Older installations retain their former
admission rules when reading the same records.

## Ownership and persistence

One daemon owns a state directory. At startup, a transaction compares the
recorded PID and process birth time with Linux process information. A live
owner prevents another daemon from taking over. PID reuse alone does not
establish ownership.

The store uses SQLite in WAL mode. It persists subjects, runs, attempts,
native inputs, session history, console exchanges, transcript entries,
command receipts, and events. Nested transactions use savepoints. Read the
schema in `src/core/db.ts` and the console summary definition in
`src/modules/mainstage/context.ts` before changing storage.

The store checks SQLite's `user_version` and applies outstanding migrations
in the ownership transaction. Schema 5 links pending inbox items to their
transcript entries. Schema 6 adds the local cleanup journal. Schema 7
stores executor observations, reservations and health separately from
architect quota. These revisions are independent of the package version.

Check the version before selecting WAL and check again inside the write
transaction before creating tables or claiming ownership. Refuse a newer
database without changing its format. The first accepted interrupt or held
turn advances the version to 8 with its command receipt. This protects
the [delivery states](07-event-delivery.md#submit-commands) across a
restart. See [downgrades](../guide/maintenance.md#database-versions-and-downgrades)
and the [compatibility policy](../development/compatibility.md).

The first successful open with [turn history](16-architect-turns.md#questions-and-history)
records one Unix millisecond timestamp in `turn_history`. The ownership
transaction also indexes the run ID of attempts with structured activity.
These additions preserve the schema revision. Derive display labels on
snapshot reads. Leave existing runs and the event cursor intact.

A successful command receipt identifies an accepted action. Check the run
and its inputs for execution and delivery outcomes. See the
[local protocol](07-event-delivery.md) for retry semantics.

The dispatcher owns the [deletion](12-session-management.md#archive-and-delete)
of a subject. One transaction checks the confirmation, removes the rows and
records the tombstone, the receipt and the remaining work in
`deletion_journal`. The dispatcher works through the journal on its ticks and
at startup. A restart repeats a step only where a repetition is harmless.

The dispatcher also [archives](12-session-management.md#archive) subjects
without recent activity, with or without the console module. It looks for them
once per hour and then changes at most one per tick, in a transaction of its
own that reads everything again. It pauses while the console routes a request.
The table `archive_check` stores the time of the last check and the end of the
waiting period.

## Run states

| State | Meaning | Next action |
| --- | --- | --- |
| `queued` | The dispatcher has work to start. | Check the pending session, dependencies or resource limits. |
| `running` | A worker attempt has been recorded. | Observe receipts, progress, and the final outcome. |
| `waiting_quota` | All eligible architects are blocked or preflight needs confirmation. The workspace is free. | Wait for fresh availability, refresh eligible clients, or cancel. |
| `waiting` | A question blocks further work. | Answer the current question or cancel. |
| `delegated` | A child owns the next step. | Wait for the child report or cancel the parent. |
| `uncertain` | The daemon cannot establish the outcome safely. | Check the process and workspace before resolving. |
| `completed` | The run returned a successful outcome. | Inspect the result and verify the work. |
| `failed` | Execution failed or a stopped run was resolved. | Review the failure and any partial changes. |
| `cancelled` | Cancellation completed. | Check for changes already made. |

A run can have several attempts. Answering a question and reviewing a child
report both resume the parent through the dispatcher. A fresh attempt keeps
its own identity and worker files.

## Workers

Before launch the daemon records the attempt, subject, and native session.
It starts a detached worker in the subject directory and sends the invocation
specification through stdin. The worker owns the child process lifecycle.
It publishes process identities, progress, input states, and a final outcome
under `workers/` in the state directory. It uses temporary files and rename
for atomic receipts and appends complete observation frames separately.
A file that cannot be written, for example on a full disk, never ends the
worker. It keeps the latest content of each file, tries again while the
client runs and publishes the final outcome only after everything else.
It waits for space as long as the state directory exists.
The worker includes the expected byte count in its terminal result when
it observed native evidence. Missing frames, a short file or an unreadable
record leave a gap in the subject history. Only the daemon updates the database.

An executor that supports [activity](15-execution-supervision.md#activity-evidence)
appends bounded records to its own `workers/<attempt>.activity` file. The
worker never writes that file. The daemon reads complete lines from a
saved offset on each observation tick and keeps a summary on the attempt.

A quiet delegated attempt can receive a [restricted inspection](15-execution-supervision.md#read-only-inspection).
The daemon rechecks run ownership and progress before acting on a reply.
An approved stop publishes `.interrupt` for this attempt and preserves
partial work for review. The workspace remains reserved until exit is
established. A worker that issues an interrupted continuation includes
a workspace fingerprint in its final receipt.

Cancellation asks the worker to stop the process group. A result already
published can win a race with cancellation. Cancellation prevents subsequent
handoffs. Commands may have changed external state before they stopped.

## Recovery

1. Run `./bin/aeolus daemon status` and `./bin/aeolus status`. If the daemon
   stopped, restart it with the same state directory. It reconciles existing
   attempts before scheduling more work.
2. For a missing receipt, compare the run and input IDs, the native session,
   running processes, and actual project changes. Avoid repeating a request
   while delivery or execution remains uncertain.
3. For an `uncertain` run, **only after confirming execution has stopped**,
   run `./bin/aeolus resolve "$RUN_ID" --confirmed-stopped`. This records a
   failed outcome and releases the reservation. It cannot undo a change or
   terminate an external process.
4. Review outstanding work and explicitly request only the remaining steps.

Before upgrading, let work finish, stop the daemon, and back up the entire
state directory and configuration. A newer database schema can prevent an
older binary from opening it. When upgrading old state, inspect any work
that the migration marks uncertain.

### Late results and reservations

When a worker disappears, the daemon retains its workspace and watches the
original attempt for a final result, including after restart. A late result
is reconciled once. A published result with ambiguous delivery remains
uncertain. A manual confirmation cannot supersede a pending late result or
release a known live worker or child. Check the workspace independently
because detached descendants may outlive either process.

A client can go on for hours after its worker disappeared. The daemon cannot
connect to it again. While its process group exists, the run stays
`uncertain` with `clientAlive: true` and clients show **Still running,
connection lost** instead of **Needs review**. The daemon checks it on every
tick and drops the field when the client has ended. The field is for display.
A confirmation checks the processes itself and names the one that still runs.

Run records can include an `issue` such as `worker_lost`, `launch_failed`,
`process_alive`, `timeout`, `conflicting_reply`, or `delivery_unknown`.
Use the run status to decide whether intervention is required.

### Subject work records

Schema 3 adds a private sequence of work records per subject. The daemon
assigns positions in observation order, independently of UI event numbers.
It stores input delivery state, attributed statements, tool identifiers,
outcomes, job IDs and interruptions. Statements are claims. A tool start
without its result leaves an open question about effects.

The worker appends filtered observations to a private attempt file. The
daemon commits complete frames and their byte offset together. Replay of
a source ID cannot duplicate a record. A broken frame at termination leaves
a gap. This path adds no inference and does not publish project evidence to
the console. Treat the entire state directory as sensitive. Filtering
common credentials cannot detect every secret in user or assistant prose.

### Credential masks

`src/contracts/redact.ts` is the one filter for work records and for text
shown to a person. It replaces a recognized credential by `***` and keeps
every other character. Paths, URLs, names and commands stay readable. It
follows the rules of Hermes Agent at a pinned commit and recognizes:

- tokens with a known prefix, JSON Web Tokens, bot tokens and webhook URLs.
- private key blocks, also when one end is missing or all is on one line.
- values after a secret name in `KEY=value`, `key: value`, JSON, headers,
  cookies, connection strings, URL queries and command options.
- a password in the user part of a URL.

A bare word after a label in prose, as in `The password is example`, has no
such shape and stays visible. So does `password=example` in the middle of a
sentence, while `DB_PASSWORD=example` is masked. The value of a name like
`token` has to look random, because such names also label limits and caches.
Variables, placeholders and paths are no credentials. Masking masked text
changes nothing. Records of v0.1.6 and earlier have `[redacted]` in place of
a label and its value. They stay as they are.
