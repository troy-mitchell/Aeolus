import type { SessionDecision } from "../contracts/session.ts";
import type { Form } from "../contracts/question.ts";
import type { Run, Store } from "./db.ts";
import { id } from "./config.ts";

// Private data for one addressed decision. Never accept it from a client.
export type Decision =
  | SessionDecision
  | { type: "send"; target: string }
  // No legacy target field. An older daemon must never send a directory selection.
  | { type: "reply"; entry: string; questionId: string; text: string };

export type Notice = {
  action?: Decision;
  id: string;
  source: string;
  subject: string;
  kind: "unread" | "question" | "confirmation" | "review";
  at: number;
  text: string;
  questionId?: string;
  form?: Form;
  requiresResolution?: boolean;
  muted?: true;
};

// Keep a stable read address for each quiet step, including notices from
// earlier daemons. Only informational reviews belong to running activity.
export const architectNotice = (attempt: string) => "architect-step:" + attempt;
export function quietAttempt(item: Notice) {
  const prefix = architectNotice("");
  if (
    item.kind === "review" &&
    !item.requiresResolution &&
    !item.questionId &&
    !item.action &&
    !item.muted &&
    typeof item.source === "string" &&
    item.source.startsWith(prefix)
  )
    return item.source.slice(prefix.length) || undefined;
}

// The item ID identifies a specific transcript entry. A later question on
// the same run replaces its predecessor without reusing its reply address.
export function publish(db: Store, item: Omit<Notice, "at" | "muted">) {
  // A new question for an existing run also retires all previews addressed
  // to its preceding message.
  withdraw(db, item.source);
  db.db.prepare("INSERT INTO inbox VALUES(?,?,?)").run(
    item.id,
    item.source,
    JSON.stringify({
      ...item,
      muted: undefined,
      at: Date.now(),
      text: item.text.slice(0, 320),
    }),
  );
  db.event("inbox.added", item.id);
}

// Early supervision reviews had an inbox ID but no corresponding message.
// Only a still-paused, matching attempt may supply the missing link.
export function linkReview(db: Store, item: Notice, run: string) {
  if (item.requiresResolution === true) return;
  if (
    !db.db
      .prepare("SELECT 1 FROM entries WHERE json_extract(body,'$.id')=?")
      .get(item.id)
  )
    db.entry(
      item.subject,
      "Supervision",
      item.text,
      run,
      undefined,
      undefined,
      undefined,
      item.id,
    );
  db.db
    .prepare(
      "UPDATE inbox SET body=json_set(body,'$.requiresResolution',json('true')) WHERE id=? AND source=?",
    )
    .run(item.id, item.source);
  db.event("inbox.updated", item.id);
}

export function withdraw(db: Store, source: string) {
  const row = db.db
    .prepare("DELETE FROM inbox WHERE source=? RETURNING id")
    .get(source);
  if (!row) return;
  db.event("inbox.removed", String(row.id));
  // Answering the original question invalidates previews in every client.
  for (const dependent of db.db
    .prepare(
      `DELETE FROM inbox WHERE json_extract(body,'$.action.target')=? OR json_extract(body,'$.action.entry')=? RETURNING id`,
    )
    .all(row.id, row.id)) {
    db.event("inbox.removed", String(dependent.id));
  }
  return String(row.id);
}

function attached(db: Store, key: string) {
  const item = db.get<Notice>("inbox", key);
  if (
    db.db
      .prepare(
        "SELECT 1 FROM subjects WHERE id=? AND json_extract(body,'$.detached')=1",
      )
      .get(item.subject)
  )
    throw Error("Conversation detached. Restore it first.");
  if (item.id !== key) throw Error("Inbox item changed");
  return item;
}

function readable(item: Notice) {
  return (
    !item.requiresResolution &&
    (item.kind === "unread" || item.kind === "review")
  );
}

export function markRead(db: Store, key: string) {
  const item = attached(db, key);
  if (!readable(item))
    throw Error("This item requires a response or resolution");
  withdraw(db, item.source);
  return { itemId: key };
}

// The dispatcher wraps this transition and its command receipt in one
// transaction. Muting changes presentation only, never the underlying job,
// decision, or the private address used by a later answer.
export function disposition(
  db: Store,
  key: string,
  operation: "ignore" | "restore",
  body: Record<string, unknown>,
) {
  if (
    Object.keys(body).some(
      (field) => field !== "requestId" && field !== "questionId",
    )
  )
    throw Error("Unexpected field in inbox command");
  const item = attached(db, key);
  if (item.questionId !== body.questionId) throw Error("Question changed");
  if (operation === "ignore" && readable(item)) return markRead(db, key);
  if (operation === "restore" && item.muted !== true)
    throw Error("Item is not ignored");
  if (operation === "ignore" && item.muted === true)
    throw Error("Item is already ignored");
  if (operation === "ignore") item.muted = true;
  else delete item.muted;
  const result = db.db
    .prepare("UPDATE inbox SET body=? WHERE id=? AND source=?")
    .run(JSON.stringify(item), key, item.source);
  if (result.changes !== 1) throw Error("Inbox item changed");
  db.event(item.muted ? "inbox.ignored" : "inbox.restored", key);
  // A later restore can already be in the next snapshot. The receipt
  // identifies the event even if no client sampled the muted state.
  return { itemId: key, throughSeq: db.seq() };
}

export function notifyRun(db: Store, r: Run, key: string, text: string) {
  if (r.status === "cancelled" || (r.parent && r.status !== "uncertain")) {
    withdraw(db, r.id);
    return;
  }
  publish(db, {
    id: key,
    source: r.id,
    subject: r.subject,
    text,
    kind:
      r.status === "completed"
        ? "unread"
        : r.status === "waiting"
          ? "question"
          : "review",
    form: r.status === "waiting" ? r.form : undefined,
    questionId: r.status === "waiting" ? r.questionId : undefined,
    requiresResolution: r.status === "uncertain" || undefined,
  });
}

export function migrateInbox(db: Store) {
  db.db
    .exec(`CREATE TABLE inbox (id TEXT PRIMARY KEY, source TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
    PRAGMA user_version=5;`);
  // Keep existing decisions and the latest failure, never replay past successes.
  const latest = new Set<string>();
  for (const r of db.all<Run>("runs").reverse()) {
    if (!r.subject) continue;
    const failure =
      !r.parent && r.status === "failed" && !latest.has(r.subject);
    if (!r.parent) latest.add(r.subject);
    if (!failure && r.status !== "waiting" && r.status !== "uncertain")
      continue;
    const key = id();
    db.db
      .prepare(
        `UPDATE entries SET body=json_set(body,'$.id',?)
      WHERE rowid=(SELECT max(rowid) FROM entries WHERE json_extract(body,'$.run')=?
        AND json_extract(body,'$.subject')=? AND json_extract(body,'$.role')<>'You')`,
      )
      .run(key, r.id, r.subject);
    notifyRun(db, r, key, r.question ?? r.result ?? r.status);
  }
}
