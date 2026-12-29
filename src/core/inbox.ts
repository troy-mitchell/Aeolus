import { createHash } from "node:crypto";
import type { SessionDecision } from "../contracts/session.ts";
import type { Form } from "../contracts/question.ts";
import type { Exchange, ReplyPreview, Run, Store, Subject } from "./db.ts";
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

// Keep the place and the address of an open item.
export function revise(db: Store, item: Notice) {
  db.db
    .prepare("UPDATE inbox SET body=? WHERE id=?")
    .run(JSON.stringify(item), item.id);
  db.event("inbox.updated", item.id);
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

// Open console decisions that address a conversation.
export function decisions(db: Store, subject: string) {
  const exchange = db.db.prepare("SELECT body FROM exchanges WHERE id=?");
  return db.all<Notice>("inbox").filter(({ action: a, source }) => {
    if (
      (a?.type === "confirmChange" && a.target.id === subject) ||
      (a?.type === "selectSubject" &&
        a.options.some((t) => t.id === subject)) ||
      (a?.type === "selectSession" &&
        a.options.some((o) => o.managedSubject === subject))
    )
      return true;
    const row = exchange.get(source);
    const x: Exchange | undefined = row && JSON.parse(String(row.body));
    return (
      !!x?.clarify &&
      (x.subject === subject || !!x.candidates?.includes(subject))
    );
  });
}

// Retire them when the conversation is hidden or returns.
export function invalidate(db: Store, subject: string) {
  for (const item of decisions(db, subject)) withdraw(db, item.source);
}

export const hidden = (s: Pick<Subject, "archived">) =>
  Error(
    s.archived
      ? "This conversation is archived. Restore it first."
      : "Conversation detached. Restore it first.",
  );

function attached(db: Store, key: string) {
  const item = db.get<Notice>("inbox", key);
  const row = db.db
    .prepare("SELECT body FROM subjects WHERE id=?")
    .get(item.subject);
  const owner: Subject | undefined = row && JSON.parse(String(row.body));
  if (owner?.detached) throw hidden(owner);
  if (item.id !== key) throw Error("Inbox item changed");
  return item;
}

// All notices of a run share one source, so the newest replaces the others.
function runNotice(db: Store, r: Run) {
  const row = db.db.prepare("SELECT body FROM inbox WHERE source=?").get(r.id);
  return row && (JSON.parse(String(row.body)) as Notice);
}

// Offer the latest reply of a turn that has not ended yet. It never replaces
// a decision or a failure, and a reply that already has its notice keeps it.
// Neither does it replace the notice of the open question `keep`.
export function notifyReply(
  db: Store,
  r: Run,
  key: string,
  text: string,
  keep?: string,
) {
  const current = runNotice(db, r);
  if (
    current &&
    (current.kind !== "unread" || current.id === key || current.id === keep)
  )
    return;
  publish(db, {
    id: key,
    source: r.id,
    subject: r.subject,
    kind: "unread",
    text,
  });
}

// A question that was answered or replaced takes its notice along, even when
// the reply that did so was never shown. Decisions and reviews stay.
export function retireReply(db: Store, r: Run, key: string) {
  const current = runNotice(db, r);
  if (current?.kind === "unread" && current.id === key) withdraw(db, r.id);
}

function readable(item: Notice) {
  return (
    !item.requiresResolution &&
    (item.kind === "unread" || item.kind === "review")
  );
}

// The worker numbers its public results before it replaces each preview.
// Equal text in another position, or a revision, is a different message.
export function previewKey(attempt: string, index: number, text: string) {
  return (
    "preview-" +
    createHash("sha256")
      // A preview carries well-formed text. The final receipt may not.
      .update(JSON.stringify([attempt, index, text.toWellFormed()]))
      .digest("base64url")
  );
}

export function offerPreview(r: Run, preview: ReplyPreview, index?: number) {
  // Workers supply display evidence only. Never accept a read from a file.
  delete preview.readId;
  delete preview.read;
  if (
    !r.attempt ||
    r.cancel ||
    r.parent ||
    r.status !== "running" ||
    preview.truncated !== false ||
    !preview.text.trim() ||
    index === undefined ||
    !Number.isSafeInteger(index) ||
    index < 0
  )
    return;
  const key = previewKey(r.attempt, index, preview.text);
  const reads = (r.previewReads ??= {});
  reads[key] ??= false;
  preview.readId = key;
  if (reads[key] === true) preview.read = true;
}

export function settledPreview(
  reads: Run["previewReads"],
  attempt: string,
  index: number,
  text: string,
) {
  if (!reads || text.length > 32768) return;
  const id = previewKey(attempt, index, text);
  if (typeof reads[id] === "boolean") return { id, read: reads[id] };
}

function readPreview(db: Store, key: string) {
  for (const r of db.active()) {
    const reads = r.previewReads;
    if (
      !reads ||
      typeof reads[key] !== "boolean" ||
      r.status !== "running" ||
      r.cancel ||
      r.parent
    )
      continue;
    db.managed(r.subject);
    if (!reads[key]) {
      reads[key] = true;
      for (const preview of [r.interimReply, r.interruptTimeline?.preview])
        if (preview?.readId === key) preview.read = true;
      db.put("runs", r);
      db.event("run.preview_read", r.id);
    }
    return true;
  }
  // A second client may have read it after settlement. Check the original
  // entry, not the console mirror, before acknowledging the duplicate.
  const entry = db.db
    .prepare(
      `SELECT json_extract(body, '$.subject') AS subject FROM entries
     WHERE json_extract(body, '$.id')=? AND json_extract(body, '$.subject')<>'main'
     ORDER BY rowid DESC LIMIT 1`,
    )
    .get(key);
  if (!entry) return false;
  db.managed(String(entry.subject));
  return true;
}

// Settlement must not offer a reply again after its notice was read. Unlike a
// provisional text the entry stays readable while its run is being cancelled.
function rememberRead(db: Store, item: Notice) {
  const row = db.db
    .prepare("SELECT body FROM runs WHERE id=?")
    .get(item.source);
  if (!row) return;
  const r: Run = JSON.parse(String(row.body));
  if (r.previewReads?.[item.id] !== false) return;
  r.previewReads[item.id] = true;
  if (r.interimReply?.readId === item.id) r.interimReply.read = true;
  db.put("runs", r);
  db.event("run.preview_read", r.id);
}

export function markRead(db: Store, key: string) {
  if (
    /^preview-[\w-]{43}$/.test(key) &&
    !db.db.prepare("SELECT 1 FROM inbox WHERE id=?").get(key) &&
    readPreview(db, key)
  )
    return { itemId: key };
  const item = attached(db, key);
  if (!readable(item))
    throw Error("This item requires a response or resolution");
  rememberRead(db, item);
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

export function notifyRun(
  db: Store,
  r: Run,
  key: string,
  text: string,
  read = false,
) {
  const current = runNotice(db, r);
  if (
    r.status === "cancelled" ||
    (read && r.status === "completed") ||
    (r.parent && r.status !== "uncertain")
  ) {
    // Nothing takes the place of an earlier reply here, so it stays unread.
    if (current?.kind !== "unread") withdraw(db, r.id);
    return;
  }
  if (
    r.status === "completed" &&
    current?.kind === "unread" &&
    current.id === key
  )
    return;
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
