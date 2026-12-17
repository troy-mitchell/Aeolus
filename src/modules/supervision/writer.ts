// Each writer owns one attempt. A reloaded extension resumes its sequence.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  writeSync,
} from "node:fs";
import {
  activityLimits,
  type ActivityRecord,
} from "../../contracts/activity.ts";

// Continue after the last complete record when Pi recreates the extension
// for the same attempt, so the daemon never discards later records.
function resume(fd: number) {
  const size = fstatSync(fd).size;
  const length = Math.min(size, activityLimits.line * 2);
  const tail = Buffer.alloc(length);
  readSync(fd, tail, 0, length, size - length);
  const lines = tail.toString("utf8").split("\n");
  let seq = 0,
    overflow = false;
  for (const line of lines.reverse())
    try {
      const record = JSON.parse(line);
      if (Number.isSafeInteger(record.seq)) {
        seq = record.seq;
        overflow = record.kind === "overflow";
        break;
      }
    } catch {
      // A torn or partial line. Look at the previous one.
    }
  return { size, seq, overflow };
}

export function activityWriter(fileName: () => unknown) {
  let fd: number | undefined;
  let seq = 0,
    bytes = 0,
    closed = false;
  function emit(record: Omit<ActivityRecord, "v" | "seq" | "at">) {
    const file = fileName();
    if (closed || typeof file !== "string") return;
    try {
      if (fd === undefined) {
        fd = openSync(
          file,
          constants.O_RDWR |
            constants.O_APPEND |
            constants.O_CREAT |
            constants.O_NOFOLLOW |
            constants.O_NONBLOCK,
          0o600,
        );
        if (!fstatSync(fd).isFile()) throw Error("Not a regular file");
        ({ size: bytes, seq, overflow: closed } = resume(fd));
        if (closed) return;
      }
      let line =
        JSON.stringify({ v: 1, seq: seq + 1, at: Date.now(), ...record }) +
        "\n";
      if (Buffer.byteLength(line) > activityLimits.line) return;
      if (bytes + Buffer.byteLength(line) > activityLimits.file - 256) {
        line =
          JSON.stringify({
            v: 1,
            seq: seq + 1,
            at: Date.now(),
            kind: "overflow",
          }) + "\n";
        closed = true;
      }
      // One write per complete line keeps appends whole on local files.
      const length = Buffer.byteLength(line);
      if (
        bytes + length > activityLimits.file ||
        writeSync(fd, line) !== length
      ) {
        closed = true;
        return;
      }
      bytes += length;
      seq++;
    } catch {
      // Observation failure must leave the native process running.
      closed = true;
    } finally {
      if (closed && fd !== undefined) {
        closeSync(fd);
        fd = undefined;
      }
    }
  }

  return {
    emit,
    close() {
      if (fd !== undefined) closeSync(fd);
      fd = undefined;
      closed = true;
    },
  };
}
