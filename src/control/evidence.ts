// The evidence files of one attempt. A full disk must neither end the worker
// nor cost the daemon a receipt, because the client goes on without both.
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const retryMs = 1000;

export function evidence(base: string) {
  // The latest content of each file that is not written yet.
  const waiting = new Map<string, string>();
  function write(ext: string, body: string) {
    writeFileSync(base + ".tmp", body, { mode: 0o600 });
    renameSync(base + ".tmp", base + ext);
  }
  function flush() {
    for (const [ext, body] of waiting)
      try {
        write(ext, body);
        waiting.delete(ext);
      } catch {
        // The worker calls again while the client runs, and before the result.
      }
    return !waiting.size;
  }
  return {
    flush,
    publish(ext: string, data: unknown) {
      waiting.set(ext, JSON.stringify(data));
      flush();
    },
    // For what is worthless later. It throws, and never overtakes a receipt.
    hint(ext: string, data: unknown) {
      if (!flush()) throw Error("Earlier evidence is not written");
      write(ext, JSON.stringify(data));
    },
    // The daemon settles the attempt at .done, so everything else comes first.
    async finish(data: unknown) {
      const body = JSON.stringify(data);
      // Without the directory nobody waits for a result.
      while (existsSync(dirname(base))) {
        if (flush())
          try {
            return write(".done", body);
          } catch {
            // Only this file tells the daemon how the attempt ended.
          }
        await delay(retryMs);
      }
    },
  };
}
