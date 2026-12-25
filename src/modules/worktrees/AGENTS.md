# Managed Git worktrees

Own path, branch, baseline, integration and cleanup proofs for batch jobs.
The [dispatcher](../../control/AGENTS.md) owns admission and worker state.

- Accept only a validated repository under the subject. Refuse aliases, ambiguous registrations and private state. Never accept a branch or worktree path from a model.
- Keep discovery bounded, read-only and scoped to the current subject. Report untrusted relative candidates only. Check source eligibility again at collection and admission.
- Persist ownership before checkout. On recovery verify the recorded directory, process birth, registration and branch. Do not recreate an uncertain checkout.
- Keep ignored files, untracked changes, failed integrations and active references. Use Git's normal non-forced removal only after an accepted review and reachable commit. Do not merge, push or reset.
- After a deletion the journal replaces the run. Release only a checkout without local, ignored or unmerged work, and report the rest once. No review exists, so never treat a clean tree with its own commits as finished.
- Bound Git probes, disable hooks for management and keep lengthy operations outside write transactions.

Run `node --test tests/{worktrees,batch-runtime,parallel,deletion}.test.ts`. Cover alias substitution, dirty trees, cancellation, restart, dependency admission and skipped cleanup. See the [workspace contract](../../../docs/specs/09-workspaces.md).
