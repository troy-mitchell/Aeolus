import type { Run, Subject, Store } from "../../core/db.ts";
import { fingerprint } from "../recovery/workspace.ts";

export function wait(db: Store, s: Subject, r: Run, checkAt?: number) {
  if (r.quotaWait) {
    if (r.quotaWait.checkAt !== checkAt) {
      r.quotaWait.checkAt = checkAt;
      db.put("runs", r);
      db.event("run.quota_check_scheduled", r.id);
    }
    return;
  }
  r.status = "waiting_quota";
  r.quotaWait = { since: Date.now(), checkAt, workspace: fingerprint(s) };
  r.progress = undefined;
  db.put("runs", r);
  const message = "Waiting for an eligible executor. You can cancel this run.";
  db.entry(s.id, "Delegation", message, r.id);
  if (db.run(r.parent!).notify)
    db.entry("main", s.title, message, r.id, undefined, undefined, {
      status: r.status,
    });
  db.event("run.waiting_quota", r.id);
}

export function verify(db: Store, s: Subject, r: Run) {
  if (!r.quotaWait) return;
  if (!r.quotaWait.workspace || fingerprint(s) !== r.quotaWait.workspace)
    throw Error(
      "Workspace changed or could not be verified during executor wait. Review the task before continuing.",
    );
  r.quotaWait = undefined;
  db.event("run.quota_recovered", r.id);
}
