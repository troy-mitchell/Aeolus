// Conversations written straight into a fixture daemon's database. The
// daemon reads it four times a second, like changes of its own.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

/**
 * Drive a real worker through a complete public result and a delayed exit.
 * The reply has its entry and its notice while the turn is still running.
 */
export async function liveReply(f, subject, inspect) {
  const { runId } = await f.api("subjects/" + subject + "/send", {
    text: "fixture-live-reply",
  });
  const run = (s) => s.runs.find((r) => r.id === runId);
  let address;
  try {
    const live = await f.until((s) => run(s)?.interimReply?.readId);
    address = run(live).interimReply.readId;
    assert.equal(run(live).status, "running");
    assert.equal(run(live).interimReply.text, undefined);
    assert.equal(live.entries.filter((e) => e.id === address).length, 1);
    assert.deepEqual(
      live.inbox.filter((i) => i.source === runId).map((i) => i.id),
      [address],
    );
    await inspect(address);
    await f.until((s) => run(s)?.interimReply?.read);
  } finally {
    writeFileSync(f.dir + "/settle-preview", "");
  }
  const done = await f.until((s) => run(s)?.status === "completed");
  const entries = done.entries.filter(
    (e) => e.subject === subject && e.id === address,
  );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].text, "ok fixture-live-reply");
  assert(!done.inbox.some((i) => i.id === address || i.source === runId));
}

const paragraphs = [
  "The import reads each record **once** and keeps the order of the source. A record without an identifier is reported with its line number.",
  "Two of the checks need `libexample 2.4` or later. See [the notes](https://example.com/notes) before changing the limit.",
  "这一步只读取本地文件，不会访问网络。完成后会列出跳过的记录以及原因。",
  "- first the header\n- then every record\n  - with its fields\n- finally the totals",
  "```ts\nfor (const record of records) {\n  if (!record.id) report(record.line);\n  else store(record); // keeps the first of two equal identifiers\n}\n```",
  "| Check | Result |\n| --- | --- |\n| Order | kept |\n| Duplicates | 12 skipped |",
];

/** A reply of about `blocks` paragraphs. The first and last line name it. */
export const reply = (name, blocks) =>
  [
    `Reply ${name} begins here.`,
    ...Array.from({ length: blocks }, (_, i) => paragraphs[i % 6]),
    `Reply ${name} ends here.`,
  ].join("\n\n");

export function database(f) {
  function write(change) {
    const db = new DatabaseSync(f.dir + "/state/state.sqlite");
    try {
      db.exec("PRAGMA busy_timeout=5000; BEGIN IMMEDIATE");
      change(db);
      db.prepare("INSERT INTO events(topic,entity,at) VALUES(?,?,?)").run(
        "message",
        "seeded",
        Date.now(),
      );
      db.exec("COMMIT");
    } finally {
      db.close();
    }
  }
  const put = (table, row) =>
    write((db) =>
      db
        .prepare(`INSERT OR REPLACE INTO ${table} VALUES(?,?)`)
        .run(row.id, JSON.stringify(row)),
    );
  return {
    write,
    /** Add or replace a row of a table that has an id and a body. */
    put,
    subject: (id, title) =>
      put("subjects", {
        id,
        title,
        cwd: f.cwd,
        key: f.cwd,
        adapter: "claude",
        session: crypto.randomUUID(),
        turns: 0,
        resume: false,
      }),
    /** The console detaches a conversation or restores it. */
    detach: (id, detached = true) =>
      write((db) =>
        db
          .prepare(
            "UPDATE subjects SET body=json_set(body,'$.detached',json(?)) WHERE id=?",
          )
          .run(String(detached), id),
      ),
    /** A question to the console itself. Its entry says when it was asked. */
    exchange(id, text, answer) {
      put("exchanges", { id, text, answer, status: "done", kind: "status" });
      this.entries(user("main", id, text));
    },
    run: (run) => put("runs", { status: "completed", text: "", ...run }),
    /** @param {object[]} rows With id, subject, role, text and run. */
    entries: (...rows) =>
      write((db) => {
        const insert = db.prepare("INSERT INTO entries VALUES(?)");
        for (const row of rows)
          insert.run(JSON.stringify({ at: Date.now(), ...row }));
      }),
    /** Replace the text of an entry. */
    text: (id, text) =>
      write((db) =>
        db
          .prepare(
            "UPDATE entries SET body=json_set(body,'$.text',?) WHERE json_extract(body,'$.id')=?",
          )
          .run(text, id),
      ),
    /** An unread reply, or a failure with the kind "review". */
    notice: (id, subject, run, kind = "unread") =>
      write((db) =>
        db.prepare("INSERT INTO inbox VALUES(?,?,?)").run(
          id,
          run,
          JSON.stringify({
            id,
            source: run,
            subject,
            kind,
            text: "Synthetic notice",
            at: Date.now(),
          }),
        ),
      ),
  };
}

const user = (subject, id, text, run = id) => ({
  id: "ask-" + id,
  subject,
  run,
  role: "You",
  text,
});
const architect = (subject, id, text, run = id) => ({
  id: "reply-" + id,
  subject,
  run,
  role: "Architect",
  architect: "claude",
  text,
});
/** A request and its answer. Their run is `id`. */
export const turn = (subject, id, text, answer) => [
  user(subject, id, text),
  architect(subject, id, answer),
];

/**
 * A project with `count` turns, one minute apart. The runs of the turns in
 * `shown` put them on the console as well.
 */
export function long(data, id, count, shown = []) {
  const start = Date.now() - count * 60000;
  data.subject(id, "Field notes");
  data.entries(
    ...Array.from({ length: count }, (_, i) =>
      turn(
        id,
        id + i,
        `Request ${i}: check the exported records again`,
        reply(id + i, 1 + ((i * 7) % 13)),
      ).map((e) => ({ ...e, at: start + i * 60000 })),
    ).flat(),
  );
  for (const i of shown)
    data.run({
      id: id + i,
      subject: id,
      started: start + i * 60000,
      ended: start + i * 60000 + 1000,
    });
}
