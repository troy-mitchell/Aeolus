// Remove only Aeolus-owned artifacts. The journal has no transcript text
// and can be retried after a crash without issuing another native request.
import { join } from "node:path";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { home } from "./config.ts";
import type { Exchange, Store } from "./db.ts";
import { isDeleted } from "./deleted.ts";
import { invalidate, publish, withdraw, type Notice } from "./inbox.ts";

type Cleanup = { subject: string; runs: string[]; attempts: string[] };

export function artifacts(db: Store, subject: string): Cleanup {
  const runs = db.db
    .prepare("SELECT id FROM runs WHERE json_extract(body,'$.subject')=?")
    .all(subject)
    .map((r) => String(r.id));
  const attempts = db.db
    .prepare(
      `SELECT a.id FROM attempts a JOIN runs r
    ON r.id=json_extract(a.body,'$.run') WHERE json_extract(r.body,'$.subject')=?`,
    )
    .all(subject)
    .map((r) => String(r.id));
  const record = { subject, runs, attempts };
  files(record, false);
  return record;
}

function files({ subject, runs, attempts }: Cleanup, remove: boolean) {
  if (
    subject === "main" ||
    [subject, ...runs, ...attempts].some((k) => !/^[\w-]+$/.test(k))
  )
    throw Error("Invalid cleanup handle");
  function directory(path: string) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return false;
    if (
      !st.isDirectory() ||
      st.uid !== process.getuid!() ||
      realpathSync(path) !== path
    )
      throw Error("Unsafe state directory");
    return true;
  }
  function file(path: string) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return;
    if (!st.isFile() || st.uid !== process.getuid!() || st.nlink !== 1)
      throw Error("Unsafe state file");
    if (remove) unlinkSync(path);
  }
  const drafts = join(home, "drafts");
  if (remove && !directory(drafts)) mkdirSync(drafts, { mode: 0o700 });
  if (directory(drafts)) {
    const base = "draft-" + subject;
    const marker = join(drafts, base + ".retired");
    // A disconnected editor with an empty draft can otherwise recreate it.
    if (remove && !lstatSync(marker, { throwIfNoEntry: false }))
      writeFileSync(marker, "", { flag: "wx", mode: 0o600, flush: true });
    file(join(drafts, base + ".json"));
    for (const name of readdirSync(drafts)) {
      if (
        name.startsWith(base + ".") &&
        /^[a-f\d-]{36}\.tmp$/i.test(name.slice(base.length + 1))
      )
        file(join(drafts, name));
    }
  }
  const workers = join(home, "workers");
  if (directory(workers)) {
    for (const id of attempts)
      for (const ext of [
        "activity",
        "cancel",
        "closed",
        "delegate",
        "delegate.history",
        "delegate.wait",
        "delegate.wait-end",
        "done",
        "inputs",
        "interim",
        "interrupt",
        "stoppable",
        "timeline",
        "pid",
        "progress",
        "quota",
        "session",
        "rules",
        "tmp",
        "work",
      ])
        file(join(workers, id + "." + ext));
  }
  const instructions = join(home, "instructions");
  if (directory(instructions))
    for (const id of runs) {
      const dir = join(instructions, id);
      if (directory(dir)) file(join(dir, "delegation.md"));
    }
}

// Erase the console's own copies. A request can precede its dispatch or
// answer a question about it, so follow the links recorded between turns.
// Everything that another conversation received stays.
function eraseTurns(db: Store, subject: string) {
  const exchanges = db.all<Exchange>("exchanges");
  // A model may be reading the deleted text for these turns right now. Mark
  // them here, so that a daemon that stops before their end knows it too.
  for (const x of exchanges)
    if (x.status === "running" && !x.job)
      db.put("exchanges", { ...x, deleted: true });
  const turns = exchanges.filter((x) => x.status === "done");
  const links = new Map<string, string[]>();
  const replies = new Map<string, string[]>();
  for (const x of turns) {
    const used = [...(x.sources ?? []), x.prior, x.respondingTo].filter(
      (id) => id !== undefined,
    );
    links.set(x.id, used);
    for (const id of used) replies.set(id, [...(replies.get(id) ?? []), x.id]);
  }
  function follow(start: Exchange[], next: (id: string) => string[]) {
    const found = new Set(start.map((x) => x.id));
    for (const id of found) for (const other of next(id)) found.add(other);
    return found;
  }
  const others = turns.filter((x) => x.subject && x.subject !== subject);
  const kept = follow(others, (id) => links.get(id) ?? []);
  const quoted = new Set(others.map((x) => x.prior));
  const gone = follow(
    turns.filter(
      (x) =>
        !kept.has(x.id) &&
        (x.subject === subject ||
          (x.candidates?.length && x.candidates.every((id) => id === subject))),
    ),
    (id) =>
      [...(links.get(id) ?? []), ...(replies.get(id) ?? [])].filter(
        (other) => !kept.has(other),
      ),
  );
  const silenced: string[] = [];
  const relabel = db.db.prepare(
    `UPDATE entries SET body=json_set(body,'$.text',?)
    WHERE json_extract(body,'$.subject')='main' AND json_extract(body,'$.run')=?
      AND json_extract(body,'$.text')=?`,
  );
  for (const x of turns) {
    if (gone.has(x.id)) {
      // Overwrite the text, so that an older daemon cannot show it either.
      // Its status turns are never a focus, a prior answer or a question.
      db.put("exchanges", {
        id: x.id,
        seq: x.seq,
        text: "",
        status: "done",
        kind: "status",
        deleted: true,
      } satisfies Exchange);
      withdraw(db, x.id);
      continue;
    }
    const owned = x.subject === subject;
    if (!owned && !x.candidates?.includes(subject)) continue;
    if (owned) {
      delete x.subject;
      delete x.run;
      delete x.inputId;
      withdraw(db, x.id);
      if (!quoted.has(x.id)) {
        x.kind = "status";
        delete x.answer;
        silenced.push(x.id);
      }
    }
    if (x.candidates) {
      x.candidates = x.candidates.filter((id) => id !== subject);
      // The question lists one conversation per line, by ID and title.
      const answer = x.answer
        ?.split("\n")
        .filter((line) => !line.startsWith(subject + " "))
        .join("\n");
      if (answer !== undefined && answer !== x.answer) {
        relabel.run(answer, x.id, x.answer!);
        x.answer = answer;
      }
    }
    db.put("exchanges", x);
  }
  db.db
    .prepare(
      `DELETE FROM entries WHERE json_extract(body,'$.subject')='main' AND (
      json_extract(body,'$.run') IN (SELECT value FROM json_each(?)) OR (
      json_extract(body,'$.run') IN (SELECT value FROM json_each(?))
      AND json_extract(body,'$.role')<>'You'))`,
    )
    .run(JSON.stringify([...gone]), JSON.stringify(silenced));
  for (const { source, action } of db.all<Notice>("inbox"))
    if (
      action?.type === "selectSession" &&
      action.options.some((o) => o.managedSubject === subject)
    )
      withdraw(db, source);
}

// Call inside the transaction that reports the result, with no active work
// left. Nothing here depends on the console module. A repeated call finds
// the work done.
export function forget(db: Store, key: string, record: Cleanup) {
  const { subject } = record;
  if (isDeleted(db, subject)) return;
  const sql = db.db;
  sql
    .prepare("INSERT INTO deleted_subjects VALUES(?,?,?)")
    .run(subject, Date.now(), db.subject(subject).title);
  const ids = new Set([subject, ...record.runs, ...record.attempts]);
  for (const r of sql
    .prepare("SELECT id FROM inputs WHERE json_extract(body,'$.subject')=?")
    .all(subject))
    ids.add(String(r.id));
  for (const item of db.all<Notice>("inbox")) {
    if (item.subject === subject) {
      ids.add(item.id);
      withdraw(db, item.source);
    }
  }
  invalidate(db, subject);
  eraseTurns(db, subject);
  // Tombstone used request IDs. Deleting a receipt outright would allow
  // a client retry to recreate the subject or replay an old command.
  // A read or ignored result can have left the inbox already. Its
  // transcript address still identifies the command receipt and events.
  const addresses =
    "SELECT json_extract(body,'$.id') FROM entries WHERE json_extract(body,'$.subject')=?";
  sql
    .prepare(
      `UPDATE receipts SET input=NULL,output=NULL WHERE
    json_extract(output,'$.subjectId')=? OR
    json_extract(output,'$.runId') IN (SELECT id FROM runs WHERE json_extract(body,'$.subject')=?) OR
    json_extract(output,'$.inputId') IN (SELECT id FROM inputs WHERE json_extract(body,'$.subject')=?) OR
    json_extract(output,'$.itemId') IN (${addresses})`,
    )
    .run(subject, subject, subject, subject);
  sql.prepare(`DELETE FROM events WHERE entity IN (${addresses})`).run(subject);
  const dropEvent = sql.prepare("DELETE FROM events WHERE entity=?");
  for (const entity of ids) dropEvent.run(entity);
  sql
    .prepare(
      `DELETE FROM entries WHERE json_extract(body,'$.subject')=? OR
    json_extract(body,'$.run') IN (SELECT id FROM runs WHERE json_extract(body,'$.subject')=?)`,
    )
    .run(subject, subject);
  sql
    .prepare(
      `DELETE FROM attempts WHERE json_extract(body,'$.run') IN
    (SELECT id FROM runs WHERE json_extract(body,'$.subject')=?)`,
    )
    .run(subject);
  for (const table of ["inputs", "sessions", "runs"])
    sql
      .prepare(
        "DELETE FROM " + table + " WHERE json_extract(body,'$.subject')=?",
      )
      .run(subject);
  sql.prepare("DELETE FROM work WHERE subject=?").run(subject);
  sql.prepare("DELETE FROM subjects WHERE id=?").run(subject);
  // Invalidate any summary derived from a deleted report, including one
  // currently being generated by another console branch. Only the console
  // module creates this table.
  if (
    sql.prepare("SELECT 1 FROM sqlite_master WHERE name='main_summary'").get()
  )
    sql.exec(
      "UPDATE main_summary SET version=version+1,through=0,eventThrough=0,summary=''",
    );
  sql
    .prepare("INSERT INTO local_cleanup VALUES(?,?)")
    .run(key, JSON.stringify(record));
  db.event("subject.deleted", key);
}

export function cleanFiles(db: Store, key?: string) {
  for (const row of db.db
    .prepare("SELECT id,body FROM local_cleanup WHERE ? IS NULL OR id=?")
    .all(key ?? null, key ?? null)) {
    const source = String(row.id);
    try {
      files(JSON.parse(String(row.body)), true);
      db.db.prepare("DELETE FROM local_cleanup WHERE id=?").run(source);
    } catch {
      db.tx(() => {
        const text =
          "Local records deleted. File cleanup failed. Check the private state directory and restart to retry file cleanup.";
        const id = db.entry("main", "Console", text, source);
        withdraw(db, source);
        publish(db, { id, source, subject: "main", kind: "review", text });
      });
    }
  }
}
