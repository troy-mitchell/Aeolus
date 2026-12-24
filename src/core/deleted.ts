// What stays of a deleted conversation. The ID is never used again, so a
// late reference to it is refused. The title is only a hint for the console
// model and leaves after thirty days.
import type { Store } from "./db.ts";

const titleAge = 30 * 24 * 60 * 60 * 1000;
export const deletedTarget =
  "That conversation was deleted. Nothing was sent. Name a project directory to start a new one.";
export const projectQuestion =
  "Which project should receive this request? Give one directory (absolute or ~/), on its own or in a sentence. Quote paths containing spaces.";
export const deletedMeanwhile =
  "A conversation was deleted while the console worked on this message. Nothing was sent. Send it again if you still need it.";

export function isDeleted(db: Store, subject: string) {
  return !!db.db
    .prepare("SELECT 1 FROM deleted_subjects WHERE id=?")
    .get(subject);
}

// Rows are never removed. Compare two counts to find a deletion in between.
export function deletions(db: Store) {
  return Number(
    db.db.prepare("SELECT count(*) AS n FROM deleted_subjects").get()!.n,
  );
}

export function checkDeletions(db: Store, since: number) {
  if (deletions(db) !== since) throw Error(deletedMeanwhile);
}

// Newest first. Untrusted, like every other title.
export function deletedTitles(db: Store) {
  return db.db
    .prepare(
      `SELECT title FROM deleted_subjects WHERE title IS NOT NULL AND at>?
      ORDER BY rowid DESC`,
    )
    .all(Date.now() - titleAge)
    .map((row) => String(row.title));
}

// Clients drop drafts of these conversations. Newest last, so that one more
// deletion appends to the list.
export function recentDeletions(db: Store) {
  return db.db
    .prepare(
      `SELECT id,at FROM (SELECT rowid AS n,id,at FROM deleted_subjects
      ORDER BY rowid DESC LIMIT 200) ORDER BY n`,
    )
    .all()
    .map((row) => ({ id: String(row.id), at: Number(row.at) }));
}

export function expireTitles(db: Store) {
  db.db
    .prepare(
      "UPDATE deleted_subjects SET title=NULL WHERE title IS NOT NULL AND at<=?",
    )
    .run(Date.now() - titleAge);
}
