import {
  effectiveLimits,
  type Limits,
  type SerialReason,
} from "../contracts/parallel.ts";
import type { Run } from "./db.ts";

type Parallel = {
  limits: Limits;
  running: number;
  uncertain: number;
  queued: number;
  quota: number;
  reviews: number;
  total: number;
  peak?: number;
  consecutiveSerial: number;
  serialReason?: SerialReason;
};

// Snapshot projection only. Count admitted workers and uncertain claims
// separately. Never infer overlap from a job's first and last timestamps:
// retries, quota waits and reviews can all fall between those timestamps.
export function delegationViews(runs: Run[], loaded?: Limits) {
  const parents = new Map(runs.filter((r) => !r.parent).map((r) => [r.id, r]));
  const views = new Map<string, Parallel>();
  const holders = new Map<string, Run>();
  for (const job of runs) {
    if (!job.parent) continue;
    const parent = parents.get(job.parent);
    if (!parent || parent.subject !== job.subject) continue;
    let view = views.get(parent.id);
    if (!view) {
      view = {
        limits: effectiveLimits(parent.policy?.concurrency, loaded),
        running: 0,
        uncertain: 0,
        queued: 0,
        quota: 0,
        reviews: 0,
        total: 0,
        consecutiveSerial: 0,
      };
      views.set(parent.id, view);
    }
    view.total++;
    // Runs are passed in creation order. A batch ends the serial streak
    // even when admission limits later serialize its workers.
    view.consecutiveSerial = job.member ? 0 : view.consecutiveSerial + 1;
    view.serialReason = job.member ? undefined : job.serialReason;
    if (job.status === "running" || job.status === "uncertain") {
      view[job.status]++;
      for (const resource of job.member?.resources ?? [])
        holders.set(resource, job);
    } else if (job.status === "queued") view.queued++;
    else if (job.status === "waiting_quota") view.quota++;
    if (job.member?.review === "pending" || job.member?.review === "reviewing")
      view.reviews++;
    if (job.workerPeak || view.running)
      view.peak = Math.max(view.peak ?? 0, job.workerPeak ?? 0, view.running);
  }

  function resourceHolders(job: Run) {
    if (
      !job.member ||
      job.member.blocked !== "resources" ||
      (job.status !== "queued" && job.status !== "waiting_quota")
    )
      return;
    const busy = job.member.resources.flatMap((resource) => {
      const holder = holders.get(resource);
      if (!holder || holder.id === job.id) return [];
      return [
        {
          resource,
          job: holder.id,
          name:
            holder.subject === job.subject ? holder.member?.name : undefined,
        },
      ];
    });
    return busy.length ? busy : undefined;
  }
  return { views, resourceHolders };
}
