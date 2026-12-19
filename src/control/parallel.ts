import type { Store, Run } from "../core/db.ts";
import { defaults, type Member, type Limits } from "../contracts/parallel.ts";
import { overlaps } from "../core/config.ts";

type Reason = Member["blocked"];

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
  return Math.min(
    (parent.policy?.concurrency ?? defaults)[field],
    loaded?.[field] ?? Infinity,
  );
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
      (account
        ? r.executorTarget?.account === account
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
  const member = child.member!;
  if (
    parent.cancel ||
    !parent.group?.jobs.includes(child.id) ||
    parent.subject !== child.subject ||
    parent.id !== child.parent ||
    !["delegated", "queued", "running", "waiting_quota"].includes(parent.status)
  )
    return "review";
  if (
    member.after.some((id) => {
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
