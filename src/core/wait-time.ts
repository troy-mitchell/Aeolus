import type { Run } from "./db.ts";

// Close each interval exactly once. Quick selector polls are not quota waits.
export function endQuotaWait(run: Run, now = Date.now()) {
  const wait = run.quotaWait;
  if (!wait) return;
  if (
    !wait.selector &&
    (!run.parent || wait.announced) &&
    Number.isSafeInteger(wait.since) &&
    wait.since > 0
  )
    run.quotaWaitMs = (run.quotaWaitMs ?? 0) + Math.max(0, now - wait.since);
  run.quotaWait = undefined;
}
