import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { ExecutorObservation } from "../../contracts/executor.ts";

function readObservation(file: string) {
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    // The file can change after stat. Bound the read itself and discard
    // partial records, including a valid prefix followed by extra bytes.
    const bytes = Buffer.alloc(513);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    if (length !== stat.size || length > 512) return;
    return JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(
        bytes.subarray(0, length),
      ),
    );
  } finally {
    closeSync(fd);
  }
}

// Observation files are written by a child process and consumed by the
// daemon. Keep this parser shared by executors and fail closed on every
// malformed, partial or linked file.
export function observation(file: string): ExecutorObservation | undefined {
  try {
    const data = readObservation(file);
    if (
      !data ||
      Object.keys(data).some(
        (k) => !["kind", "rejected", "retryAt"].includes(k),
      ) ||
      ![
        "success",
        "output_limit",
        "platform",
        "model",
        "throttled",
        "authentication",
        "quota",
      ].includes(data.kind) ||
      typeof data.rejected !== "boolean" ||
      ((data.kind === "success" || data.kind === "output_limit") &&
        (data.rejected || data.retryAt !== undefined)) ||
      (data.retryAt !== undefined &&
        (!Number.isSafeInteger(data.retryAt) ||
          data.retryAt <= 0 ||
          data.retryAt > 8640000000000000))
    )
      return;
    return { kind: data.kind, rejected: data.rejected, retryAt: data.retryAt };
  } catch {
    return;
  }
}
