// Each writer owns one attempt. A reloaded extension resumes its sequence.
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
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

type Emitted = Omit<ActivityRecord, "v" | "seq" | "at">;
// Keep this many records while the disk is full. Older ones leave a gap.
const waitingLimit = 1024;

export function activityWriter(fileName: () => unknown) {
  let fd: number | undefined;
  let seq = 0,
    bytes = 0,
    dropped = 0,
    closed = false;
  const waiting: (Emitted & { at: number })[] = [];
  function open(file: string) {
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
  }
  // Write the oldest record. False means that it has to wait for space.
  function write(fd: number) {
    const envelope = { v: 1, seq: seq + dropped + 1 };
    let line = JSON.stringify({ ...envelope, ...waiting[0] }) + "\n";
    if (Buffer.byteLength(line) > activityLimits.line) {
      waiting.shift();
      return true;
    }
    if (bytes + Buffer.byteLength(line) > activityLimits.file - 256) {
      const last = { at: waiting[0].at, kind: "overflow" };
      line = JSON.stringify({ ...envelope, ...last }) + "\n";
      closed = true;
    }
    // One write per complete line keeps appends whole on local files.
    const length = Buffer.byteLength(line);
    if (bytes + length > activityLimits.file) {
      closed = true;
      return false;
    }
    if (writeSync(fd, line) !== length) {
      // A disk that fills up takes the start of a line. The reader waits for
      // its end, so the whole line can take its place later.
      ftruncateSync(fd, bytes);
      return false;
    }
    waiting.shift();
    bytes += length;
    seq += dropped + 1;
    dropped = 0;
    return true;
  }
  function flush() {
    if (closed || !waiting.length) return;
    const file = fileName();
    if (typeof file !== "string") return;
    try {
      if (fd === undefined) open(file);
      while (!closed && waiting.length && write(fd!));
    } catch (error) {
      // Observation failure must leave the native process running.
      const { code } = error as NodeJS.ErrnoException;
      closed = code !== "ENOSPC" && code !== "EDQUOT";
    } finally {
      if (closed && fd !== undefined) {
        closeSync(fd);
        fd = undefined;
      }
    }
  }

  return {
    emit(record: Emitted) {
      if (closed || typeof fileName() !== "string") return;
      waiting.push({ at: Date.now(), ...record });
      if (waiting.length > waitingLimit) {
        waiting.shift();
        dropped++;
      }
      flush();
    },
    // Try again without a new record, for example during a quiet command.
    flush,
    close() {
      flush();
      if (fd !== undefined) closeSync(fd);
      fd = undefined;
      closed = true;
    },
  };
}
