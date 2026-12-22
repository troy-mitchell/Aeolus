import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import type { DelegationTool } from "../../contracts/architect.ts";
import type { Work } from "../../contracts/work.ts";
import { activeWorkspaces, otherSessions } from "../../core/workspace.ts";

// No model-selected path or subject. The same transaction verifies that
// this architect still owns the attempt and counts only active peers.
export function workspaceSessions(tool: DelegationTool) {
  const subject = tool.workspace?.subject,
    attempt = tool.waitAttempt;
  if (!subject || !attempt) throw Error("Workspace unavailable");
  return scoped({ ...tool, evidence: { subject, attempt } }, (db) => {
    const active = activeWorkspaces(db);
    const owner = active.find((s) => s.id === subject);
    if (!owner) throw Error("Workspace unavailable");
    return { otherActiveSessions: otherSessions(owner, active) };
  });
}

// Workspace discovery has its own capability even on a direct turn with
// no history tools. Recover paths from the live subject, never from argv.
export function planningTarget(tool: DelegationTool) {
  const subject = tool.planning?.subject,
    attempt = tool.waitAttempt;
  if (!subject || !attempt) throw Error("Workspace unavailable");
  return scoped({ ...tool, evidence: { subject, attempt } }, (db) => {
    const row = db
      .prepare(
        "SELECT json_extract(body,'$.cwd') AS cwd, json_extract(body,'$.key') AS key FROM subjects WHERE id=?",
      )
      .get(subject);
    if (typeof row?.cwd !== "string" || typeof row.key !== "string")
      throw Error("Workspace unavailable");
    return { cwd: row.cwd, key: row.key };
  });
}

// Keep authorization and the data query in the same read-only snapshot.
function scoped<T>(
  tool: DelegationTool,
  read: (db: DatabaseSync, subject: string, through: number) => T,
) {
  const { subject, attempt } = tool.evidence!;
  const db = new DatabaseSync(join(dirname(tool.file), "..", "state.sqlite"), {
    readOnly: true,
  });
  try {
    db.exec("BEGIN");
    const row = db
      .prepare(
        `SELECT json_extract(a.body,'$.packet.through') AS ceiling FROM attempts a
      JOIN runs r ON r.id=json_extract(a.body,'$.run')
      JOIN subjects s ON s.id=json_extract(r.body,'$.subject')
      WHERE s.id=? AND a.id=?
      AND json_extract(a.body,'$.packet.generation')=json_extract(s.body,'$.generation')
      AND json_extract(r.body,'$.status')='running' AND json_extract(r.body,'$.attempt')=a.id
      AND json_extract(r.body,'$.cancel') IS NOT 1 AND json_extract(a.body,'$.finished') IS NULL`,
      )
      .get(subject, attempt);
    if (typeof row?.ceiling !== "number" || !Number.isSafeInteger(row.ceiling))
      throw Error("Evidence unavailable");
    return read(db, subject, row.ceiling);
  } finally {
    db.close();
  }
}

export function evidence(
  tool: DelegationTool,
  position: number,
  offset: number,
  limit = 2048,
) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2048)
    throw Error("Invalid excerpt length");
  return scoped(tool, (db, subject, through) => {
    const row = db
      .prepare(
        "SELECT body FROM work WHERE subject=? AND position=? AND position<=?",
      )
      .get(subject, position, through);
    if (!row) throw Error("Evidence unavailable");
    const entry: Work = JSON.parse(String(row.body));
    const { origin, kind, outcome, operation, text } = entry;
    const page = text.slice(offset, offset + limit);
    return {
      position,
      origin,
      kind,
      outcome,
      operation,
      offset,
      text: page,
      next:
        offset + page.length < text.length ? offset + page.length : undefined,
    };
  });
}

const views = {
  decisions: "kind IN ('request','answer','correction','question','plan')",
  pending:
    "kind IN ('question','interruption','gap','plan') OR (kind <> 'tool' AND outcome='started') OR outcome IN ('pending','failed','unknown','unverified','uncertain')",
  verification: "kind IN ('job','report','workspace','review','finding')",
  progress: "kind <> 'tool'",
  all: "1",
};
export const workViews = [
  "progress",
  "decisions",
  "pending",
  "verification",
  "all",
] as const;

type Query = {
  view?: (typeof workViews)[number];
  kind?: string;
  keyword?: string;
  job?: string;
  before?: number;
  limit?: number;
};
export function searchWork(tool: DelegationTool, query: Query) {
  return scoped(tool, (db, subject, through) => {
    const limit = query.limit ?? 8;
    const view = query.view ?? (query.kind ? "all" : "progress");
    // Literal matches only. Return short previews and stable positions, never
    // an entire tool transcript. Pending and verification are leads, not proofs.
    const rows = db
      .prepare(
        `WITH items AS (
 SELECT position,json_extract(body,'$.kind') AS kind,json_extract(body,'$.outcome') AS outcome,
 json_extract(body,'$.origin') AS origin,json_extract(body,'$.text') AS detail,
 json_extract(body,'$.operation') AS operation
 FROM work WHERE subject=? AND position<=? AND position<?),
 matches AS (
 SELECT *,instr(lower(detail),lower(?)) AS hit
 FROM items WHERE (${views[view]}) AND (outcome IS NULL OR outcome <> 'rejected')
 AND (? IS NULL OR kind=?) AND (? IS NULL OR (kind IN ('job','review') AND operation=?))),
 windows AS (
 SELECT *,max(0,min(length(detail)-200,hit-37)) AS skip FROM matches WHERE hit>0
 ORDER BY position DESC LIMIT ?)
 SELECT position,kind,outcome,origin,CASE WHEN kind IN ('job','review') THEN operation END AS job,
 substr(detail,skip+1,200) AS text,length(detail)>200 AS truncated,
 substr(detail,1,skip) AS prefix FROM windows ORDER BY position DESC`,
      )
      .all(
        subject,
        through,
        query.before ?? Number.MAX_SAFE_INTEGER,
        query.keyword ?? "",
        query.kind ?? null,
        query.kind ?? null,
        query.job ?? null,
        query.job ?? null,
        limit + 1,
      );
    // SQLite offsets count code points. Convert to read_work's UTF-16
    // units without returning the text preceding a matched window.
    const records = rows.slice(0, limit).map((row) => ({
      position: Number(row.position),
      kind: row.kind,
      origin: row.origin,
      outcome: row.outcome,
      text: row.text,
      truncated: row.truncated,
      job: row.job ?? undefined,
      offset: String(row.prefix).length,
    }));
    return {
      records,
      nextBefore: rows.length > limit ? records.at(-1)?.position : undefined,
    };
  });
}
