import {
  earlierRoles,
  type Entry,
  type Store,
  type Subject,
} from "../../core/db.ts";
import { append, describe, type Memory, type Message } from "./memory.ts";

type Snapshot = {
  cursor: number;
  title: string;
  cwd: string;
  memory: Memory;
};

// Read through the same ledger used by the terminal. Only the lookup index
// lives on disk. A new process can reconstruct every passage without opening
// a native client or reading the global console.
export class TopicLedger {
  private readonly db: Store;
  private readonly cache = new Map<string, Snapshot>();
  private readonly named = new Map<string, Memory>();
  private readonly entries;

  constructor(db: Store) {
    this.db = db;
    this.entries = db.db.prepare(`SELECT e.rowid AS position, e.body,
      json_extract(r.body,'$.parent') AS parent
      FROM entries e LEFT JOIN runs r ON r.id=json_extract(e.body,'$.run')
      WHERE json_extract(e.body,'$.subject')=? AND e.rowid>?
      ORDER BY e.rowid`);
  }

  forget(id: string) {
    this.cache.delete(id);
  }

  snapshot(subjects: readonly Subject[]) {
    if (this.db.db.isTransaction)
      throw Error("Cannot index uncommitted conversation history");
    const visible = subjects.filter((s) => !s.detached && !s.removing);
    const ids = new Set(visible.map((s) => s.id));
    for (const id of this.cache.keys()) if (!ids.has(id)) this.forget(id);
    return visible.map((s) => this.read(s));
  }

  // The title and the directory name only, for conversations whose text must
  // stay out of the index.
  labels(subjects: readonly Subject[]) {
    const kept = new Map(this.named);
    this.named.clear();
    return subjects.map(({ id, title, cwd }) => {
      const key = JSON.stringify([id, title, cwd]);
      const memory = kept.get(key) ?? describe(id, title, cwd);
      this.named.set(key, memory);
      return memory;
    });
  }

  private read({ id, title, cwd }: Subject): Memory {
    const prior = this.cache.get(id);
    let memory = prior?.memory ?? describe(id, title, cwd);
    if (prior && (title !== prior.title || cwd !== prior.cwd)) {
      const labels = describe(id, title, cwd);
      memory = { ...memory, title: labels.title, project: labels.project };
    }
    let cursor = prior?.cursor ?? 0;
    const added: Message[] = [];
    for (const row of this.entries.iterate(id, cursor)) {
      cursor = Number(row.position);
      if (row.parent) continue;
      const entry: Entry = JSON.parse(String(row.body));
      const role = earlierRoles.get(entry.role) ?? entry.role;
      if (role === "You" || role === "Architect")
        added.push({
          role: role === "You" ? "request" : "reply",
          text: entry.text,
        });
    }
    memory = append(memory, added);
    this.cache.set(id, { title, cwd, cursor, memory });
    return memory;
  }
}
