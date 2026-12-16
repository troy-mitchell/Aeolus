import { randomUUID } from "node:crypto";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A native client can open /proc/self/fd/N as a regular file. Unlink the
// empty file before writing anything and inherit a read-only handle at
// offset zero. Never put private input in argv or a named file.
export function withPrivateInputs<T>(
  dir: string,
  inputs: readonly string[] | undefined,
  launch: (fds: number[]) => T,
) {
  const fds: number[] = [];
  try {
    for (const data of inputs ?? []) {
      const name = join(dir, randomUUID() + ".tmp");
      const fd = openSync(name, "wx+", 0o600);
      try {
        unlinkSync(name);
        writeFileSync(fd, data);
        fds.push(openSync("/proc/self/fd/" + fd, "r"));
      } finally {
        closeSync(fd);
      }
    }
    return launch(fds);
  } finally {
    for (const fd of fds) closeSync(fd);
  }
}
