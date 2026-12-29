import type { Entry, RoutingResult, Run, Store } from "../../core/db.ts";

// Write what is missing of one public architect reply. Its ID names the
// attempt, the position and the text, so a live post, a restart and the
// settlement all find the same row. Returns whether the project entry is new.
// A result with `routing` is the final report of its run.
export function postReply(
  db: Store,
  r: Run,
  reply: { id: string; text: string; commandIds?: string[]; at?: number },
  mirror: boolean,
  routing: RoutingResult | null = null,
) {
  const { id, text, commandIds } = reply;
  const s = db.subject(r.subject);
  const architect = r.architect ?? s.adapter;
  const inputId = routing ? undefined : commandIds?.[0];
  const find = (subject: string) => {
    const row = db.db
      .prepare(
        `SELECT rowid AS position, body FROM entries
        WHERE json_extract(body,'$.subject')=? AND json_extract(body,'$.id')=?
        ORDER BY rowid DESC LIMIT 1`,
      )
      .get(subject, id);
    return (
      row && {
        position: Number(row.position),
        entry: JSON.parse(String(row.body)) as Entry,
      }
    );
  };
  const own = find(s.id);
  const at = own?.entry.at ?? reply.at ?? Date.now();
  if (!own)
    db.entry(
      s.id,
      { role: "Architect", architect, at },
      text,
      r.id,
      inputId,
      commandIds,
      undefined,
      id,
    );
  else if (
    own.entry.inputId !== inputId ||
    !own.entry.commandIds !== !commandIds
  ) {
    // A background return that turned out to be the last report is no
    // longer an intermediate update.
    db.db
      .prepare("UPDATE entries SET body=? WHERE rowid=?")
      .run(JSON.stringify({ ...own.entry, inputId, commandIds }), own.position);
    db.event("message", s.id);
  }
  if (!mirror) return !own;
  const shown = find("main");
  if (!shown)
    db.entry(
      "main",
      { role: s.title, architect, at },
      text,
      r.id,
      undefined,
      commandIds,
      routing,
      id,
    );
  else if (routing && shown.entry.routing === null) {
    // Console inference reads results once, behind a cursor over the row
    // position. The cursor may have passed this row while it was display-only.
    db.db
      .prepare(
        "UPDATE entries SET rowid=(SELECT max(rowid)+1 FROM entries), body=? WHERE rowid=?",
      )
      .run(
        JSON.stringify({ ...shown.entry, commandIds, routing }),
        shown.position,
      );
    db.event("message", "main");
  }
  return !own;
}

// Whether the conversation has an entry with this ID.
export function posted(db: Store, subject: string, id: string) {
  return !!db.db
    .prepare(
      "SELECT 1 FROM entries WHERE json_extract(body,'$.subject')=? AND json_extract(body,'$.id')=?",
    )
    .get(subject, id);
}
