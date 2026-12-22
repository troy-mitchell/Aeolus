import { entry } from "../../core/runtime.ts";
import { Worker } from "node:worker_threads";
import type { Run, Subject } from "../../core/db.ts";
import { fingerprint } from "../recovery/workspace.ts";

export const pending = Symbol("workspace inspection");
const prefix = "extended:";
type Scan = {
  attempt?: string;
  since?: number;
  cwd: string;
  key: string;
  worker?: Worker;
  done?: number;
  digest?: string;
};

// The worker only produces evidence. The dispatcher consumes it on a
// later admission tick under the same workspace and cancellation checks.
export class Scans {
  private jobs = new Map<string, Scan>();
  has(r: Run) {
    return this.jobs.has(r.id);
  }
  discard(id: string) {
    const job = this.jobs.get(id);
    if (job?.worker) void job.worker.terminate();
    this.jobs.delete(id);
  }
  stop() {
    for (const id of this.jobs.keys()) this.discard(id);
  }
  prune(active: Run[]) {
    for (const [id, job] of this.jobs) {
      const r = active.find((r) => r.id === id);
      if (
        !r ||
        r.cancel ||
        r.attempt !== job.attempt ||
        r.quotaWait?.since !== job.since ||
        !["queued", "waiting_quota"].includes(r.status) ||
        (job.done !== undefined && performance.now() - job.done > 2000)
      )
        this.discard(id);
    }
  }
  read(s: Subject, r: Run): string | undefined | typeof pending {
    const { cwd, key } = s;
    const job = this.jobs.get(r.id);
    if (job) {
      if (
        job.cwd !== cwd ||
        job.key !== key ||
        job.attempt !== r.attempt ||
        job.since !== r.quotaWait?.since
      ) {
        this.discard(r.id);
        return;
      }
      if (job.done === undefined) return pending;
      this.jobs.delete(r.id);
      return job.digest;
    }
    if (r.quotaWait && !r.quotaWait.workspace?.startsWith(prefix))
      return fingerprint(s);
    if (this.jobs.size >= 2) return pending;
    if (!r.quotaWait) {
      const quick = fingerprint(s, "quick");
      if (quick) return quick;
    }
    const scan: Scan = {
      attempt: r.attempt,
      since: r.quotaWait?.since,
      cwd,
      key,
    };
    this.jobs.set(r.id, scan);
    // Start outside the writer transaction. A restart discards unfinished
    // checks and cannot replace a stored baseline with a new one.
    setImmediate(() => {
      if (this.jobs.get(r.id) !== scan) return;
      try {
        const worker = (scan.worker = new Worker(
          entry(import.meta.url, "../recovery/scan.ts"),
          {
            workerData: { cwd, key },
            execArgv: [],
          },
        ));
        worker.once("message", (digest: unknown) => {
          if (typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest))
            scan.digest = prefix + digest;
        });
        worker.once("error", () => {
          scan.digest = undefined;
        });
        worker.once("exit", (code) => {
          if (code !== 0) scan.digest = undefined;
          scan.worker = undefined;
          scan.done = performance.now();
        });
      } catch {
        scan.done = performance.now();
      }
    });
    return pending;
  }
}
