// Archived conversations. The mark hides a conversation like a detached one
// and says why. An older daemon hides both and restores them without clearing
// the mark, so it only counts together with `detached`.
import { isSubjectIcon, visibleAppearance } from "./appearance.ts";
import { id } from "./config.ts";
import type { Store, Subject } from "./db.ts";
import { invalidate, type Notice } from "./inbox.ts";

export type Archived = { at: number; reason: "age" | "user" };

// The time of the last activity in Unix milliseconds: a message, a run, the
// creation or adoption, or a restore. Opening, reading, renaming and settings
// do not count. Without a subject, one pass covers every conversation.
function activity(db: Store, subject?: string) {
  const own = "json_extract(body,'$.subject')";
  const where = subject === undefined ? "" : ` WHERE ${own}=?1`;
  const time = (key: string) => `coalesce(json_extract(body,'$.${key}'),0)`;
  const found = new Map<string, number>();
  for (const row of db.db
    .prepare(
      `SELECT ${own} AS subject,max(${time("at")}) AS at FROM entries${where} GROUP BY 1
      UNION ALL
      SELECT ${own},max(max(${["started", "ended", "answerAt"].map(time)}))
      FROM runs${where} GROUP BY 1
      UNION ALL
      SELECT entity,max(at) FROM events
      WHERE topic IN ('subject.created','subject.restored')
        ${subject === undefined ? "" : "AND entity=?1"} GROUP BY 1`,
    )
    .iterate(...(subject === undefined ? [] : [subject]))) {
    const key = String(row.subject);
    const at = Number(row.at);
    if (at > (found.get(key) ?? 0)) found.set(key, at);
  }
  return found;
}

// Zero means that no record has a time.
export const lastActivity = (db: Store, subject: string) =>
  activity(db, subject).get(subject) ?? 0;

// Visible conversations, the longest quiet first.
export function quietSince(db: Store, cutoff: number) {
  const found = activity(db);
  const last = (s: Subject) => found.get(s.id) ?? 0;
  return db
    .all<Subject>("subjects")
    .filter((s) => !s.detached && last(s) > 0 && last(s) <= cutoff)
    .sort((a, b) => last(a) - last(b))
    .map((s) => s.id);
}

type Resting = { revision?: string; at: number; lastActivity: number };
export type RestingSubjects = Map<string, Resting>;

// The archive as clients see it, oldest mark first. A conversation that was
// hidden before the archive existed has no reason. Nothing can change while
// it is hidden, so `known` keeps what its records said.
export function archivedSubjects(
  db: Store,
  subjects: Subject[],
  known: RestingSubjects,
) {
  const listed = new Set(subjects.map((s) => s.id));
  for (const key of known.keys()) if (!listed.has(key)) known.delete(key);
  const missing = subjects.filter(
    (s) => !known.has(s.id) || known.get(s.id)!.revision !== s.titleRevision,
  );
  if (missing.length) {
    const found = activity(
      db,
      missing.length === 1 ? missing[0].id : undefined,
    );
    const hidden = db.db.prepare(
      "SELECT max(at) AS at FROM events WHERE topic='subject.detached' AND entity=?",
    );
    for (const s of missing) {
      const last = found.get(s.id) ?? 0;
      const at = s.archived?.at ?? Number(hidden.get(s.id)!.at ?? last);
      known.set(s.id, { revision: s.titleRevision, at, lastActivity: last });
    }
  }
  if (!subjects.length) return [];
  const unread = new Map<string, number>();
  for (const n of db.all<Notice>("inbox"))
    if (n.kind === "unread" || (n.kind === "review" && !n.requiresResolution))
      unread.set(n.subject, (unread.get(n.subject) ?? 0) + 1);
  return subjects
    .map((s) => {
      const { at, lastActivity } = known.get(s.id)!;
      const appearance = visibleAppearance(s.appearance);
      return {
        id: s.id,
        title: s.title,
        ...(isSubjectIcon(s.titleIcon) && { titleIcon: s.titleIcon }),
        ...(appearance && { appearance }),
        cwd: s.cwd,
        at,
        reason: s.archived?.reason,
        lastActivity,
        unread: unread.get(s.id),
      };
    })
    .sort((a, b) => a.at - b.at);
}

// Both transitions belong into a transaction, after the caller's checks.
export function archive(
  db: Store,
  s: Subject,
  reason: Archived["reason"],
  now = Date.now(),
) {
  invalidate(db, s.id);
  s.detached = true;
  s.archived = { at: now, reason };
  commit(db, s, "subject.archived");
  // The console model must not read about it in the summary either.
  if (
    db.db
      .prepare(
        `SELECT 1 FROM exchanges WHERE json_extract(body,'$.subject')=?1
        UNION ALL SELECT 1 FROM entries e
          JOIN runs r ON r.id=json_extract(e.body,'$.run')
          WHERE json_extract(e.body,'$.subject')='main'
            AND json_extract(r.body,'$.subject')=?1 LIMIT 1`,
      )
      .get(s.id)
  )
    resetSummary(db);
}
// The event counts as activity. Otherwise the next check would archive the
// conversation again.
export function restore(db: Store, s: Subject) {
  invalidate(db, s.id);
  s.detached = s.archived = undefined;
  commit(db, s, "subject.restored");
}
function commit(db: Store, s: Subject, event: string) {
  if (s.naming === "running" || s.naming === "ready") s.naming = "failed";
  s.titleRevision = id();
  db.put("subjects", s);
  db.event(event, s.id);
}

// An older daemon restored these and kept the mark. They count as restored now.
export function clearStaleMarks(db: Store) {
  for (const s of db.all<Subject>("subjects"))
    if (s.archived && !s.detached) {
      db.put("subjects", { ...s, archived: undefined });
      db.event("subject.restored", s.id);
    }
}

// Build the console's summary again without what is gone. This also discards
// one that is being generated. Only the console module creates the table.
export function resetSummary(db: Store) {
  if (
    db.db.prepare("SELECT 1 FROM sqlite_master WHERE name='main_summary'").get()
  )
    db.db.exec(
      "UPDATE main_summary SET version=version+1,through=0,eventThrough=0,summary=''",
    );
}
