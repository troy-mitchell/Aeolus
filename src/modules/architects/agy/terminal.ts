import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { identity, nativeId } from "../history.ts";
import { nativeRoot } from "./profile.ts";

// CORTEX_STEP_TYPE_* and CORTEX_STEP_STATUS_DONE from the native trajectory
// protocol. A successful ACP transport can end in an ERROR_MESSAGE step.
const userInput = 14,
  plannerResponse = 15,
  errorMessage = 17,
  systemMessage = 101;
const done = 3;
type Step = { idx: number; step_type: number; status: number };
type Tail = { file?: string; rows: Step[] };

// Look only at bounded metadata in this client's conversation. No prompts,
// payloads, tool arguments, diagnostics or reasoning leave the native store.
function tail(session: string): Tail | undefined {
  if (!nativeId.test(session)) return;
  const root = nativeRoot();
  const path = join(root, "conversations", session + ".db");
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return { rows: [] };
    const before = identity(root, path);
    if (
      !before ||
      ["-wal", "-shm", "-journal"].some((suffix) =>
        lstatSync(path + suffix, { throwIfNoEntry: false }),
      )
    )
      return;
    const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    try {
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN");
      if (
        db
          .prepare(
            "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('trajectory_meta','steps')",
          )
          .get()?.n !== 2
      )
        return;
      const meta = db
        .prepare("SELECT cascade_id FROM trajectory_meta LIMIT 2")
        .all();
      if (meta.length !== 1 || meta[0].cascade_id !== session) return;
      const rows = db
        .prepare(
          "SELECT idx, step_type, status FROM steps ORDER BY rowid DESC LIMIT 4",
        )
        .all() as Step[];
      if (
        rows.some((row) => !Number.isSafeInteger(row.idx) || row.idx < 0) ||
        identity(root, path)?.revision !== before.revision
      )
        return;
      return { file: before.backing.id, rows };
    } finally {
      db.close();
    }
  } catch {
    // A busy, unsupported or changing native store is not evidence.
    return;
  }
}

export function observeTurn(session: string, resume: boolean) {
  const before = tail(session);
  return () => {
    if (!before || (resume && !before.file)) return;
    const after = tail(session);
    if (!after?.file || (before.file && before.file !== after.file)) return;
    const previous = before.rows[0]?.idx ?? -1;
    const current = after.rows.filter((row) => row.idx > previous).reverse();
    const last = current.at(-1);
    if (!last || last.status !== done) return;
    if (last.step_type === plannerResponse) return "answer";
    if (last.step_type !== errorMessage) return;
    // Only a complete, contiguous input + optional system setup + terminal
    // error can prove a failure before any model work or tool invocation.
    return current.length >= 2 &&
      current.every(
        (row, i) =>
          row.idx === previous + i + 1 &&
          row.status === done &&
          row.step_type ===
            (i === 0 ? userInput : row === last ? errorMessage : systemMessage),
      )
      ? "before_work"
      : "failed";
  };
}

// Some clients include an entire machine diagnostic as their only visible
// chunk. This fallback may withhold a result but cannot establish a retry,
// invalidate a session or change account state.
export function diagnostic(text: string) {
  const match =
    /^⚠\uFE0F?[ \t]+[A-Z][A-Z0-9_]*[ \t]+\(code ([45]\d{2})\):[^\r\n]+$/u.exec(
      text.trim(),
    );
  return match?.[1];
}
