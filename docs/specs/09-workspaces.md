# Workspace coordination

The global console has no project directory. Each subject records an
execution directory and a workspace key. The directory determines where
the process starts. The key identifies shared files for coordination.

## Resolve a target

Aeolus expands a leading `~/`, requires an absolute path, resolves symbolic
links, and checks that the result is an existing directory. Directories
inside the Aeolus state or configuration directories are rejected.

When Git can report a worktree root with `git rev-parse --show-toplevel`,
the canonical root becomes the key. Otherwise the canonical directory
itself is the key. Before launching a worker, the daemon verifies that
the directory still resolves to the recorded key.

## Coordinate writers

Equal keys and ancestor or descendant keys overlap. Separate subjects
can start and resume concurrently in those directories. Each owns a
distinct native session. A user can also adopt another closed native
session there after the normal identity and activity checks.

Concurrent conversations see each other's filesystem changes. Coordinate
file ownership, staging, branch changes, builds and device use. The daemon
does not divide files or automatically create a worktree per conversation.

| Targets | Scheduling |
| --- | --- |
| Two conversations in one checkout, including a symlink or subdirectory | Run together with the same project capacity limit for delegated jobs |
| Separate conversations in nested ordinary directories | Run together with overlapping keys |
| Same native session, even from different directories | One owner |
| Overlapping jobs in one conversation | Serialize in a shared checkout |
| Uncertain process in an overlapping workspace | Resolve its outcome before admitting a new writer |
| Independent sibling worktrees | Eligible to run concurrently |

Managed worktree allocations retain exclusive ownership. Admission and
snapshot `blockedBy` use the same claims. The optional `blockedReason` is
`session`, `uncertain` or `workspace`. Account limits, named resources
and dependency reviews apply independently. Restart reconstructs ownership
from the existing runs. No schema, policy or binding conversion is required.

### Awareness of other conversations

Count other visible subjects with at least one running attempt under an
overlapping source key. A reviewing parent and its workers count once.
Exclude queued work, idle sessions and quota holds without a running worker.
The number at launch can change immediately. It cannot prove exclusive
access or detect a process outside this daemon.

An architect sees the count in the `workspace_sessions` tool description.
When nonzero, the current launch also includes a short advisory. Resume,
handoff and review recalculate it without changing the binding or mixing
project instructions. The tool takes no arguments. It checks the current
attempt and generation in one read-only transaction, then returns only
`otherActiveSessions`. Use it on demand before a possible conflict. It
cannot select a directory, access another subject's messages or issue work.
This capability stays available when delegation is off. A stale or
cancelled attempt cannot query it.

Executors receive the launch count in `AEOLUS_OTHER_SESSIONS`. Pi includes
a nonzero count in its system guidance. Command executors retain their
original task input. Neither receives an architect's MCP tools.

A [delegating parent](08-orchestration.md#serial-handoff) yields the
workspace before its child starts. This avoids a deadlock where the parent
waits for a result while the child waits for the parent's reservation.

## Parallel development

[Batch proposals](08-orchestration.md#batch-handoff) can select a Git root
by project-relative name. The daemon rejects aliases, traversal and
unregistered checkouts. An explicitly named nested repository must keep
its common Git directory inside the subject. Missing Git metadata in the
ordinary subject, detached HEAD and uncommitted changes use the existing
serial lock within the conversation. An explicitly named nested checkout that cannot be isolated
withholds the proposal for review. Its enclosing directory cannot stand
in for the selected target. A changed baseline at admission returns for review.

An active architect with batch access can use `inspect_workspace`. It
resolves the current subject from the attempt. An enclosing directory
gets a partial list of up to six registered roots within two levels.
The bounded scan skips aliases and inaccessible directories. A case-insensitive
`keyword` filters relative names before the result limit. A specific
project-relative name checks one repository directly, including deeper
roots. Discovery is read-only and only supplies planning hints. It
grants no history access. The daemon validates the selected source again
when it collects the proposal and admits work.

For a clean checkout, record the directory identity, registered Git
metadata, source branch and commit. Reserve a private directory beside
the state directory, create a unique local branch and bind the child
to its own linked worktree. The original subject and architect directory
never change. Independent jobs use the captured commit. Dependent jobs
start at the integrated revision after every accepted tip is reachable.
Each revision uses a new worker and the reviewed checkout only after
rechecking its identity and fingerprint. The review worker stamps the
checkout at receipt time. Verify that stamp on acceptance or revision,
and again before launching a replacement. Serial fallback revisions
also require the reviewed workspace to remain unchanged. Missing evidence
or unknown effects hold the decision for investigation. A failed checkout
allocation that provably started no work can receive a fresh checkout.

The architect inspects the changes, integrates authorized commits on the
development branch and checks the combined behavior. Aeolus never merges
or pushes. Acceptance requires a clean worker and target with the reviewed
tip reachable from that target. Use ancestry-preserving integration. Keep
conflicts for review. Changes to protected main or master cannot satisfy
the integration check.

Only an accepted, unchanged, unreferenced checkout qualifies for normal
Git removal. On Linux a visible local process using the checkout as a
working directory or holding an open file defers removal. Check for
references outside the transaction and revalidate state and integration
afterwards. Preserve ignored and untracked files, mount points, locks,
changed branches, uncertain work and any failed cleanup. Compare the
exact reviewed commit when removing the temporary ref. Restart reconciles
pending creation and cleanup against durable identity and process evidence.
Do not rerun ambiguous operations. Check retained branches with
`git worktree list` and `git branch --list 'aeolus/*'`.

### Deleted conversations

A deletion removes the runs that own managed checkouts. Journal the recorded
directory, branch, baseline and source in the same transaction. Release a
checkout only if it holds nothing of its own: no local, untracked or ignored
file and no commit that is missing from the branch it was created for.
Repeat the identity, mount and reference checks, use Git's normal removal
and delete the branch only at the checked commit. Wait for a worker that is
still running. Keep a checkout that stays in use for a minute, that holds
work or that cannot be verified. Name path and branch once in the console.

Worktrees share Git metadata, services, devices and external build paths.
[Declare exclusive resources](../guide/delegation.md#delegate-independent-work).
The scheduler coordinates declared usage among Aeolus workers. Git worktrees
are not a sandbox for untrusted commands.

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

The initial check allows 12,000 entries and 150 ms. If it cannot finish,
up to two background workers can inspect 500,000 entries each within
30 seconds. Git status remains bounded to one MiB per checkout. The
dispatcher preserves the session claim during a check. Independent sessions
can still edit shared files. It discards a result on cancellation, loss
of ownership or a different attempt. A stored
extended digest requires another extended check, including after restart.

A nested copy of a worktree can have a regular Git pointer whose target
no longer exists. The extended check includes the pointer and the entire
copied directory as ordinary metadata. A restored link changes the result.
The project root, malformed markers, symlink markers and Git failures
otherwise retain the normal checks. A mismatch or incomplete inspection
requires a new user decision. Even matching fingerprints cannot prove the
absence of external effects or prevent edits after verification.
