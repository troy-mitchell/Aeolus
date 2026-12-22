import { endQuotaWait } from "../../core/wait-time.ts";
import { notifyRun } from "../../core/inbox.ts";
import { id } from "../../core/config.ts";
import type { Store, Subject, Run } from "../../core/db.ts";
import { fingerprint } from "../recovery/workspace.ts";
import { record } from "../sessions/work.ts";
import type { Quotas } from "../quota/index.ts";
import { pending, type Scans } from "./scans.ts";

export function pause(
  db: Store,
  s: Subject,
  r: Run,
  quotas: Quotas,
  enabled: string[],
  group?: (name: string) => string | undefined,
  scans?: Scans,
) {
  const unknown = enabled.filter(
    (name) => !quotas.blocked(name, group?.(name)),
  );
  const availability = enabled.some((name) =>
    quotas.needsSetup(name, group?.(name)),
  )
    ? "setup"
    : unknown.length
      ? "unknown"
      : undefined;
  const now = Date.now();
  const checkAt = Math.min(
    ...enabled.map((name) => {
      const at = quotas.retryAt(name, group?.(name));
      return at && at > now ? at : now + 60000;
    }),
  );
  if (r.quotaWait) {
    scans?.discard(r.id);
    if (
      r.quotaWait.checkAt !== checkAt ||
      r.quotaWait.availability !== availability
    ) {
      r.quotaWait.availability = availability;
      r.quotaWait.checkAt = checkAt;
      db.put("runs", r);
      db.event("run.quota_check_scheduled", r.id);
    }
    return;
  }
  const workspace = scans ? scans.read(s, r) : fingerprint(s);
  if (workspace === pending) return;
  const since = Date.now();
  r.status = "waiting_quota";
  r.quotaWait = { since, checkAt, availability, workspace };
  r.progress = undefined;
  db.put("runs", r);
  const waiting =
    availability === "setup"
      ? "Waiting for architect availability. Check client installation, sign-in and configuration."
      : availability
        ? "Waiting for architect availability. Aeolus will check again automatically."
        : "Waiting for architect quota. Aeolus will check again and resume automatically if the workspace is unchanged. You can cancel this run.";
  const credit = quotas.credit(s.adapter, group?.(s.adapter));
  const message = credit
    ? waiting +
      " " +
      credit.model +
      " requires usage credits. The subscription balance is separate."
    : waiting;
  db.entry(s.id, { role: "Quota", kind: "status" }, message, r.id);
  if (r.notify)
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

// A missing baseline cannot establish that an idle workspace is unchanged.
// Ask through the ordinary question flow, preserving pending user wording.
export function verify(db: Store, s: Subject, r: Run, scans?: Scans) {
  if (!r.quotaWait) return true;
  const wait = r.quotaWait;
  if ((wait.workspaceRetryAt ?? 0) > Date.now()) return false;
  const observed =
    wait.workspace && (scans ? scans.read(s, r) : fingerprint(s));
  if (observed === pending) return false;
  if (wait.workspace && !observed && !wait.workspaceRetryAt) {
    // Keep the original proof. A transient read failure cannot replace it.
    wait.checkAt = wait.workspaceRetryAt = Date.now() + 5000;
    db.put("runs", r);
    db.event("run.quota_check_scheduled", r.id);
    return false;
  }
  endQuotaWait(r);
  if (observed && observed === wait.workspace) {
    db.event("run.quota_recovered", r.id);
    return true;
  }
  if (r.answer || (!r.review && !r.continuation))
    record(db, r, {
      kind: r.answer ? "answer" : "request",
      source: r.answer ? "answer:" + (r.answerId ??= id()) : "request:" + r.id,
      origin: "user",
      text: r.answer ?? r.text,
      outcome: "pending",
    });
  r.status = "waiting";
  r.handoffPending = undefined;
  db.answerEntry(r, "Not delivered");
  r.form = undefined;
  r.questionId = id();
  r.question =
    (!wait.workspace
      ? "No original workspace snapshot was available to tell if the workspace changed during the quota wait."
      : !observed
        ? "Two read-only checks could not determine whether the workspace changed during the quota wait."
        : "The workspace changed during the quota wait.") +
    " Check current changes and tell me how to continue, or cancel the run.";
  record(db, r, {
    origin: "daemon",
    kind: "question",
    source: "verify:" + r.questionId,
    text: r.question,
  });
  db.put("runs", r);
  const key = db.entry(s.id, "Quota", r.question, r.id);
  notifyRun(db, r, key, r.question);
  if (r.notify)
    db.entry(
      "main",
      s.title,
      r.question,
      r.id,
      undefined,
      undefined,
      {
        status: r.status,
      },
      key,
    );
  db.event("run.waiting", r.id);
  return false;
}
