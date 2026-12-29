# Updates and recovery

## Inspect installed versions

The command line, terminal, and daemon can represent different revisions
after a build or installation change. Use `aeolus` in place of
`./bin/aeolus` for an installed build.

| Check | What it reports |
| --- | --- |
| `./bin/aeolus --version` or `-V` | Selected CLI build, without starting the daemon |
| `Space h` in the terminal | Revision embedded when the terminal was built |
| `./bin/aeolus daemon status` | Revision recorded when the daemon started |

A development build might report `aeolus 0.1.0-dev (abc1234-dirty)`.
The suffix indicates staged or unstaged changes to tracked files in the
Aeolus checkout. Untracked files and changes in other projects do not
affect it. Clean stable releases display just the program name and version
on the command line. A source archive without Git metadata also omits the
revision. The daemon reports unknown Git fields as `null`.

## Manage an installed build

The per-user installer puts the executable in `~/.local/bin`. Pass
`--prefix /absolute/path` to use a different prefix. It uses an owned,
non-shared bin directory. Leave space for both the incoming and current
packages. The [installer](../../install.sh) requires a POSIX shell, curl,
GNU tar, gzip and the usual Linux utilities including sha256sum. No compiler
is involved. It reads the version, the commit and the hashes from the
`SHA256SUMS` of the latest stable release, or of the one you name with
`--version X.Y.Z`, and takes the archives from the same version.
Checksums detect corrupt or mismatched downloads. Trust in the installer
and in `SHA256SUMS` depends on the source used to obtain them.

### Install without a network

1. Run `uname -m` on the other computer. Download `SHA256SUMS` and the
   archives for that machine from one [release](../development/distribution.md#stable-release-assets)
   into an empty directory and take it there.

   | Machine | Aeolus | Optional private Pi |
   | --- | --- | --- |
   | `x86_64` | `aeolus-linux-x86_64.tar.gz` | `aeolus-pi-linux-x86_64.tar.gz` |
   | `aarch64` or `arm64` | `aeolus-linux-arm64.tar.gz` | `aeolus-pi-linux-arm64.tar.gz` |

2. Run `sha256sum -c --ignore-missing SHA256SUMS` there. Each archive must
   report `OK`.
3. Take the installer out of the archive and run it. Add `--with-pi` for Pi.

```sh
tar -xOzf aeolus-linux-*.tar.gz runtime/install.sh > install.sh
sh install.sh --from "$PWD"
```

For v0.1.6 also download its `release.txt`. It has packages for x86_64 only.
An installed version later takes
a directory of the same kind with `aeolus update --from /absolute/directory`.

### Update an installed build

An update and a rollback keep the architecture of the installation. Computers
of both kinds that share a home directory need separate prefixes.

Check `aeolus status` and finish outstanding work before an update.
Stop the daemon with `aeolus daemon stop`. Use `aeolus update` for the
latest build, optionally with `--with-pi`, `--version X.Y.Z` or
`--from /absolute/directory`. A new build is checked before switching
the active link. An existing unrelated executable is preserved. A
running daemon, unresolved work (including a pending project question)
or incompatible database blocks a switch. Answer or cancel outstanding
requests before stopping the daemon.
If an abrupt interruption leaves a `.switch` lock in `lib/aeolus`,
check for another installer and inspect `current` and `previous` before
removing an abandoned empty lock directory. A killed installer can also
leave a `.install.` directory there. Remove it when no installer runs.
No command restarts the
daemon automatically. Start it and check `aeolus daemon status`.

Use `aeolus install pi` for the matching private Pi, or `aeolus update pi`
for the latest add-on. These also accept `--from /absolute/directory`.
The private executable stays under `lib/aeolus/pi/versions`. Existing
aliases keep their bindings. Check `aeolus pi status` and use
`aeolus setup executor` to select it for a new alias.

`aeolus rollback` switches to the previous executable only. It refuses
a newer database format and never restores older state. Check settings
compatibility before downgrading. `aeolus uninstall --yes` removes the
managed launcher and the active and previous builds after checking
their file list and contents for local changes. It preserves configuration, state, private Pi,
older archives and all other clients.

### Update from v0.1.6

The updater inside v0.1.6 looks for a file that later releases do not have.
`aeolus update` therefore ends with "Download failed. No version was
switched." and changes nothing. Finish outstanding work, stop the daemon and
run the [installation command](../../README.md#install-on-linux)
again, with `--with-pi` if you use the private Pi and with the `--prefix` of
your installation if you chose one. It keeps settings, conversations and
executor bindings, and v0.1.6 stays available for `aeolus rollback`. From
then on `aeolus update` works. `aeolus install pi` in v0.1.6 still adds the
Pi of that version.

v0.1.6 downloads under the former name of the GitHub account. That works only
while GitHub redirects the name, so prefer the installation command, which
uses the current one.

## Update a source checkout

The daemon upgrades supported databases automatically when it opens
them. For example, v0.1.4 can open a v0.1.0 database without installing
intermediate releases. Keep the same state directory to retain your
conversations. No separate migration command is needed.

1. Check `./bin/aeolus status`, let work finish, and save any drafts.
2. Close the terminal and run `./bin/aeolus daemon stop`. Back up the
   entire [state directory](configuration.md#storage-and-privacy) and
   the directory containing `config.json`. Keep the backup private.
   Include any custom locations selected by `AEOLUS_HOME` and `AEOLUS_CONFIG`
   and the directory of the [conversations in General](#conversations-in-general).
3. Update the source, then run the following commands. The launcher checks
   the release build with Cargo on startup. Prebuild to avoid waiting. With
   Web access enabled, the start also builds a changed browser client.

```sh
pnpm install --frozen-lockfile
cargo build --release --locked --manifest-path tui/Cargo.toml
./bin/aeolus daemon start
./bin/aeolus daemon status
./bin/aeolus
```

Without a backup, `./bin/aeolus daemon restart` replaces the stop and the
start. Detached workers continue. It prepares everything first and
[keeps the running daemon](web.md#build-the-client-in-a-checkout) if that fails.

The CLI checks daemon health as soon as it starts a background process.
On a slow cold start it allows up to 20 seconds for the new process to
open its socket. The extra time applies only while the child is alive
and the socket is missing or refusing connections. The CLI returns as
soon as the daemon answers. A build of the browser client is not part of
this time. After a startup error, check `aeolus daemon status` before trying
again.

### Build the browser client

A release contains the browser client. A source checkout builds it into
`web/`, which Git ignores. With the web listener enabled, the command line
runs the build before it starts a daemon and only when it is needed:

- `web/` is missing, or one of its files is missing or changed.
- The sources of the client or its lockfile in `app/` changed. Other changes
  to the checkout need no build.

`pnpm build:web` always builds. Use it to prepare an update, and restart the
daemon when it is idle. Both ways need pnpm and `flock` from util-linux. They
install the locked dependencies in `app/`, ignore local `.env` files and Expo
switches, and check the result before they use it. The first build downloads
the dependencies and takes the longest. There is no time limit. Stop it with
Ctrl+C.

A failed or stopped build keeps the previous client. The error starts with the
reason and ends with the last output of the tool. Several starts at once build
once, and the others wait. If the sources keep changing during three builds,
the command stops and asks you to try again.

The daemon never builds anything itself. It reads `web/` once when it starts.

| Situation | What you see |
| --- | --- |
| No client was built | The browser shows the command to run. The terminal, the mobile app and the API work. |
| The sources changed after the build | The daemon serves the older client. **Settings → Environment** and `./bin/aeolus web status` say so. |
| The client was built after the daemon started | The daemon serves what it read before. Restart it when it is idle. |
| "holds files that no build created" | `web/` contains something else, such as the sources of an older version. Move it, then build again. |

`./bin/aeolus doctor` checks the client that the next start would serve. The
build does not touch settings, state or what a browser has stored.

`web/build.json` identifies the sources and the files of the build. An older
version reads only the first of the two and can use the same client. A client
from before the second counts as outdated and is built once more.

Before you check out a version from before this command, delete `web/`. Those
versions keep their client's sources there.

Built-in [executor account readers](executor-routing.md#read-an-account)
use the existing schema 7 cache. A command-only policy retains its
fingerprint and cached observations when upgrading from v0.1.4.
That release rejects built-in account settings. Restore a compatible
`delegation.yaml` on a disposable copy before testing a downgrade.
Refreshing a separate command account with v0.1.4 preserves the built-in
account's cached record for a later upgrade. This check covers account
records only. Review captured assignments after changing a policy.

Reasoning effort uses optional configuration and existing schema 7
records. Old settings and model strings need no conversion. Older
clients do not support `architect.efforts` or object-valued platform
models. Finish affected assignments and retain a matching backup before
changing versions. A pending job that captured different routing rules
requires review.

Antigravity adds the `agy` architect ID and optional group data to the
existing quota record. The SQLite schema stays unchanged. Older settings
keep their enabled clients. Older daemons cannot launch `agy` and older
terminals may show only its top-level state. Keep a matching configuration
and backup before switching versions. Finish or cancel active work first.

Reply previews and workspace question IDs use optional schema 7 fields.
Resolve or decline pending previews before downgrading. Older daemons
cannot approve the new preview or check the additional workspace binding.
Reopen the original question after upgrading if it has changed.

Filtered progress notes and child captions use optional display fields.
Earlier clients ignore them. The v0.1.5 store preserves these fields on
unrelated run and attempt writes on a compatible database. Its activity
reader rejects new note frames and may record a gap. Drain active workers
and remove `architect.agentProgressSummaries` before a downgrade to
v0.1.5. Its settings parser rejects that key even when the value is false.
The database revision, work history and delivery receipts are unchanged.

Progress notes can contain paths, addresses, commands and masks. Notes from an
earlier worker stay valid and get the current masks when the daemon reads
them. A daemon of v0.1.6 or earlier rejects a note with such text and records
a gap for that attempt. The answer still arrives and no work is repeated, but
the history is marked as incomplete, and steps that need complete evidence,
such as quiet reminders between tools and the automatic handoff after a quota
limit, do not happen by themselves. Restart the daemon after an update so that
it matches new workers, and drain active workers before a downgrade. Stored
notes are readable by both versions. An older browser or phone client does not
show a note with `<`, `>`, `{` or `}`.

The label of a shell step can be any command line since the version after
v0.1.6. A daemon of v0.1.6 or earlier accepts a label with letters, digits,
spaces and `._:()-` up to 80 characters, or in its own short form such as
`git fetch …`, and shows `Running command` for an unknown one. It rejects every
other label of a running worker, which leaves a gap with the effects above and
no entry for that step. No work is repeated. Drain active workers before a
downgrade. Labels that a newer daemon already stored appear as
`Running command`.

Architect activity and client labels add optional fields to runs, attempts
and replies in schema 7. Earlier readers can omit the extra detail. A
schema 7 writer can retain these fields across unrelated edits but cannot
track a new worker's activity. Finish active turns before changing versions.

Native retry timestamps and resumed child markers are optional. On a
compatible database the v0.1.5 store preserves them when writing an
unrelated run field. That version cannot interpret a new worker's retry
or child activity. Drain workers before downgrading. Automatic recovery
applies to active or waiting runs. It does not reopen past failures.

Quiet-step reviews use the existing inbox and optional attempt fields.
An older daemon can dismiss a step-zero review between tools. This
affects only the notice and never changes ownership or delivery.
Older daemons reject `architect.idleTimeout` in settings and cannot
maintain the warning. Preserve the matching configuration and finish or
cancel active work before a downgrade.

## Model credit evidence

Per-model credit limits are optional fields on the quota and run records.
No schema conversion is required. A restart keeps confirmed refusals
and their model scope. Older writers can drop this distinction or treat
a model denial as account exhaustion. Finish pending transfers before a
downgrade and refresh usage after switching versions. A legacy denial
without a model cannot be attributed retroactively.

## Revert per-architect models

Save a private copy of your configuration before adding
[`architect.models`](configuration.md#per-architect-models). Older parsers
reject this key. Before switching back, wait for idle, stop the daemon
and restore a compatible configuration or remove the map. Keep the same
enabled clients if the older version supports them. Check the database
version separately before starting the older daemon.

Model selection reuses the existing binding field. A launch records the
requested model or `null` for client selection. Idle conversations use
the current configuration for their next launch. No bulk rewrite is
needed. A previous writer preserved the parked session, model and
delivery cursor through two restarts after removal of the map. Older
daemons can resume with that last saved model instead of applying a
configuration change. Check model availability before switching back.

## Database versions and downgrades

Several releases can share one database format. Each row shows the
format used by those releases. A daemon enables the versions above 7 on
demand.

| Release | SQLite schema | What changed |
| --- | --- | --- |
| v0.1.0 through v0.1.2 | 2 | Shared format for conversations, runs and native bindings |
| v0.1.3 | 4 | Subject work history and architect quota records |
| v0.1.4 | 7 | Inbox items, local cleanup journal and executor state |
| v0.1.5 | 7 through 10 | Held turns require 8, discussion 9 and job direction 10. |
| v0.1.6 through v0.1.9 | 7 through 12 | Batches require 11 and verification-only jobs 12. |

An ordinary batch requires schema 11 to protect sibling writers and
dependencies. The first accepted batch containing a `verificationOnly`
job requires schema 12. A schema 11 daemon could launch or revise such a
job as an edit and accept a changed checkout. The minimum version and
all jobs commit atomically. Listing tools, declining an assignment,
using serial delegation or rolling back admission leaves the previous
version intact.

Older daemons refuse to open a database above their supported version
even after the jobs finish. Preserve a consistent backup before using batches.
Test a downgrade on a copy of the earlier backup and reconcile any later
changes before switching. Never lower a marker or overwrite newer work.

Opening schema 7 and sending ordinary messages outside delegation or
answering questions keeps version 7. The first accepted native [Ctrl+X or Ctrl+E](terminal.md#send-during-a-project-turn)
request commits version 8 with the input and receipt. This also applies
to messages automatically held during delegation, including console sends.
Schema 8 daemons predating automatic queueing still deliver held turns.
They can omit the console copy of the result. Check the project transcript.
Daemons through schema 7
cannot coordinate the ordered queue or interpret an interrupted command.
They refuse both reading and writing after this change, even when the
queue has drained. Keep the backup from before first use for a downgrade.

The first accepted [clarification or supplement](terminal.md#answer-a-question)
commits version 9 with the reply. Daemons through schema 8 could send it
as a decision and lose the original question. Both reading and writing
therefore require a schema 9 daemon after first use. Opening the dialog,
declining and submitting an invalid answer leave the version unchanged.
Restore a backup for downgrade. Never lower the database marker.

The first accepted Ctrl+X during delegation commits schema 10 with the
user request. Earlier daemons cannot retire a pending decision or enforce
the resulting takeover. They refuse the database even after the job ends.
Back up before use. Opening a project and rejecting a stale request leave
the marker unchanged.

[Adaptive effort](executor-routing.md#bound-effort-by-task) adds optional
job and policy fields at the existing schema revision. Old jobs keep
their captured targets. On a reply to a question before the first
delegation, the daemon checks that the same architect session has
settled and no earlier job exists. After a serial interruption, it
requires a confirmed worker stop with known effects. At either point
it can enable newly added effort ranges for fresh work. The rest of
the policy must match exactly, including any fixed effort. A change
to the routing revision prevents resuming the old executor session.
The architect keeps its conversation. Earlier daemons reject the new YAML keys and
cannot admit an adaptive job against an older routing digest. Finish
pending work before restoring the prior configuration for a downgrade.

On a disposable schema 7 database, an earlier writer preserved a pending
answer during an unrelated edit. After enabling schema 8 the same writer
refused the database both before and after queue promotion. The original
rows and database bytes were unchanged. Use a matching terminal and
daemon to see the new controls.

[Turn history](terminal.md#read-project-history) adds a first-start
timestamp and an index of attempts with activity at the existing schema
revision. Old records stay intact. On a disposable database, an earlier
schema 7 writer preserved the timestamp and an explicit architect limit
during an unrelated edit. Its activity write updated the index. Two
subsequent restarts kept the same history boundary. An older terminal
can omit the labels.

The [per-conversation delegation switch](delegation.md#turn-delegation-off-for-one-conversation)
adds an optional subject field at the existing schema revision. An older
daemon ignores it and delegates according to `delegation.yaml`, as it did
before. On a disposable database, the v0.1.5 store kept the field through
a conversation rename and a native session rotation. The current daemon
then honored it. Turn the switch back on before a downgrade if the
conversation must not delegate in the meantime. A run continued after a
withheld proposal carries an optional `withheldProposal` mark. The v0.1.5
store keeps it, and an older daemon relaunches that continuation with its
generic "Continue the interrupted request" direction instead of the
switch direction. Jobs withdrawn by the switch are ordinary failed jobs
with a `not_started` interruption, which older versions already read.
New records mark this interruption with `withdrawn`. Earlier switch records
remain readable. Batches keep their existing schema 11 or 12 requirement.
Older development builds can ignore the optional `completedByArchitect`
evidence and process pending reviews in arrival order. Finish or cancel
active batches before changing to one of those builds.

A native background review uses the existing continuation flag and an
optional `nativeReview` run field. A v0.1.5 writer preserves the marker
during an unrelated write. It supplies only the generic continuation
instruction when launching work. It treats an unreviewed worker exit as
a failure. Finish or cancel these reviews before downgrading. A worker
that was already running keeps its original protocol until it exits.

Background command counts are optional on the run and attempt. A v0.1.5
writer preserves the count across unrelated edits on compatible databases.
Finish active attempts before downgrading. Older activity readers treat
new command frames as gaps. Already running workers that lack the signal
cannot report a count. A quiet reminder keeps its read address across an
upgrade. Older daemons may again list the reminder as unread.

Read addresses for complete live replies are optional. The current
daemon keeps acknowledgements on the active attempt across restarts.
A v0.1.5 writer preserves them on an unrelated run update. A downgrade
during an active turn can restore the old notification behavior when
that turn settles. Existing inbox items retain their original IDs.

Replies now enter the conversation while a turn is still running. The
schema stays at 7. The daemon adds an index and a trigger to the database,
and earlier versions work with both. Turns that have finished need no
conversion. For a turn that is running during the change:

| Versions | What you see |
| --- | --- |
| Earlier worker, new daemon | As before, at most the latest reply appears early, as a **Reply preview**. All replies enter the conversation when the turn ends, with that time. There is one unread notice. |
| New worker, earlier daemon after a downgrade | Replies that were already posted stay. A development version also shows the latest one as a preview. When the turn ends, the earlier daemon adds every reply again, mirrors background updates into the console and creates one unread notice for each answer. Version 0.1.6 does the same for background updates and forgets which replies you had read. The turn itself ends normally. |
| Earlier client, new daemon | Each reply appears once, as part of the conversation. The earlier terminal shows **Running** instead of **Background work**. It cannot report a background update as read before the turn ends. |
| New client, earlier daemon | The latest reply is a **Reply preview**, as before. |

To avoid the duplicates, let running turns finish before a downgrade.

A question asked during native background work now appears at once. The
stored data and the schema are unchanged; the worker writes optional fields
that older daemons ignore. For a turn that is running during the change:

| Versions | What you see |
| --- | --- |
| Earlier worker, new daemon | As before, the question appears only when the client exits. An update to it or an answer to it while the work continues ends the turn as **Needs review**. |
| New worker, earlier daemon | Updates and answers no longer end the turn as a conflict. Usually the question does not appear early, as before. If no plain reply preceded it, it appears early as an ordinary background reply without a notice. If it appeared early, or other replies followed it, it can appear a second time as the question when the turn ends. |
| New worker, new daemon | The question appears once, with a notice, and becomes the waiting question in place. |

The optional `previousSession` marker on native child rows needs no
database upgrade. A v0.1.5 writer preserves it across unrelated edits.
Older snapshots and already running workers can lack the marker.
Their unknown rows stay **Unconfirmed**. Finish active attempts before
downgrading because an older activity reader can treat an unfamiliar
field as a gap.

The development version keeps schema 7 for individual reminder visibility.
Older clients can show an ignored decision as pending. The original
question or confirmation still needs its own response. After reconnecting
to an updated daemon, use `Space n` then `g` to review ignored reminders.
Avoid downgrading during active [supervision](../specs/15-execution-supervision.md#compatibility).

For example, v0.1.4 can open a v0.1.3 database. It keeps existing
session bindings and pending questions. Opening the upgraded database
with v0.1.3 fails because that release accepts schemas only through 4.

To return to an older release, stop the daemon, preserve the current
state separately and restore the matching pre-upgrade backup of state
and configuration. Changes since the backup stay in the newer copy.
Never lower the database version by hand or try an older binary on the
only copy. Restoring Aeolus state cannot undo work in project directories
or external clients. Check that work before sending another request.

## Recover an interrupted request

On upgrade, Aeolus preserves each subject's native session and imports
its visible history when work next starts. Older history lacks per-session
receipts. Check the original project before repeating any uncertain steps.

If the terminal disconnects, reconnect using the same `AEOLUS_HOME`.
If the daemon stopped, restart it and inspect `./bin/aeolus status`.
Compare the run and input records with the native session and actual
project changes. A missing reply does not establish that a command failed.

An `uncertain` run can keep its workspace reserved. Confirm that execution
has stopped before releasing the reservation. Follow the
[manual recovery procedure](../specs/01-runtime-and-control.md#recovery)
and request only the remaining work.

A [parked quota wait](configuration.md#when-all-architects-are-exhausted) releases
the workspace. Reconnect to inspect the next check, or cancel the run with
`X` in the subject. If the workspace changed during the wait, answer the
new question before the architect continues.

During **Client quota wait** a live client still holds the workspace.
Reconnect to that run to inspect its retry. Avoid starting another writer.

**Still running, connection lost** means that the process between Aeolus and
the client is gone while the client goes on. Aeolus cannot show its progress
or send it a message. Wait until it ends, or stop it yourself. An early
confirmation is refused and names its process ID. After its exit the state
changes to **Needs review**. Confirm the run, and the conversation continues
in its native session.

### Review an uncertain run in the terminal

Open the affected subject from `Space n`. In NORMAL mode, press `Space r`
to inspect the run ID and cause. Check the native session, processes,
and project changes. Press Esc to leave the reservation in place. Only
after confirming execution has stopped, press uppercase `Y` to mark the
run failed and release the workspace. Other queued tasks may start.
Aeolus keeps the draft and does not resend it. A waiting question instead
expects a normal reply.

## Set the project version

For maintainers preparing a release, run `pnpm version:set 0.1.0` from
the repository root. To start a subsequent development cycle, use a
prerelease version such as `pnpm version:set 0.2.0-dev`. Use an exact
semantic version without a leading `v`.

The command updates `package.json`, `tui/Cargo.toml`, and the Aeolus entry
in `tui/Cargo.lock`. Review the diff and run the [test suite](../PROBES.md).
Commits and tags remain separate steps. Rebuild from the clean release
commit to embed the intended revision without a `-dirty` suffix.

## Session removal

| A deletion removes | It keeps |
| --- | --- |
| Messages, runs, results, notices and saved bindings | The project directory, its Git history and your branches |
| Linked console messages and the console's summary | Console text that mentions the project without a link |
| Drafts, temporary files and executor sessions | Worktrees with unmerged commits or local files |
| Managed worktrees without work of their own, with their temporary branch | Usage and quota records, which contain IDs and no text |
| The folder of a conversation in General, if it is empty | That folder with everything in it, if it has files, and the shared `NOTES.md` |
| Native sessions that Aeolus started, when a client deletes the conversation directly | Native sessions that you opened yourself and connected, unless you choose otherwise. All Antigravity sessions. All of them after a deletion in the console, unless you include the current one. |
| Files that Claude Code keeps for such a session: transcripts, also of subagents, tool results, file snapshots, tasks, uploads, mods, environment and debug log | Data that Claude Code does not keep by session: prompt history, pasted text, plans, usage reports and remote control logs. Its temporary files outside the profile directory. |
| | Backups, and the contents of freed database pages until SQLite reuses them |

A client that supports direct deletion also discards queued messages, open
questions and quota waits, and says how many. It refuses running or uncertain
work. The result is the same as for a deletion that the console confirmed.

Deleting a subject erases the console messages linked to it and resets
the derived routing summary. The message that confirmed the deletion
stays, and so does text that mentions the project without a link. Used
request IDs stay reserved to reject duplicate writes. An empty
`drafts/draft-ID.retired` marker prevents a disconnected terminal from
recreating the deleted draft. Local deletion is logical removal, with no
guarantee of erasure from database pages, other clients or backups.

If local file cleanup fails, inspect the private state directory for
unsafe links or permissions. Restart after correcting the cause. The
daemon retries only cleanup for the recorded local IDs. A worker that is
still running can delay the cleanup until it exits. An interrupted
native request may already have succeeded. The daemon preserves the
local subject in that case and never resends the deletion. Check the
client and the exact session ID before requesting further action.

The private logs of executor sessions are below
`executors/pi/ALIAS/sessions`. A console message names each worktree that
stays. You can also find it with `git worktree list` in the project.

A direct deletion asks each client once to delete its session, after the
local records are gone. If that fails, a console message names the client,
the session ID and the reason. The session is open elsewhere, the client is
disabled or uses another profile, the project directory changed, or no answer
arrived. Aeolus does not try again and does not offer the session for
adoption. Close it and delete it in its own client. For Claude Code, search
`~/.claude` for the session ID. A link among its files also stops a deletion,
before anything is removed.

The table `deleted_subjects` holds the ID, time and title of each deleted
subject. The daemon refuses these IDs from then on. It clears a title after
30 days, at the next start or within an hour. The table needs no conversion
and leaves the database version unchanged.

The table `deletion_journal` lists work that a deletion still has to
finish: files, scratch directories, worktrees, native sessions and folders in
General. A native session that could remain keeps a row with its ID, so that
Aeolus does not offer it. Otherwise the table is empty most of the time. It needs no
conversion either.

v0.1.6 can open the same state. It ignores both tables and finds no erased
text. It removes the files it knows. It can offer a native session whose
deletion is pending. If you connect it there, the current version leaves it
alone. The current version removes the rest when it starts again.

A deletion made by v0.1.6 or earlier leaves the console messages in place and
records no ID. After an upgrade those messages stay visible. The console
model no longer receives the ones that started, answered or
cancelled work, or the requests they used. Aeolus cannot recognize older
direct answers about a deleted project, so the model can still see them.

## Names of conversations

Aeolus [checks an automatic name](terminal.md#name-a-conversation) after ten
more answered messages. The count is an optional `titleTurns` field on the
subject, next to an index. Both leave the database version unchanged and need
no conversion. Existing conversations start to count after the update, so it
causes no requests by itself. A restart and a new native session keep the
count.

While the console module is off or no fast model is configured, the count goes
on without requests. When they return, each conversation that is due gets one
request, one after another.

v0.1.7 and v0.1.8 open the same state. They ignore the field, ask for no
refresh and keep the count, but do not add to it. A name that you gave with a
client stays there. The current version goes on with the count after the next
update. Earlier versions have no rename command for clients. Rename in their
console instead.

## Archived conversations

The archive needs no conversion and leaves the database version unchanged.
Each archived conversation has a mark, and the table `archive_check` holds the
time of the last check. Set `archive.afterDays` to `0` to stop further
archiving. This restores nothing.

v0.1.6 can open the same state. Before you start it, remove the `archive`
section from `config.json`, because it rejects unknown settings. It hides
archived conversations completely and has no list of them. Ask its console to
restore one by title. The current version treats that as a restore, so it does
not archive the conversation again at once. v0.1.6 archives nothing by
itself. It refuses to answer an open question about an archived conversation.
Decline it there or answer it after the next update.

If the clock of your computer was wrong, Aeolus waits seven days before it
archives anything. To see when it last looked, read `at` and `hold` in
`archive_check`. Both are Unix milliseconds.

## Codex executors and homes

A [Codex executor](delegation.md#use-codex-cli) and a
[home for the architect](configuration.md#home-of-the-architect) need no
conversion and leave the database version unchanged.

Until v0.1.9 a `CODEX_HOME` in the environment of the daemon chose the home
of the architect. It no longer does. If you relied on it, set
`architect.homes.codex` to the same path before the first start. Otherwise the
project conversations of that home stop with "Native profile changed". Nothing
is lost, and the setting brings them back.

v0.1.9 opens the same state. Before you start it, let running jobs finish and
remove `architect.homes` and every executor with `"adapter": "codex"` from
`config.json`, together with the platforms and assignments that name them.
It refuses the first with "Invalid architect configuration" and the second with
"Unknown executor adapter". Finished jobs keep their reports. It does
not know the directories below `executors/codex`, so deleting a conversation
there leaves the sessions of its Codex jobs behind. Remove them by hand.

## Conversations in General

The folders and `NOTES.md` are in `~/.local/share/aeolus/general` or in the
[directory you chose](configuration.md#conversations-without-a-project), not in
the state directory. Include that directory in a backup. If a folder is
missing, its conversation cannot continue. Restore it at the same path.

Nothing is converted and the database version stays the same. The mark for
General and the last line of a turn are optional fields in the existing
records.

v0.1.8 can open the same state. Before you start it, remove the `general`
section from `config.json`, because it rejects unknown settings. It shows
conversations in General as ordinary projects, one for each folder, and goes
on with them. It does not mention `NOTES.md` to them. If the General
directory is inside a Git repository, v0.1.8 refuses to continue these
conversations with "Configuration or workspace changed". It keeps the new
fields, so everything is back after the next update. An open question of the
console for a project stays valid too. v0.1.8 accepts a chosen project whose
path has no spaces, and may ask again for the others and for General. An
empty folder stays when v0.1.8 deletes its conversation. Remove it by hand.

## Browser and language options

v0.1.7 gave conversations icons and colors. The current version shows none
and suggests none. It keeps the ones in the subject records and passes them
on, so a v0.1.7 app shows them as before, without its **Conversation icon**
setting. After a downgrade v0.1.7 finds them in the database. A conversation
that never had an icon gets the default there. Nothing is converted, and the
database version stays the same.

The table `preferences` holds the layout of the usage that you chose. It leaves
the database version unchanged and needs no migration. v0.1.7 opens the same
state, ignores the table and keeps it for the next update. A browser or app
connected to v0.1.7 starts with the overview and forgets another choice when
it is loaded again.

The new client requires no SQLite migration. With no new settings, the
daemon keeps English labels and the Unix-only listener. Older strict
configuration readers reject the optional `ui` and `web` sections. Remove
both before downgrading, leaving project and provider settings in place.
Keep the token private even while the listener is disabled. A previous
daemon can ignore a per-subject reasoning preference. Check the configured
effort before resuming work on an older release.

A snapshot can tell a client [what became of its
commands](../specs/07-event-delivery.md#ask-for-receipts). It reads the records
that every version has kept, so nothing is converted and a downgrade loses
nothing. Only the answer to an inspection question now records the ID of its
message as well. An earlier daemon ignores the question of a newer app, which
then waits for the ordinary answer. An earlier app does not ask.

The browser and the app keep a message in their own storage until the daemon has
it, apart from the draft. A newer client takes over an unconfirmed message that
an earlier one left. An earlier client does not show those of a newer one, so
settle every message marked **Not confirmed** before a downgrade. They stay in
the storage and appear again after the next update, unless you sign out of the
browser.

The optional [remembered browser](web.md#remember-a-browser) registry
`web.devices.json` belongs to the Web listener. Version 1 readers and
writers support the same private file format. It is created only on
enrollment. Earlier daemons ignore it, still support `web.token` and
cannot authenticate device grants. An unchanged, unexpired grant works
again after upgrading with the same listener and token. Protect backups
as private state. Restoring an old registry can restore a revoked grant.
Rotate the token after restoring an untrusted or stale backup.

An unsafe, malformed or unsupported registry disables device enrollment
and device login while keeping the primary token usable. Stop the
daemon at idle and check file ownership, mode 0600 and the daemon
version. To reset all grants, move the file to a private backup while
stopped and start the daemon again.
