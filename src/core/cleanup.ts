// Remove only Aeolus-owned artifacts. The journal has no transcript text
// and can be retried after a crash without issuing another native request.
import { join } from "node:path";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Checkout, Source } from "../contracts/checkout.ts";
import { executors } from "../modules/executors/index.ts";
import { alive, childGroupAlive, home } from "./config.ts";
import type { Exchange, Store } from "./db.ts";
import { resetSummary } from "./archive.ts";
import { isDeleted, projectQuestion } from "./deleted.ts";
import { invalidate, publish, revise, withdraw, type Notice } from "./inbox.ts";

type Process = { pid?: number; birth?: string };
type Cleanup = {
  subject: string;
  runs: string[];
  attempts: string[];
  // Only this version knows the fields below. They stay out of
  // `local_cleanup`, because an older daemon removes a finished row.
  writers?: { attempt: string; worker?: Process; group?: Process }[];
  executors?: { alias: string; session: string }[];
  checkouts?: Abandoned[];
  // Retried when the daemon starts. Its notice is already in the inbox.
  failed?: true;
};
// A managed worktree whose run is gone. The worktree owner releases or
// reports it.
export type Abandoned = {
  id: string;
  title?: string;
  source?: Source;
  checkout: Checkout;
  kept?: true;
};

// Work that outlives the transaction of a deletion. A row leaves when its
// work is done. An older daemon ignores the table.
type Kind = "files" | "scratch" | "worktree" | "session";
export function journal(
  db: Store,
  kind: Kind,
  id: string,
  subject: string,
  body: object,
) {
  db.db
    .prepare(
      `INSERT INTO deletion_journal VALUES(?,?,?,?)
      ON CONFLICT(kind,id)
      DO UPDATE SET subject=excluded.subject,body=excluded.body`,
    )
    .run(kind, id, subject, JSON.stringify(body));
}
export function journaled<T>(db: Store, kind: Kind, subject?: string) {
  return db.db
    .prepare(
      `SELECT id,subject,body FROM deletion_journal
      WHERE kind=? AND (? IS NULL OR subject=?) ORDER BY rowid`,
    )
    .all(kind, subject ?? null, subject ?? null)
    .map((row) => ({
      id: String(row.id),
      subject: String(row.subject),
      body: JSON.parse(String(row.body)) as T,
    }));
}
export function settle(db: Store, kind: Kind, id: string) {
  db.db
    .prepare("DELETE FROM deletion_journal WHERE kind=? AND id=?")
    .run(kind, id);
}

// Tell the user what a deletion could not remove. Call with fixed text,
// titles, paths and identifiers only.
export function report(db: Store, source: string, text: string) {
  db.tx(() => {
    const turn = db.db
      .prepare("SELECT 1 FROM exchanges WHERE id=?")
      .get(source);
    const id = db.entry("main", "Console", text, turn ? source : undefined);
    publish(db, { id, source, subject: "main", kind: "review", text });
  });
}

// Checkouts that no other run of the conversation took over.
export function checkouts(db: Store, subject: string): Abandoned[] {
  const found = new Map<string, Abandoned>();
  for (const row of db.db
    .prepare(
      `SELECT id,json_extract(body,'$.source') AS source,
        json_extract(body,'$.checkout') AS checkout FROM runs
      WHERE json_extract(body,'$.subject')=?
        AND json_type(body,'$.checkout')='object'
        AND json_extract(body,'$.checkout.state')<>'released'
      ORDER BY json_extract(body,'$.checkout.state')='transferred' DESC,rowid`,
    )
    .all(subject)) {
    const checkout = JSON.parse(String(row.checkout)) as Checkout;
    const source = row.source
      ? (JSON.parse(String(row.source)) as Source)
      : undefined;
    found.set(checkout.directory, { id: String(row.id), source, checkout });
  }
  return [...found.values()];
}
export const operating = ({ checkout }: Abandoned) =>
  checkout.state === "creating" || checkout.state === "releasing";

export function artifacts(db: Store, subject: string): Cleanup {
  const runs = db.db
    .prepare(
      `SELECT id,json_extract(body,'$.executor') AS alias,
        json_extract(body,'$.executorSession') AS session
      FROM runs WHERE json_extract(body,'$.subject')=?`,
    )
    .all(subject);
  const attempts = db.db
    .prepare(
      `SELECT a.id,json_extract(a.body,'$.pid') AS pid,
        json_extract(a.body,'$.birth') AS birth FROM attempts a JOIN runs r
    ON r.id=json_extract(a.body,'$.run') WHERE json_extract(r.body,'$.subject')=?`,
    )
    .all(subject);
  const elsewhere = new Set(
    db.db
      .prepare(
        `SELECT DISTINCT json_extract(body,'$.executorSession') AS session
        FROM runs WHERE json_extract(body,'$.subject')<>?`,
      )
      .all(subject)
      .map((r) => r.session),
  );
  const sessions = new Map(
    runs
      .filter((r) => r.alias && r.session && !elsewhere.has(r.session))
      .map((r) => {
        const item = { alias: String(r.alias), session: String(r.session) };
        return [item.alias + "/" + item.session, item] as const;
      }),
  );
  const record: Cleanup = {
    subject,
    runs: runs.map((r) => String(r.id)),
    attempts: attempts.map((r) => String(r.id)),
    executors: [...sessions.values()],
    checkouts: checkouts(db, subject),
  };
  if (record.checkouts!.some(operating))
    throw Error("A worktree operation is in progress. Try again.");
  files(record, false);
  // A worker publishes its result before it exits, so it can still write.
  record.writers = attempts.flatMap((r) => {
    const attempt = String(r.id);
    const worker = { pid: Number(r.pid), birth: String(r.birth) };
    const group = processGroup(attempt);
    const item = {
      attempt,
      worker: alive(worker) ? worker : undefined,
      group: group?.birth && childGroupAlive(group) ? group : undefined,
    };
    return item.worker || item.group ? [item] : [];
  });
  return record;
}
function processGroup(attempt: string): Process | undefined {
  try {
    return JSON.parse(
      readFileSync(join(home, "workers", attempt + ".pid"), "utf8"),
    );
  } catch {
    // The worker started no client, or its file is already gone.
  }
}
function writing({ writers = [] }: Cleanup) {
  return writers.filter((w) => alive(w.worker) || childGroupAlive(w.group));
}

// Attempts and conversations of deleted work that a process can still touch.
export function writers(db: Store) {
  const attempts = new Set<string>();
  const subjects = new Set<string>();
  for (const { subject, body } of journaled<Cleanup>(db, "files"))
    for (const { attempt } of writing(body)) {
      attempts.add(attempt);
      subjects.add(subject);
    }
  return { attempts, subjects };
}

function files(record: Cleanup, remove: boolean) {
  const { subject, runs, attempts } = record;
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
  function file(path: string, socket = false) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (!st) return;
    if (
      !(st.isFile() || (socket && st.isSocket())) ||
      st.uid !== process.getuid!() ||
      st.nlink !== 1
    )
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
    for (const id of attempts) {
      for (const ext of [
        "activity",
        "cancel",
        "closed",
        "delegate",
        "delegate.declined",
        "delegate.history",
        "delegate.off",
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
        "service",
        "session",
        "rules",
        "tmp",
        "work",
      ])
        file(join(workers, id + "." + ext));
      file(join(workers, id + ".sock"), true);
    }
  }
  const instructions = join(home, "instructions");
  if (directory(instructions))
    for (const id of runs) {
      const dir = join(instructions, id);
      if (!directory(dir)) continue;
      file(join(dir, "delegation.md"));
      if (remove && !readdirSync(dir).length) rmdirSync(dir);
    }
  for (const { alias, session } of record.executors ?? [])
    executors.forget(alias, home, session, remove);
}

// Console turns that belong to these conversations only. A request can
// precede its dispatch or answer a question about it, so follow the links
// recorded between turns. Everything that another conversation received stays.
export function ownTurns(
  exchanges: Exchange[],
  owns: (subject: string) => boolean,
) {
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
  const others = turns.filter((x) => x.subject && !owns(x.subject));
  const kept = follow(others, (id) => links.get(id) ?? []);
  return follow(
    turns.filter(
      (x) =>
        !kept.has(x.id) &&
        ((x.subject && owns(x.subject)) ||
          (x.candidates?.length && x.candidates.every(owns))),
    ),
    (id) =>
      [...(links.get(id) ?? []), ...(replies.get(id) ?? [])].filter(
        (other) => !kept.has(other),
      ),
  );
}

// Erase the console's own copies.
function eraseTurns(db: Store, subject: string) {
  const exchanges = db.all<Exchange>("exchanges");
  // A model may be reading the deleted text for these turns right now. Mark
  // them here, so that a daemon that stops before their end knows it too.
  for (const x of exchanges)
    if (x.status === "running" && !x.job)
      db.put("exchanges", { ...x, deleted: true });
  const turns = exchanges.filter((x) => x.status === "done");
  const gone = ownTurns(turns, (id) => id === subject);
  const quoted = new Set(
    turns.filter((x) => x.subject && x.subject !== subject).map((x) => x.prior),
  );
  const silenced: string[] = [];
  const relabel = db.db.prepare(
    `UPDATE entries SET body=json_set(body,'$.text',?)
    WHERE json_extract(body,'$.subject')='main' AND json_extract(body,'$.run')=?
      AND json_extract(body,'$.text')=?`,
  );
  const rephrase = (x: Exchange, answer: string) => {
    relabel.run(answer, x.id, x.answer!);
    x.answer = answer;
  };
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
    if (x.archived?.includes(subject)) forgetArchived(db, x, subject, rephrase);
    else if (!owned && !x.candidates?.includes(subject)) continue;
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
      if (answer !== undefined && answer !== x.answer) rephrase(x, answer);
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
}

// The question belongs to the user's request, not to the conversation that
// it offered. An open one stays open, so that the request is not lost.
function forgetArchived(
  db: Store,
  x: Exchange,
  subject: string,
  rephrase: (x: Exchange, answer: string) => void,
) {
  const open = db.pendingNotices(true).find((n) => n.source === x.id);
  const action = open?.action;
  x.archived = x.archived!.filter((id) => id !== subject);
  if (action?.type === "selectArchived" && x.archived.length) {
    const kept = (_: unknown, i: number) => action.options[i].id !== subject;
    revise(db, {
      ...open!,
      form: { choices: open!.form!.choices.filter(kept) },
      action: { ...action, options: action.options.filter(kept) },
    });
    return;
  }
  const request =
    action?.type === "selectArchived" ||
    action?.type === "archived" ||
    action?.type === "replaceArchived"
      ? action.request
      : open && x.clarify === "project" && x;
  if (!request)
    return rephrase(
      x,
      "This message was about a conversation that is deleted.",
    );
  rephrase(x, "The archived conversation is deleted. " + projectQuestion);
  Object.assign(x, {
    kind: "clarify",
    clarify: "project",
    sources: request.sources,
    prior: request.prior,
  });
  revise(db, {
    ...open!,
    kind: "question",
    text: x.answer!,
    form: undefined,
    action: undefined,
  });
}

// Call inside the transaction that reports the result, with no active work
// left. Nothing here depends on the console module. A repeated call finds
// the work done.
export function forget(db: Store, key: string, record: Cleanup) {
  const { subject, runs, attempts } = record;
  if (isDeleted(db, subject)) return;
  const sql = db.db;
  const { title } = db.subject(subject);
  sql
    .prepare("INSERT INTO deleted_subjects VALUES(?,?,?)")
    .run(subject, Date.now(), title);
  const ids = new Set([subject, ...runs, ...attempts]);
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
  // currently being generated by another console branch.
  resetSummary(db);
  const handles = { subject, runs, attempts };
  sql
    .prepare("INSERT INTO local_cleanup VALUES(?,?)")
    .run(key, JSON.stringify(handles));
  journal(db, "files", key, subject, {
    ...handles,
    writers: record.writers,
    executors: record.executors,
  });
  const scratch = sql.prepare("SELECT 1 FROM executor_scratch WHERE attempt=?");
  for (const attempt of attempts)
    if (scratch.get(attempt)) journal(db, "scratch", attempt, subject, {});
  for (const item of record.checkouts ?? [])
    journal(db, "worktree", item.id, subject, { ...item, title });
  db.event("subject.deleted", key);
}

// Without a key this retries earlier failures too. Do that at startup only,
// because each failure publishes a notice.
export function cleanFiles(db: Store, key?: string) {
  const pending = new Map(
    db.db
      .prepare("SELECT id,body FROM local_cleanup")
      .all()
      .map((r) => [String(r.id), JSON.parse(String(r.body)) as Cleanup]),
  );
  for (const { id, body } of journaled<Cleanup>(db, "files"))
    pending.set(id, body);
  for (const [source, record] of pending) {
    if (key !== undefined && key !== source) continue;
    // Look before the sweep. A process that ends later wrote before it.
    const busy = writing(record).length > 0;
    try {
      files(record, true);
    } catch {
      db.tx(() => {
        journal(db, "files", source, record.subject, {
          ...record,
          failed: true,
        });
        report(
          db,
          source,
          "Local records deleted. File cleanup failed. Check the private state directory and restart to retry file cleanup.",
        );
      });
      continue;
    }
    if (busy) {
      if (record.failed)
        journal(db, "files", source, record.subject, {
          ...record,
          failed: undefined,
        });
      continue;
    }
    db.tx(() => {
      db.db.prepare("DELETE FROM local_cleanup WHERE id=?").run(source);
      settle(db, "files", source);
    });
  }
}
