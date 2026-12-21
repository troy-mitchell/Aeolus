import type { Run } from "../core/db.ts";

// Derive from retained child snapshots. Do not attribute account-wide
// balances, interpret absent counters as zero, or read private client logs.
export function metrics(runs: Run[]) {
  const groups = new Map<
    string,
    {
      subject: string;
      executor: string;
      model?: string;
      jobs: number;
      partialJobs: number;
      peakContext?: number;
      totals: Record<string, number>;
    }
  >();
  for (const run of runs) {
    if (!run.parent || !run.executor) continue;
    const subject = run.subject;
    const executor = run.executor;
    const model = run.executorTarget?.modelId;
    const key = JSON.stringify([subject, executor, model]);
    if (!groups.has(key))
      groups.set(key, {
        subject,
        executor,
        model,
        jobs: 0,
        partialJobs: 0,
        totals: {},
      });
    const row = groups.get(key)!;
    row.jobs++;
    const a = run.activity;
    const t = a?.timing;
    const u = t?.tokens;
    if (
      a?.gap ||
      !u ||
      u.samples !== t?.requests ||
      u.cacheRead === undefined ||
      u.output === undefined
    )
      row.partialJobs++;
    if (u) row.peakContext = Math.max(row.peakContext ?? 0, u.peak);
    for (const [name, n] of Object.entries({
      requests: t?.requests,
      modelMs: t?.modelMs,
      toolMs: t?.toolMs,
      betweenMs: t?.betweenMs,
      completed: a?.completed,
      failed: a?.failed,
      samples: u?.samples,
      cacheRead: u?.cacheRead,
      output: u?.output,
      reasoning: u?.reasoning,
      reasoningSamples: u?.reasoning !== undefined ? u.samples : undefined,
    }))
      if (n !== undefined) row.totals[name] = (row.totals[name] ?? 0) + n;
  }
  return [...groups.values()];
}
