// Finish what the transaction of a deletion left in the journal. The console
// module is optional, so the dispatcher owns this work.
import { cleanFiles, journaled } from "../core/cleanup.ts";
import type { Store } from "../core/db.ts";
import type { Scratch } from "./scratch.ts";

export class Deletions {
  private readonly db: Store;
  private readonly scratch: Scratch;
  private next = 0;
  constructor(db: Store, scratch: Scratch) {
    this.db = db;
    this.scratch = scratch;
    cleanFiles(db);
  }

  tick(now = Date.now()) {
    if (now < this.next) return;
    this.next = now + 500;
    this.sweep();
  }

  // A worker can write again until it exits. A failure waits for a restart.
  private sweep() {
    const open = () =>
      journaled<{ failed?: true }>(this.db, "files").filter(
        ({ body }) => !body.failed,
      );
    const rows = open();
    for (const { id } of rows) cleanFiles(this.db, id);
    if (rows.length && !open().length) this.scratch.settled();
  }
}
