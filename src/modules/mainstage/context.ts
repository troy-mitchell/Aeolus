import { summaryLimit } from "../../contracts/architect.ts";
import type { Store } from "../../core/db.ts";
import { checkDeletions, deletions } from "../../core/deleted.ts";
import type { ModelSettings } from "../../core/models.ts";
import type { ConsoleProfile } from "../profiles/index.ts";
import { estimate, infer, overhead, nativeFraming } from "./inference.ts";
import type { ModelService } from "../models/index.ts";
import type { Exchange } from "./types.ts";

export { estimate } from "./inference.ts";
type Summary = {
  version: number;
  through: number;
  eventThrough: number;
  summary: string;
};
type Row = { seq: number; line: string; event: boolean; done: boolean };

// Consult only the selected subject's last visible reply as it stood
// before the user sent this turn. Path verification uses the first page locally.
// A reply missed while its turn ran is stored after later ones, so go by time.
export function precedingReply(
  db: Store,
  subject: string,
  exchange: string,
  earlier = 0,
  page?: number,
  run?: string,
) {
  const size = page ? 4096 : 32768;
  const row = db.db
    .prepare(
      `SELECT substr(json_extract(e.body,'$.text'),?,?) AS reply
      FROM entries e LEFT JOIN runs r ON r.id=json_extract(e.body,'$.run')
      WHERE json_extract(e.body,'$.subject')=?
        AND json_extract(e.body,'$.role')='Architect'
        AND json_extract(r.body,'$.parent') IS NULL
        AND (? IS NULL OR json_extract(e.body,'$.run')=?)
        AND (r.id IS NULL OR json_extract(r.body,'$.subject')=?)
        AND e.rowid < (SELECT rowid FROM entries WHERE json_extract(body,'$.subject')='main'
          AND json_extract(body,'$.run')=? AND json_extract(body,'$.role')='You'
          ORDER BY rowid DESC LIMIT 1)
      ORDER BY json_extract(e.body,'$.at') DESC, e.rowid DESC LIMIT 1 OFFSET ?`,
    )
    .get(
      1 + ((page ?? 1) - 1) * size,
      size + 1,
      subject,
      run ?? null,
      run ?? null,
      subject,
      exchange,
      earlier,
    );
  const chars = Array.from(String(row?.reply ?? ""));
  return {
    text: chars.slice(0, size).join(""),
    page: page ?? 1,
    more: chars.length > size,
  };
}

export class History {
  db: Store;
  compacting?: Promise<void>;
  private readonly models: ModelService;
  constructor(db: Store, models: ModelService) {
    this.models = models;
    this.db = db;
    db.db.exec(`CREATE TABLE IF NOT EXISTS main_summary (
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER, through INTEGER, eventThrough INTEGER, summary TEXT
    ); INSERT OR IGNORE INTO main_summary VALUES(1,0,0,0,'');`);
  }
  current() {
    return this.db.db
      .prepare("SELECT * FROM main_summary WHERE id=1")
      .get() as Summary;
  }
  snapshot(x: Exchange, previous: Exchange[], start: Summary) {
    const turns = new Map(previous.map((p) => [p.id, p]));
    const rows: Row[] = previous
      .filter((p) => p.seq > start.through && p.seq < x.seq)
      .map((p) => {
        const { id, seq, text, answer, status, kind, subject, run, sources } =
          p;
        const question = p.respondingTo ? turns.get(p.respondingTo) : undefined;
        // Keep local workspace selections out of concurrent inference and
        // later compaction, including before the selection has settled.
        const local =
          p.respondingTo &&
          (!question ||
            question.clarify === "project" ||
            question.clarify === "subject");
        return {
          seq,
          event: false,
          done: status === "done",
          line: JSON.stringify({
            seq,
            text: local ? undefined : text,
            answer: kind === "direct" ? answer : undefined,
            status,
            kind,
            subject,
            run,
            // Link to the original request without repeating its contents.
            requestTurn:
              kind === "dispatch" && sources?.length && sources[0] !== id
                ? turns.get(sources[0])?.seq
                : undefined,
          }),
        };
      });
    // Events have an independent high-water mark: a late result can belong to
    // a run whose dispatch was already included in an older summary.
    // SQLite length() stops at an embedded NUL, so exclude such text explicitly.
    for (const r of this.db.db
      .prepare(
        `SELECT e.rowid seq,r.id run,json_extract(r.body,'$.subject') subject,
      json_extract(e.body,'$.routing.status') status,
      CASE WHEN length(json_extract(e.body,'$.routing.summary')) BETWEEN 1 AND ?
                AND instr(json_extract(e.body,'$.routing.summary'),char(0))=0
           THEN json_extract(e.body,'$.routing.summary')
           WHEN length(json_extract(e.body,'$.text')) <= ?
                AND instr(json_extract(e.body,'$.text'),char(0))=0
           THEN json_extract(e.body,'$.text')
           ELSE NULL END result
      FROM entries e JOIN runs r ON r.id=json_extract(e.body,'$.run')
      LEFT JOIN subjects s ON s.id=json_extract(r.body,'$.subject')
      WHERE e.rowid>? AND json_extract(e.body,'$.subject')='main'
        AND json_extract(s.body,'$.detached') IS NOT 1
        AND json_type(s.body,'$.removing') IS NULL
        AND json_type(e.body,'$.routing') IS NOT 'null' ORDER BY e.rowid`,
      )
      .all(summaryLimit, summaryLimit, start.eventThrough)) {
      rows.push({
        seq: Number(r.seq),
        event: true,
        done: true,
        line: JSON.stringify(r),
      });
    }
    return rows;
  }
  async prepare(
    model: ModelSettings,
    x: Exchange,
    previous: Exchange[],
    hints: string | ((room: number) => Promise<string>),
    adoption = false,
    profile?: ConsoleProfile,
  ) {
    // Snapshot events before a cold local lookup yields to another exchange.
    const since = deletions(this.db);
    let state = this.current();
    const snapshot = this.snapshot(x, previous, state);
    const frame = overhead(model, adoption, profile) + estimate(x.text);
    const budget = model.contextWindow - model.maxTokens;
    if (typeof hints === "function") {
      const pending = snapshot.findIndex((row) => !row.done);
      const tail =
        pending === -1
          ? 0
          : snapshot
              .slice(pending)
              .reduce((n, r) => n + estimate(r.line) + 1, 0);
      const summary = state.summary
        ? estimate(JSON.stringify({ summary: state.summary })) + 1
        : 0;
      hints = await hints(budget - frame - summary - tail);
    }
    const fixed = frame + estimate(hints);
    if (fixed > budget)
      throw Error("Input exceeds the fast model context. Split the message.");
    for (;;) {
      // A lookup or another compaction can yield to a deletion. The rows
      // read before it must neither be compacted nor sent.
      checkDeletions(this.db, since);
      const rows = snapshot.filter(
        (r) => r.seq > (r.event ? state.eventThrough : state.through),
      );
      const summary = state.summary
        ? JSON.stringify({ summary: state.summary })
        : "";
      const history = [summary, ...rows.map((r) => r.line), hints]
        .filter(Boolean)
        .join("\n");
      const used = frame + estimate(history);
      if (used < model.threshold || !rows.length) {
        if (used > budget)
          throw Error("Insufficient context. Split the message.");
        return history;
      }
      // Keep recent complete turns. An in-flight predecessor is a hard
      // barrier even when later branches have already merged.
      let cut = rows.findIndex((r) => !r.done);
      if (cut === -1) cut = rows.length;
      let keep = 0;
      while (
        cut > 0 &&
        used <= budget &&
        (keep += estimate(rows[cut - 1].line)) <= model.retain
      )
        cut--;
      if (!cut) {
        if (used > budget)
          throw Error(
            "In-flight history exceeds the context limit. Try again later.",
          );
        return history;
      }
      if (!this.compacting) {
        this.compacting = this.compress(
          model,
          state,
          rows.slice(0, cut),
          budget,
        ).finally(() => {
          this.compacting = undefined;
        });
      }
      await this.compacting;
      state = this.current();
    }
  }
  async compress(
    model: ModelSettings,
    state: Summary,
    rows: Row[],
    budget: number,
  ) {
    let { through, eventThrough } = state;
    const source = [JSON.stringify({ summary: state.summary })];
    const frame = 160 + nativeFraming(model);
    let remaining = budget - estimate(source[0]) - frame;
    for (const r of rows) {
      const cost = estimate(r.line) + 1;
      if (cost > remaining && source.length > 1) break;
      // Very large rejected messages mustn't poison subsequent exchanges.
      source.push(
        cost > remaining
          ? JSON.stringify({
              seq: r.seq,
              omitted: "oversized record, see ledger",
            })
          : r.line,
      );
      remaining -= cost;
      if (r.event) eventThrough = r.seq;
      else through = r.seq;
    }
    if (estimate(source.join("\n")) + frame > budget)
      throw Error("Summary exceeds the fast model window");
    const result = await infer(this.models, model, source.join("\n"));
    // A provider can ignore the output cap. Never advance the cursor if the
    // next compression would not even fit this summary and its framing.
    if (
      result.name !== "direct" ||
      estimate(JSON.stringify({ summary: result.text })) + frame >= budget
    )
      throw Error("Invalid summary");
    this.db.tx(() => {
      const update = this.db.db
        .prepare(
          `UPDATE main_summary SET version=version+1, through=?,eventThrough=?,summary=?
        WHERE id=1 AND version=? AND through=? AND eventThrough=?`,
        )
        .run(
          through,
          eventThrough,
          result.text,
          state.version,
          state.through,
          state.eventThrough,
        );
      // Deletion can invalidate the snapshot while inference is in flight.
      // Never retry that snapshot against a newer generation.
      if (!update.changes)
        throw Error("Console history changed during compaction. Try again.");
      this.db.event("mainstage.compacted", String(through));
    });
  }
}
