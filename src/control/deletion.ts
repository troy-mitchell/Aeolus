// Delete one conversation for a client and finish what the transaction left
// in the journal. The console module is optional, so the dispatcher owns this.
import { createHash } from "node:crypto";
import type { Blocked, DeletionPreview } from "../contracts/deletion.ts";
import {
  artifacts,
  checkouts,
  cleanFiles,
  forget,
  journaled,
  operating,
  writers,
} from "../core/cleanup.ts";
import type { Config } from "../core/config.ts";
import type { NativeInput, Run, Store, Subject } from "../core/db.ts";
import { isDeleted } from "../core/deleted.ts";
import type { Architects } from "../modules/architects/index.ts";
import {
  count,
  recorded,
  SessionRemovals,
} from "../modules/sessions/removal.ts";
import type { Scratch } from "./scratch.ts";
import type { Worktrees } from "./worktrees.ts";

const refusals: Record<Blocked, string> = {
  active: "Work is in progress. Stop it before you delete this conversation.",
  uncertain:
    "The outcome of the last work is unknown. Resolve it before you delete this conversation.",
  rotating: "A session rotation is pending. Try again when it has finished.",
  busy: "A worktree operation or another deletion is in progress. Try again.",
};

type Owner = {
  cfg: Config;
  catalog: Architects;
  worktrees: Worktrees;
  scratch: Scratch;
  // Drop what the dispatcher holds in memory for a run that never starts.
  release(run: Run): void;
};
export class Deletions {
  private readonly db: Store;
  private readonly owner: Owner;
  private readonly native: SessionRemovals;
  private next = 0;
  constructor(db: Store, owner: Owner) {
    this.db = db;
    this.owner = owner;
    this.native = new SessionRemovals(db, owner.cfg, owner.catalog);
    cleanFiles(db);
  }

  // Starts no client. Only the kept worktrees need a process, for Git.
  preview(id: string) {
    if (isDeleted(this.db, id))
      throw Error("This conversation is already deleted.");
    const s = this.target(id);
    return this.describe(s, this.owner.worktrees.leftovers(s.id)).preview;
  }

  // Inspect the checkouts before the write transaction. No event can come
  // between this call and the returned step, which runs inside it.
  prepare(id: string, body: Record<string, unknown>) {
    const { requestId: _, stamp, adopted, ...rest } = body;
    if (Object.keys(rest).length)
      throw Error("Unexpected field in deletion command");
    if (typeof stamp !== "string" || !/^[a-f0-9]{64}$/.test(stamp))
      throw Error("Review the deletion first.");
    if (adopted !== undefined && typeof adopted !== "boolean")
      throw Error("Choose whether to delete adopted sessions.");
    // Another client or a retry was faster. The result is the same.
    const done = () => ({ subjectId: id, throughSeq: this.db.seq() });
    if (isDeleted(this.db, id)) return done;
    const worktrees = this.owner.worktrees.leftovers(this.target(id).id);
    return () => {
      const s = this.target(id);
      const { preview, runs, sessions } = this.describe(s, worktrees);
      if (preview.blocked) throw Error(refusals[preview.blocked]);
      if (preview.stamp !== stamp)
        throw Error(
          "The conversation changed. Nothing was deleted. Review it again.",
        );
      forget(this.db, s.id, artifacts(this.db, s.id));
      this.native.plan(
        s,
        sessions.filter(
          ({ kind }) => kind === "created" || (kind === "adopted" && adopted),
        ),
      );
      for (const r of runs) this.owner.release(r);
      this.next = 0;
      return done();
    };
  }

  private target(id: string) {
    if (id === "main") throw Error("The console cannot be deleted.");
    if (!this.db.db.prepare("SELECT 1 FROM subjects WHERE id=?").get(id))
      throw Error("Unknown conversation.");
    const s = this.db.subject(id);
    if (s.detached) throw Error("Conversation detached. Restore it first.");
    return s;
  }

  private describe(s: Subject, worktrees: DeletionPreview["worktrees"]) {
    const rows = <T>(table: "runs" | "inputs") =>
      this.db.db
        .prepare(
          `SELECT body FROM ${table} WHERE json_extract(body,'$.subject')=?
          ORDER BY rowid`,
        )
        .all(s.id)
        .map((row) => JSON.parse(String(row.body)) as T);
    const runs = rows<Run>("runs");
    const held = rows<NativeInput>("inputs").filter((i) => i.status === "held");
    const some = (...states: Run["status"][]) =>
      runs.filter((r) => states.includes(r.status));
    const waiting = some("queued", "waiting", "waiting_quota").length;
    const blocked: Blocked | undefined = some("uncertain").length
      ? "uncertain"
      : some("running", "delegated").length
        ? "active"
        : s.rotatePending
          ? "rotating"
          : s.removing || checkouts(this.db, s.id).some(operating)
            ? "busy"
            : undefined;
    const last = this.db.db
      .prepare(
        "SELECT max(rowid) AS n FROM entries WHERE json_extract(body,'$.subject')=?",
      )
      .get(s.id)!.n;
    const sessions = recorded(this.db, this.owner.catalog, s);
    const stamp = createHash("sha256")
      .update(
        JSON.stringify([
          [s.id, s.title, s.titleRevision, s.cwd],
          [s.adapter, s.profile, s.generation, s.session],
          runs.map((r) => [r.id, r.status, r.attempt]),
          held.map((i) => i.id),
          last,
          worktrees,
          sessions,
        ]),
      )
      .digest("hex");
    const preview: DeletionPreview = {
      subjectId: s.id,
      title: s.title,
      cwd: s.cwd,
      blocked,
      waiting: waiting + held.length,
      sessions: count(sessions, s.adapter),
      worktrees,
      stamp,
    };
    return { preview, runs, sessions };
  }

  tick(now = Date.now()) {
    if (now < this.next) return;
    this.next = now + 500;
    this.sweep();
    // A client that still exits can use its session, so that comes last.
    const { subjects: busy } = writers(this.db);
    for (const { subject } of [
      ...this.unswept(),
      ...journaled(this.db, "worktree"),
    ])
      busy.add(subject);
    this.native.tick((subject) => !busy.has(subject));
  }
  shutdown() {
    return this.native.shutdown();
  }

  private unswept() {
    return journaled<{ failed?: true }>(this.db, "files").filter(
      ({ body }) => !body.failed,
    );
  }
  // A worker can write again until it exits. A failure waits for a restart.
  private sweep() {
    const rows = this.unswept();
    for (const { id } of rows) cleanFiles(this.db, id);
    if (rows.length && !this.unswept().length) this.owner.scratch.settled();
  }
}
