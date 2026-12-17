import { id, type Config } from "../../core/config.ts";
import type { Store, Subject, Binding } from "../../core/db.ts";

// Null pins the native default. Only legacy bindings inherit a configured
// model, and only for the configured adapter.
export function boundModel(subject: Binding, cfg: Config) {
  return subject.model === undefined &&
    subject.adapter === cfg.architect.adapter
    ? cfg.architect.model
    : (subject.model ?? undefined);
}

// Keep the selected binding on the subject for compatibility with existing
// clients and databases. Park only native state when switching architects.
function binding(s: Subject): Binding {
  const {
    adapter,
    profile,
    firstResume,
    model,
    generation,
    through,
    session,
    resume,
    turns,
    context,
    nativeUsage,
    sessionKey,
    workRevision,
    seed,
  } = s;
  return {
    adapter,
    profile,
    firstResume,
    model,
    generation,
    through,
    session,
    resume,
    turns,
    context,
    nativeUsage,
    sessionKey,
    workRevision,
    seed,
  };
}
function key(subject: string, adapter: string) {
  return "binding:" + subject + ":" + adapter;
}
// Use the same binding select() would restore, without moving it.
export function targetModel(
  db: Store,
  cfg: Config,
  s: Subject,
  adapter: string,
) {
  if (adapter === s.adapter) return boundModel(s, cfg);
  const row = db.db
    .prepare("SELECT body FROM sessions WHERE id=?")
    .get(key(s.id, adapter));
  if (row) return boundModel(JSON.parse(String(row.body)), cfg);
  return adapter === cfg.architect.adapter ? cfg.architect.model : undefined;
}

function fresh(adapter: string, model?: string | null): Binding {
  return {
    adapter,
    model,
    generation: id(),
    through: 0,
    session: id(),
    resume: false,
    turns: 0,
  };
}
function assign(s: Subject, b: Binding) {
  Object.assign(
    s,
    {
      profile: undefined,
      firstResume: undefined,
      generation: undefined,
      through: undefined,
      context: undefined,
      nativeUsage: undefined,
      sessionKey: undefined,
      workRevision: undefined,
      seed: undefined,
      model: undefined,
    },
    b,
  );
}
export function select(
  db: Store,
  s: Subject,
  adapter: string,
  model: string | null,
) {
  const from = key(s.id, s.adapter);
  const to = key(s.id, adapter);
  db.put("sessions", { ...binding(s), id: from, subject: s.id });
  const row = db.db
    .prepare("DELETE FROM sessions WHERE id=? RETURNING body")
    .get(to);
  if (row) {
    const { id: _, subject: __, ...next } = JSON.parse(String(row.body));
    assign(s, next);
  } else assign(s, fresh(adapter, model));
  db.put("subjects", s);
}

export function replace(db: Store, s: Subject, reason: string) {
  db.put("sessions", { ...binding(s), id: s.session, subject: s.id, reason });
  assign(s, fresh(s.adapter, s.model));
  db.put("subjects", s);
  db.event("session.rotated", s.id);
}

export function advance(db: Store, s: Subject, confirmed = s.through ?? 0) {
  if (!s.generation) return;
  let through = Math.max(s.through ?? 0, confirmed);
  const owned = db.db.prepare(
    "SELECT position,json_extract(body,'$.owner') AS owner FROM work WHERE subject=? AND position>? ORDER BY position",
  );
  for (const entry of owned.iterate(s.id, through)) {
    if (entry.owner !== s.generation) break;
    through = Number(entry.position);
  }
  if (s.through !== through) {
    s.through = through;
    db.put("subjects", s);
  }
}
