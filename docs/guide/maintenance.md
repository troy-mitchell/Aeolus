# Updates and recovery

## Inspect installed versions

The command line, terminal, and daemon can represent different revisions
after you update a checkout.

| Check | What it reports |
| --- | --- |
| `./bin/aeolus --version` or `-V` | Current source checkout, without starting the daemon |
| `Space h` in the terminal | Revision embedded when the terminal was built |
| `./bin/aeolus daemon status` | Revision recorded when the daemon started |

A development build might report `aeolus 0.1.0-dev (abc1234-dirty)`.
The suffix indicates staged or unstaged changes to tracked files in the
Aeolus checkout. Untracked files and changes in other projects do not
affect it. Clean stable releases display just the program name and version
on the command line. A source archive without Git metadata also omits the
revision. The daemon reports unknown Git fields as `null`.

## Update a source checkout

1. Check `./bin/aeolus status`, let work finish, and save any drafts.
2. Close the terminal and run `./bin/aeolus daemon stop`. Back up the
   complete [state and configuration directories](configuration.md#storage-and-privacy).
   Older binaries may be unable to open an upgraded database.
3. Update the source, then run the following commands. The launcher reuses
   an existing debug binary, so rebuild it explicitly.

```sh
pnpm install --frozen-lockfile
cargo build --locked --manifest-path tui/Cargo.toml
./bin/aeolus daemon start
./bin/aeolus daemon status
./bin/aeolus
```

## Recover an interrupted request

On upgrade, Aeolus preserves each subject's native session and imports
its visible history when work next starts. Older history lacks per-session
receipts. Check the original project before repeating any uncertain steps.
Schema 4 also stores quota observations and pending checks. Keep a complete
backup of the previous state if you may need to downgrade.

If the terminal disconnects, reconnect using the same `AEOLUS_HOME`.
If the daemon stopped, restart it and inspect `./bin/aeolus status`.
Compare the run and input records with the native session and actual
project changes. A missing reply does not establish that a command failed.

An `uncertain` run can keep its workspace reserved. Confirm that execution
has stopped before releasing the reservation. Follow the
[manual recovery procedure](../specs/01-runtime-and-control.md#recovery)
and request only the remaining work.

A [quota wait](configuration.md#when-all-architects-are-exhausted) releases
the workspace. Reconnect to inspect the next check, or cancel the run with
`X` in the subject. If the workspace changed during the wait, answer the
new question before the architect continues.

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

Schema 5 retains pending inbox items across clients. Schema 6 adds a
journal for local file cleanup. Schema 7 adds private executor observations,
reservations and health records. It preserves fixed assignments, private
session bindings and architect quota history. Upgrades run when opening
the state database. Back up the state before upgrading. An older release
can reject the upgraded schema.

Deleting a subject clears its links in the shared console and invalidates
the derived routing summary. Original console messages remain. Used
request IDs stay reserved to reject duplicate writes. An empty
`drafts/draft-ID.retired` marker prevents a disconnected terminal from
recreating the deleted draft. Local deletion is logical removal, with no
guarantee of erasure from database pages, other clients or backups.

If local file cleanup fails, inspect the private state directory for
unsafe links or permissions. Restart after correcting the cause. The
daemon retries only cleanup for the recorded local IDs. An interrupted
native request may already have succeeded. The daemon preserves the
local subject in that case and never resends the deletion. Check the
client and the exact session ID before requesting further action.
