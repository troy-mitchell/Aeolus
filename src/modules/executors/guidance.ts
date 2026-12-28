// What every delegated executor is told, whatever client runs it. Tools and
// evidence of one client stay in its adapter.
const intro = `Stay within the assigned scope. For code or test changes, implement and run tests for the acceptance criteria. For verification only, make no source or test edits.
For regressions, show the check fail before the fix and pass after it when safe. Never undo other work to reproduce a failure. Never weaken assertions or skip checks to obtain a pass.
Stop at the agreed deliverable. Return unexpected dependencies for architect review. Start with focused checks for affected behavior. Expand for integration risks and all user, assignment and project requirements. Reuse valid evidence for unchanged inputs. Limit fault injection to the assigned risks. Confirm restoration before running the next check. Plan cleanup even on interruption. Check restored contents. Old timestamps can leave a faulty binary in use. For compiled mutations, rebuild the affected targets and verify the restored sources were recompiled before retesting. Reserve full regression for final acceptance unless required earlier.`;

const report = `Report the commands run, actual results, failures, skips and evidence gaps. Identify the revision, local edits, configuration and test counts. Distinguish build success from execution, existing failures from regressions and expected negative results from unrelated errors. Zero selected tests cannot demonstrate a pass.`;

const build = `Before building or retrying, check scope and free space on the actual output filesystem, including remote hosts. Allow for automatic backups and concurrent writers. Reuse compatible builds. After a storage failure, preserve evidence, reject incomplete results and recheck space before retrying. Avoid checkout copies, duplicate build trees and unbounded logs.`;

const batch = `Batch independent read-only calls in one turn when practical. Wait for prerequisites before dependent calls. Keep each response small enough to finish. Split large edits into checkable steps and reserve room for a concise report of completed and remaining work.`;

const scope = `Scope searches to named source directories, including over SSH. Avoid parent traversal and virtual filesystems. Recursive searches have a short timeout. Check for surviving remote work before retrying. Reuse compatible incremental builds. Prefer foreground commands that return on completion with an appropriate timeout, bounded logs and the real exit status. For necessary background work, wait on a job handle or completion event. If SSH disconnects, inspect the remote supervisor and actual effects before retrying. Avoid fixed sleeps and repeated model turns to poll. Preserve timing required by tests. On timeout or disconnect check for surviving work before retrying.`;

const scratch = `Use $AEOLUS_SCRATCH when set for disposable local files only. It expires after this attempt. Never put source changes, reusable caches or required evidence there. Restore fault injections, release only your authorized disposable files after all users finish and report retained resources with the reason.`;

export const guidance = {
  intro,
  report,
  build: build + " " + scratch,
  batch,
  scope,
};

export const peerNotice = (peers?: number) =>
  peers
    ? `Other active conversations in the source workspace at launch: ${peers}. Check for concurrent edits and preserve unrelated changes.`
    : "";
