import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { NativeInput, Run, Store } from "../../core/db.ts";
import { excerpt, type Observation, type Work } from "../../contracts/work.ts";

type Evidence = Omit<Work, "position" | "run" | "attempt">;

export function record(db: Store, r: Run, evidence: Evidence) {
  const { source, text } = evidence;
  const entry = {
    ...evidence,
    text: excerpt(
      text,
      evidence.origin === "user"
        ? 256000
        : evidence.kind === "job"
          ? 32000
          : 8192,
    ),
    run: r.id,
    attempt: r.attempt,
  };
  db.db
    .prepare(
      `INSERT INTO work(subject,position,source,body)
      SELECT ?,coalesce(max(position),0)+1,?,? FROM work WHERE subject=?
      ON CONFLICT(subject,source) DO NOTHING`,
    )
    .run(r.subject, source, JSON.stringify(entry), r.subject);
}

export function history(db: Store, subject: string, after = 0): Work[] {
  return db.db
    .prepare(
      "SELECT position,body FROM work WHERE subject=? AND position>? ORDER BY position",
    )
    .all(subject, after)
    .map((row) => ({
      ...JSON.parse(String(row.body)),
      position: Number(row.position),
    }));
}

// A delivered review can move the session cursor past the job even though
// generation failed. Recover only its assignment and settled outcome, using
// their indexed sources and the same frozen ceiling as read_work.
export function reviewedJob(db: Store, r: Run, through: number): Work[] {
  if (!r.child) return [];
  const row = db.db.prepare("SELECT body FROM runs WHERE id=?").get(r.child);
  if (!row) return [];
  const child: Run = JSON.parse(String(row.body));
  if (
    child.parent !== r.id ||
    child.subject !== r.subject ||
    child.id !== r.child
  )
    return [];
  return db.db
    .prepare(
      "SELECT position, body FROM work WHERE subject=? AND source IN (?,?) AND position<=? ORDER BY position",
    )
    .all(
      r.subject,
      "job:" + child.id,
      (child.attempt ?? child.id) + ":" + child.status,
      through,
    )
    .map((item) => ({
      ...JSON.parse(String(item.body)),
      position: Number(item.position),
    }))
    .filter(
      (item) =>
        item.kind === "job" &&
        item.operation === child.id &&
        item.run === child.id,
    );
}

export function correction(db: Store, input: NativeInput) {
  const source = "correction:" + input.id;
  const r = db.run(input.run);
  record(db, r, {
    kind: "correction",
    origin: "user",
    source,
    text: input.text,
  });
  delivery(
    db,
    input.subject,
    source,
    input.status,
    input.status === "completed" || input.status === "interrupted"
      ? r.generation
      : undefined,
  );
}

export function delivery(
  db: Store,
  subject: string,
  source: string,
  outcome: string,
  owner?: string,
) {
  db.db
    .prepare(
      `UPDATE work SET body=json_set(body,'$.outcome',?,'$.owner',?)
     WHERE subject=? AND source=?`,
    )
    .run(outcome, owner ?? null, subject, source);
}

// Consume complete frames only. Save the byte offset with the attempt in the
// same transaction as these rows so a crash can only repeat an idempotent insert.
export function ingest(
  db: Store,
  r: Run,
  path: string,
  origin: string,
  offset: number,
  ended: boolean,
  owner?: string,
  expected = 0,
) {
  let fd;
  const gap = () =>
    record(db, r, {
      source: r.attempt + ":gap:" + offset,
      origin,
      kind: "gap",
      text: "Native evidence incomplete. Check the workspace and original session.",
    });
  try {
    fd = openSync(path, "r");
  } catch (e) {
    if (offset || expected || (e as NodeJS.ErrnoException).code !== "ENOENT")
      gap();
    return offset;
  }
  try {
    const chunk = Buffer.alloc(65536);
    for (;;) {
      let length, truncated;
      try {
        length = readSync(fd, chunk, 0, chunk.length, offset);
        truncated = !length && fstatSync(fd).size < Math.max(offset, expected);
      } catch {
        gap();
        break;
      }
      if (truncated) gap();
      if (!length) break;
      const end = chunk.lastIndexOf(10, length - 1);
      if (end < 0) {
        if (ended || length === chunk.length) {
          gap();
          offset += length;
        }
        break;
      }
      for (const line of chunk.toString("utf8", 0, end).split("\n")) {
        let event: Observation;
        try {
          event = JSON.parse(line);
          if (
            !event ||
            typeof event.text !== "string" ||
            typeof event.source !== "string" ||
            !["finding", "plan", "tool", "gap"].includes(event.kind)
          )
            throw Error();
        } catch {
          gap();
          continue;
        }
        record(db, r, {
          origin,
          owner: event.kind === "gap" ? undefined : owner,
          source: r.attempt + ":native:" + event.source,
          kind: event.kind,
          text: event.text,
          operation: event.operation,
          mayWrite: event.mayWrite,
          outcome: event.outcome,
        });
      }
      offset += end + 1;
    }
  } finally {
    closeSync(fd);
  }
  return offset;
}
