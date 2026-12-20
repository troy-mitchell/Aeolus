# Workspace coordination

The global console has no project directory. Each subject records an
execution directory and a workspace key. The directory determines where
the process starts. The key determines which writers may run together.

## Resolve a target

Aeolus expands a leading `~/`, requires an absolute path, resolves symbolic
links, and checks that the result is an existing directory. Directories
inside the Aeolus state or configuration directories are rejected.

When Git can report a worktree root with `git rev-parse --show-toplevel`,
the canonical root becomes the key. Otherwise the canonical directory
itself is the key. Before launching a worker, the daemon verifies that
the directory still resolves to the recorded key.

## Coordinate writers

Equal keys conflict. An ancestor key also conflicts with a descendant key.
A running or uncertain writer reserves its workspace. Resolve ambiguous
execution before releasing that reservation.

| Targets | Scheduling |
| --- | --- |
| Two packages in one Git checkout | Serialize at the common worktree root |
| A directory and a symlink to it | Serialize at the resolved path |
| A non-Git directory and its subdirectory | Serialize because the keys overlap |
| Independent sibling worktrees | Eligible to run concurrently |

A [delegating parent](08-orchestration.md#serial-handoff) yields the
workspace before its child starts. This avoids a deadlock where the parent
waits for a result while the child waits for the parent's reservation.

## Parallel development

For independent edits, create separate Git worktrees and send each request
through the console with its worktree path. Review and integrate changes
explicitly. Worktrees can
share Git metadata, services, and external outputs. Workspace checks
coordinate Aeolus workers only and cannot isolate these shared resources.

Automated worktree management is a future option. It would need to record
the base revision and owner, retain unfinished changes after failure, and
verify the combined result before cleanup. v0.1 leaves branch creation,
integration, and removal to the user.

## Resuming after a quota wait

A run waiting for quota keeps its subject but releases its workspace.
The daemon compares the canonical checkout and a local fingerprint before
launching another writer. For Git projects it includes branch, revision,
index and worktree status plus metadata for changed and untracked files.
Ignored paths are outside this comparison. For ordinary directories it
walks entries without following symbolic links. At each checkout or linked
worktree it switches to Git status, including untracked nested checkouts
with a revision. Ordinary sibling files still participate in the digest.
Only a digest is retained. On a transient read failure with an existing
baseline the architect retries once after five seconds. Restart preserves
the deadline. Missing baselines and real differences require confirmation.
Older daemons may ask again when comparing a previous directory digest.

The check is bounded to 12,000 entries, one MiB of Git status and a short
local time limit. A mismatch, an unsupported nested repository or a failed
check requires a new user decision. Even a matching fingerprint cannot
prove the absence of external effects or prevent edits after verification.
