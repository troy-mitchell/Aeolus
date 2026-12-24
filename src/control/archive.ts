// Archive a conversation for a client, and those without activity on a timer.
// The mark is local. No client starts, and nothing is removed. The console
// module is optional, so the dispatcher owns this.
import {
  archive,
  clearStaleMarks,
  lastActivity,
  quietSince,
  restore,
  type Archived,
} from "../core/archive.ts";
import { checkouts, operating } from "../core/cleanup.ts";
import type { Config } from "../core/config.ts";
import type { NativeInput, Store, Subject } from "../core/db.ts";
import { isDeleted } from "../core/deleted.ts";
import { decisions } from "../core/inbox.ts";
import { refusals, type Deletions } from "./deletion.ts";
import type { Worktrees } from "./worktrees.ts";

const hour = 60 * 60 * 1000;
const day = 24 * hour;
const week = 7 * day;

type Owner = {
  cfg: Config;
  worktrees: Worktrees;
  deletions: Deletions;
  // The console works on a request and may choose any conversation for it.
  routing(): boolean;
};
type Check = { at: number; hold: number; count: number };

export class Archive {
  private readonly db: Store;
  private readonly owner: Owner;
  private readonly days: number;
  private next = 0;
  // What the current check found. It is only a hint. Each conversation is
  // read again before it is archived.
  private quiet: string[] = [];
  constructor(db: Store, owner: Owner) {
    this.db = db;
    this.owner = owner;
    this.days = owner.cfg.archive?.afterDays ?? 30;
    db.tx(() => {
      clearStaleMarks(db);
      // Switching it on again counts as a first start.
      if (!this.days) db.db.exec("DELETE FROM archive_check");
    });
  }

  // Git runs before the write transaction. No event can come between this
  // call and the returned step, which runs inside it.
  prepare(
    operation: "archive" | "restore",
    id: string,
    body: Record<string, unknown>,
  ) {
    const { requestId: _, stamp, ...rest } = body;
    if (Object.keys(rest).length)
      throw Error("Unexpected field in " + operation + " command");
    if (
      stamp !== undefined &&
      (typeof stamp !== "string" || !/^[a-f0-9]{64}$/.test(stamp))
    )
      throw Error("Invalid conversation stamp");
    const done = () => ({ subjectId: id, throughSeq: this.db.seq() });
    const hide = operation === "archive";
    // Another client or a retry was faster. The result is the same.
    if (!!this.target(id).detached === hide) return done;
    if (hide) this.inspect(id);
    return () => {
      if (stamp && stamp !== this.owner.deletions.preview(id).stamp)
        throw Error("The conversation changed. Review it again.");
      if (hide) this.archive(id);
      else this.restore(id);
      return done();
    };
  }

  // The console calls these inside the transaction of the user's answer.
  check(id: string) {
    const obstacle = this.obstacle(this.target(id));
    if (obstacle) throw Error(obstacle);
    this.inspect(id);
  }
  archive(id: string, reason: Archived["reason"] = "user") {
    const s = this.target(id);
    const obstacle = this.obstacle(s);
    if (obstacle) throw Error(obstacle);
    if (!s.detached) archive(this.db, s, reason);
  }
  restore(id: string) {
    const s = this.target(id);
    if (s.removing) throw Error("Conversation deletion is in progress.");
    if (s.detached) restore(this.db, s);
  }
  // The console asks before it replaces an archived conversation. Sessions
  // that were opened elsewhere stay.
  preview(id: string) {
    const preview = this.owner.deletions.preview(id);
    if (preview.blocked) throw Error(refusals[preview.blocked]);
    return preview;
  }
  remove(id: string, stamp: string) {
    this.owner.deletions.prepare(id, { stamp })();
  }
  private inspect(id: string) {
    if (this.owner.worktrees.leftovers(id).length)
      throw Error(
        "A worktree of this conversation has unmerged commits or local files. Review it before you archive this conversation.",
      );
  }

  private target(id: string) {
    if (id === "main") throw Error("The console cannot be archived.");
    if (isDeleted(this.db, id)) throw Error("This conversation is deleted.");
    if (!this.db.db.prepare("SELECT 1 FROM subjects WHERE id=?").get(id))
      throw Error("Unknown conversation.");
    return this.db.subject(id);
  }

  private obstacle(s: Subject) {
    if (s.removing) return "Conversation deletion is in progress.";
    const runs = this.db.active().filter((r) => r.subject === s.id);
    if (runs.some((r) => r.status === "uncertain"))
      return "The outcome of the last work is unknown. Resolve it before you archive this conversation.";
    const notices = this.db
      .pendingNotices(true)
      .filter((n) => n.subject === s.id);
    if (
      runs.some((r) => r.status === "waiting") ||
      notices.some((n) => n.kind === "question" || n.kind === "confirmation")
    )
      return "This conversation has an open question. Answer it before you archive it.";
    if (notices.some((n) => n.requiresResolution))
      return "This conversation needs your decision. Open its reminder before you archive it.";
    const held = this.db
      .all<NativeInput>("inputs")
      .some((i) => i.subject === s.id && i.status === "held");
    if (runs.length || held)
      return "Work is in progress or queued. Wait for it or cancel it before you archive this conversation.";
    if (s.rotatePending)
      return "A session rotation is pending. Try again when it has finished.";
    if (checkouts(this.db, s.id).some(operating))
      return "A worktree operation is in progress. Try again.";
  }

  // One check per hour finds the candidates. After that, one conversation per
  // tick bounds the time that Git and the database block the daemon.
  tick(now = Date.now()) {
    // A clock that was set back must not stop the checks.
    const waiting = now < this.next && this.next - now <= hour;
    if (!this.days || (waiting && !this.quiet.length)) return;
    if (this.owner.routing()) return;
    if (this.quiet.length) return this.age(this.quiet.shift()!, now);
    this.next = now + hour;
    const last = this.db.db
      .prepare("SELECT at,hold,count FROM archive_check")
      .get() as Check | undefined;
    // Without a recent check nobody could see this coming: the first start
    // after an update, a long sleep, or a clock that jumped. Wait a week.
    const hold =
      last && last.at <= now && now - last.at <= week ? last.hold : now + week;
    this.db.db
      .prepare(
        `INSERT INTO archive_check(id,at,hold) VALUES(1,?,?)
        ON CONFLICT(id) DO UPDATE SET at=excluded.at,hold=excluded.hold`,
      )
      .run(now, hold);
    if (now >= hold) this.quiet = quietSince(this.db, now - this.days * day);
    if (!this.quiet.length) this.announce();
  }
  private age(id: string, now: number) {
    const { db } = this;
    try {
      if (isDeleted(db, id) || this.owner.worktrees.leftovers(id).length)
        return;
      db.tx(() => {
        const s = this.target(id);
        const last = lastActivity(db, id);
        if (
          s.detached ||
          !last ||
          last > now - this.days * day ||
          this.obstacle(s) ||
          // The user is about to choose this conversation.
          decisions(db, id).length
        )
          return;
        this.archive(id, "age");
        db.db.exec("UPDATE archive_check SET count=count+1");
      });
    } catch {
      // One damaged record must not stop the others. The next check retries.
    } finally {
      if (!this.quiet.length) this.announce();
    }
  }
  // The count is stored with each step, so a restart cannot lose the line.
  private announce() {
    const { db } = this;
    db.tx(() => {
      const row = db.db.prepare("SELECT count FROM archive_check").get();
      const count = Number(row?.count ?? 0);
      if (!count) return;
      const some = (n: number, what: string) =>
        n + " " + what + (n === 1 ? "" : "s");
      db.entry(
        "main",
        "Console",
        `${some(count, "conversation")} archived after ${some(this.days, "day")} without activity`,
      );
      db.db.exec("UPDATE archive_check SET count=0");
    });
  }
}
