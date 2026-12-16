import type { Store } from "../../core/db.ts";
import { createHash } from "node:crypto";

export function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function readState<T>(db: Store, id: string): T | undefined {
  const row = db.db
    .prepare("SELECT body FROM executor_state WHERE id=?")
    .get(id);
  return row && JSON.parse(String(row.body));
}
export function saveState(db: Store, id: string, value: unknown) {
  db.db
    .prepare(
      "INSERT INTO executor_state VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
    )
    .run(id, JSON.stringify(value));
}
