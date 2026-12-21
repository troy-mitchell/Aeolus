import { record } from "../modules/sessions/work.ts";
import { id } from "../core/config.ts";
import type { Store, Run } from "../core/db.ts";
import {
  effectiveLimits,
  reassessAfter,
  type Member,
  type Limits,
} from "../contracts/parallel.ts";
import { overlaps } from "../core/config.ts";

type Reason = Member["blocked"];

// Client actions target an immutable job and optionally its displayed
// attempt and amendment revision. A stale click cannot stop a new writer.
export function jobAction(
  db: Store,
  child: Run,
  body: Record<string, unknown>,
  amend: boolean,
) {
  const member = child.member;
  if (!member || !child.parent) throw Error("Not a batch job");
  const parent = db.run(child.parent);
  if (
    parent.cancel ||
    child.cancel ||
    !parent.group?.jobs.includes(child.id) ||
    parent.subject !== child.subject ||
    member.review ||
    (body.expectedParent !== undefined && body.expectedParent !== parent.id) ||
    (body.expectedAttempt !== undefined &&
      body.expectedAttempt !== (child.attempt ?? null)) ||
    (body.expectedStatus !== undefined &&
      body.expectedStatus !== child.status) ||
    (body.expectedRevision !== undefined &&
      body.expectedRevision !== (member.revision ?? 0))
  )
    throw Error("Job changed. Refresh the selected job.");
  if (!amend) return;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (
    body.expectedRevision === undefined ||
    body.expectedParent !== parent.id ||
    body.expectedAttempt !== null ||
    body.expectedStatus !== "queued" ||
    !text ||
    text.length > 2000 ||
    child.status !== "queued" ||
    child.attempt ||
    child.executorDeclines?.length ||
    child.quotaWait ||
    parent.status === "uncertain"
  )
    throw Error("Only a queued job can be amended before its first start");
  const revised = child.text + "\n\nUser correction for this job:\n" + text;
  if (revised.length > 32000) throw Error("Updated assignment too long");
  child.text = revised;
  member.revision = (member.revision ?? 0) + 1;
  const message = id();
  db.put("runs", child);
  db.entry(
    child.subject,
    "You",
    text,
    child.id,
    undefined,
    undefined,
    undefined,
    message,
  );
  record(db, parent, {
    kind: "correction",
    origin: "user",
    source: "amend:" + message,
    operation: child.id,
    outcome: "completed",
    text: "Job " + member.name + " (" + child.id + "): " + text,
  });
  db.event("delegation.amended", child.id);
}

export function blocked(db: Store, child: Run, reason: Reason) {
  if (child.member && child.member.blocked !== reason) {
    child.member.blocked = reason;
    db.put("runs", child);
    db.event("delegation.capacity", child.id);
  }
  return !!reason;
}

// Limits shrink on a configuration reload. Workers already holding a slot
// keep it through cancellation, uncertainty and process group drain.
function limit(parent: Run, field: keyof Limits, loaded?: Limits) {
  return effectiveLimits(parent.policy?.concurrency, loaded)[field];
}

// Count accepted children only. Retried reviews never add to the streak.
export function planning(db: Store, parent: Run, loaded?: Limits) {
  const recent = db.db
    .prepare(
      `SELECT json_type(body,'$.member') AS member FROM runs
     WHERE json_extract(body,'$.parent')=? ORDER BY rowid DESC LIMIT ?`,
    )
    .all(parent.id, reassessAfter);
  const lastBatch = recent.findIndex((r) => r.member === "object");
  return {
    limits: effectiveLimits(parent.policy?.concurrency, loaded),
    recentSerial: lastBatch < 0 ? recent.length : lastBatch,
  };
}

export function accountReady(
  parent: Run,
  writers: Run[],
  executor: string,
  account?: string,
  loaded?: Limits,
) {
  const used = writers.filter(
    (r) =>
      r.parent &&
      (account && r.executorTarget?.account
        ? r.executorTarget.account === account
        : r.executor === executor),
  ).length;
  return used < limit(parent, "account", loaded);
}
export function obstruction(
  db: Store,
  parent: Run,
  child: Run,
  writers: Run[],
  loaded?: Limits,
): Reason {
  const member = child.member;
  if (
    member &&
    (parent.cancel ||
      !parent.group?.jobs.includes(child.id) ||
      parent.subject !== child.subject ||
      parent.id !== child.parent ||
      !["delegated", "queued", "running", "waiting_quota"].includes(
        parent.status,
      ))
  )
    return "review";
  if (
    member?.after.some((id) => {
      const prior = db.run(id);
      return (
        prior.parent !== parent.id ||
        prior.subject !== child.subject ||
        prior.member?.review !== "accepted" ||
        prior.status !== "completed"
      );
    })
  )
    return "dependencies";
  const workers = writers.filter((r) => r.parent);
  if (
    member &&
    workers.some((r) =>
      r.member?.resources.some((name) => member.resources.includes(name)),
    )
  )
    return "resources";
  const key = db.subject(child.subject).key;
  if (
    workers.length >= limit(parent, "global", loaded) ||
    workers.filter((r) => overlaps(db.subject(r.subject).key, key)).length >=
      limit(parent, "project", loaded)
  )
    return "capacity";
  if (
    child.executor &&
    !child.executorRoute &&
    !accountReady(parent, writers, child.executor, undefined, loaded)
  )
    return "account";
}
