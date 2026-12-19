import { endQuotaWait } from "../../core/wait-time.ts";
import type { Run, Subject, Store } from "../../core/db.ts";
import { fingerprint } from "../recovery/workspace.ts";

export function wait(
  db: Store,
  s: Subject,
  r: Run,
  checkAt?: number,
  selector?: "pending" | "paused",
) {
  const previous = r.quotaWait;
  if (
    r.status === "waiting_quota" &&
    previous &&
    previous.checkAt === checkAt &&
    previous.selector === selector
  )
    return;
  r.status = "waiting_quota";
  r.quotaWait = {
    since: previous?.since ?? Date.now(),
    checkAt,
    workspace: previous ? previous.workspace : fingerprint(s),
    workspaceRetryAt: previous?.workspaceRetryAt,
    selector,
    announced: selector === "pending" ? previous?.announced : true,
  };
  r.progress = undefined;
  db.put("runs", r);
  if (selector === "pending") {
    db.event("delegation.selecting", r.id);
    return;
  }
  // A quick selection is silent. Announce a real wait once, including
  // a pause requested by the selector, regardless of how often it runs.
  if (previous?.announced) {
    db.event("run.quota_check_scheduled", r.id);
    return;
  }
  const message = "Waiting for an eligible executor. You can cancel this run.";
  db.entry(s.id, { role: "Delegation", kind: "status" }, message, r.id);
  if (db.run(r.parent!).notify)
    db.entry(
      "main",
      { role: s.title, kind: "status" },
      message,
      r.id,
      undefined,
      undefined,
      {
        status: r.status,
      },
    );
  db.event("run.waiting_quota", r.id);
}

export function verify(db: Store, s: Subject, r: Run) {
  const previous = r.quotaWait;
  if (!previous) return true;
  if ((previous.workspaceRetryAt ?? 0) > Date.now()) return false;
  const observed = previous.workspace && fingerprint(s);
  if (previous.workspace && !observed && !previous.workspaceRetryAt) {
    previous.checkAt = previous.workspaceRetryAt = Date.now() + 5000;
    r.status = "waiting_quota";
    db.put("runs", r);
    db.event("run.quota_check_scheduled", r.id);
    return false;
  }
  if (!observed || observed !== previous.workspace)
    throw Error(
      "Workspace changed or could not be verified during executor wait. Review the task before continuing.",
    );
  endQuotaWait(r);
  db.event("run.quota_recovered", r.id);
  return true;
}
