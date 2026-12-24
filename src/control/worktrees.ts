import { rmdirSync } from "node:fs";
import type { Run, Store, Subject } from "../core/db.ts";
import { identity, overlaps } from "../core/config.ts";
import { alive } from "../modules/recovery/index.ts";
import { settled } from "../modules/recovery/group.ts";
import {
  checked,
  discard,
  integrated,
  pathOf,
  remains,
  reserve,
  vacated,
} from "../modules/worktrees/index.ts";
import { change, clean, current, git } from "../modules/worktrees/git.ts";
import {
  checkouts,
  journal,
  journaled,
  report,
  settle,
  writers,
  type Abandoned,
} from "../core/cleanup.ts";
import { mounted } from "./scratch.ts";
import { references } from "./references.ts";

// Intent is durable before Git runs. One management operation at a time
// bounds checkout pressure without serializing the workers themselves.
export class Worktrees {
  private db: Store;
  private tracked = new Map<string, number>();
  private working?: string;
  private disposed = false;
  private next = 0;
  // Checkouts of deleted conversations that a local process still uses.
  private occupied = new Map<string, { until: number; next: number }>();
  constructor(db: Store) {
    this.db = db;
    for (const row of db.db
      .prepare(
        "SELECT id FROM runs WHERE json_extract(body,'$.checkout.state') IN ('ready','creating','releasing')",
      )
      .all())
      this.tracked.set(String(row.id), 0);
  }
  dispose() {
    this.disposed = true;
  }
  ensure(r: Run, s: Subject) {
    if (!r.source) return true;
    this.tracked.set(r.id, 0);
    if (r.checkout) {
      if (r.checkout.state === "creating") return false;
      if (r.checkout.state !== "ready")
        throw Error("Worktree unavailable. Inspect the retained checkout.");
      return true;
    }
    if (this.working || this.disposed) return false;
    const c = (r.checkout = reserve(
      r,
      s,
      r.member!.after.map((job) => this.db.run(job)),
    ));
    this.run(r, [
      "worktree",
      "add",
      "--no-track",
      "-b",
      c.branch,
      pathOf(c),
      c.base,
    ]);
    return false;
  }
  private run(r: Run, args: string[]) {
    const c = r.checkout!;
    this.db.put("runs", r);
    this.db.event("delegation.worktree", r.id);
    this.working = r.id;
    const op = change(r.source!.root, args, (success) => {
      this.working = undefined;
      if (this.disposed || !this.db.db.isOpen) return;
      const row = this.db.db
        .prepare("SELECT body FROM runs WHERE id=?")
        .get(r.id);
      if (!row) return;
      const saved = JSON.parse(String(row.body)) as Run;
      if (
        saved.checkout?.directory === c.directory &&
        saved.checkout.state === c.state
      )
        this.finish(saved, success);
    });
    c.pid = op.pid;
    c.birth = (op.pid && identity(op.pid)) || undefined;
    this.db.put("runs", r);
  }
  private finish(r: Run, success: boolean) {
    const c = r.checkout!;
    c.pid = undefined;
    c.birth = undefined;
    try {
      if (!success) throw Error("Operation failed");
      if (c.state === "creating") {
        c.identity = checked(r);
        if (current(pathOf(c)) !== c.base || !clean(pathOf(c)))
          throw Error("Checkout changed");
        c.state = "ready";
      } else if (c.state === "releasing") {
        if (!c.accepted) throw Error("Branch retained");
        const source = vacated(r);
        git(source.root, "merge-base", "--is-ancestor", c.accepted, "HEAD");
        git(
          source.root,
          "update-ref",
          "-d",
          "refs/heads/" + c.branch,
          c.accepted,
        );
        rmdirSync(c.directory);
        c.state = "released";
      }
    } catch {
      c.state = "retained";
    }
    this.db.put("runs", r);
    this.db.event("delegation.worktree", r.id);
  }

  tick(now = Date.now()) {
    if (this.disposed || this.working || now < this.next) return;
    this.next = now + 500;
    for (const [id, after] of this.tracked) {
      if (now < after) continue;
      const row = this.db.db
        .prepare("SELECT body FROM runs WHERE id=?")
        .get(id);
      const r = row && (JSON.parse(String(row.body)) as Run);
      if (!r || !r.checkout) {
        this.tracked.delete(id);
        continue;
      }
      const c = r.checkout;
      if (c.state === "creating" || c.state === "releasing") {
        if (alive(c)) continue;
        // An interrupted checkout may only be adopted from a complete,
        // unchanged registration. Never run add or remove a second time.
        this.finish(r, !!c.pid && !!c.birth);
        continue;
      }
      if (c.state !== "ready") {
        this.tracked.delete(id);
        continue;
      }
      if (!settled(r)) continue;
      if (r.member?.review === "pending" || r.member?.review === "reviewing")
        continue;
      if (c.accepted && r.member?.review === "accepted") {
        this.working = id;
        return this.checkRelease(id, c.directory, now);
      }
      this.tracked.delete(id);
      this.release(r);
    }
    if (!this.working) this.abandoned(now);
  }

  // Another project, a mount or a person can use the directory.
  private judge(item: Abandoned, subject: string) {
    const state = remains(item);
    const { directory } = item.checkout;
    if (
      (state === "clean" || state === "empty") &&
      (mounted(directory) ||
        this.db
          .all<Subject>("subjects")
          .some((s) => s.id !== subject && overlaps(s.key, directory)))
    )
      return "work";
    return state;
  }
  // What a deletion of this conversation would leave behind.
  leftovers(subject: string) {
    return checkouts(this.db, subject)
      .filter((item) => this.judge(item, subject) === "work")
      .map(({ checkout }) => ({
        path: pathOf(checkout),
        branch: checkout.branch,
      }));
  }

  // The journal replaces the run of a deleted conversation. Release what
  // holds no work, keep the rest and tell the user once where it is.
  private abandoned(now: number) {
    const rows = journaled<Abandoned>(this.db, "worktree");
    if (!rows.length) return;
    const { subjects } = writers(this.db);
    const open = new Set<string>();
    for (const { id, subject, body } of rows) {
      if (body.kept) continue;
      const c = body.checkout;
      if (
        subjects.has(subject) ||
        (c.state === "releasing" && alive(c)) ||
        now < (this.occupied.get(id)?.next ?? 0)
      ) {
        open.add(subject);
        continue;
      }
      // One checkout per pass bounds the time that Git blocks the daemon.
      this.next = now;
      const state = this.judge(body, subject);
      if (state === "clean") {
        this.working = id;
        void this.reclaim(id, subject, body, now);
        return;
      }
      try {
        if (state === "work") throw Error("Retained worktree");
        if (state === "empty") discard(body);
        settle(this.db, "worktree", id);
      } catch {
        this.keep(id, subject, body);
      }
      return;
    }
    for (const subject of new Set(rows.map((r) => r.subject)))
      if (!open.has(subject)) this.reportKept(subject);
  }
  private keep(id: string, subject: string, item: Abandoned) {
    journal(this.db, "worktree", id, subject, { ...item, kept: true });
  }
  private reportKept(subject: string) {
    const kept = journaled<Abandoned>(this.db, "worktree", subject);
    if (!kept.length) return;
    this.db.tx(() => {
      report(
        this.db,
        "worktrees:" + subject,
        [
          `Deleted · ${kept[0].body.title}. Worktrees with unmerged commits or local files were kept. Review and remove them yourself.`,
          ...kept.map(
            ({ body: { checkout } }) =>
              pathOf(checkout) + " · " + checkout.branch,
          ),
        ].join("\n"),
      );
      for (const { id } of kept) settle(this.db, "worktree", id);
    });
  }
  // Git refuses to remove a checkout with changes. A checkout that stays in
  // use for a minute is kept like one with work.
  private async reclaim(
    id: string,
    subject: string,
    item: Abandoned,
    now: number,
  ) {
    const c = item.checkout;
    const path = pathOf(c);
    const usable = () => !this.disposed && this.db.db.isOpen;
    try {
      const busy = await references(new Set([c.directory]));
      if (!usable()) return;
      if (busy.has(c.directory)) {
        const until = this.occupied.get(id)?.until ?? now + 60000;
        this.occupied.set(id, { until, next: now + 5000 });
        if (now >= until) this.keep(id, subject, item);
        return;
      }
      // Something could have changed during the check.
      if (this.judge(item, subject) !== "clean") return;
      c.state = "releasing";
      journal(this.db, "worktree", id, subject, item);
      const removed = await new Promise<boolean>((resolve) => {
        const op = change(
          item.source!.root,
          ["worktree", "remove", path],
          resolve,
        );
        c.pid = op.pid;
        c.birth = (op.pid && identity(op.pid)) || undefined;
        journal(this.db, "worktree", id, subject, item);
      });
      if (!usable()) return;
      if (!removed && this.judge(item, subject) !== "empty")
        this.keep(id, subject, item);
      // The next pass deletes the branch and the empty directory.
    } catch {
      if (usable()) this.keep(id, subject, item);
    } finally {
      this.working = undefined;
      this.next = 0;
    }
  }

  private async checkRelease(id: string, directory: string, now: number) {
    try {
      const busy = await references(new Set([directory]));
      this.working = undefined;
      if (this.disposed || !this.db.db.isOpen) return;
      if (busy.has(directory)) {
        this.tracked.set(id, now + 5000);
        return;
      }
      // A review, cancellation or shutdown could have intervened.
      const r = this.db.run(id);
      if (
        !settled(r) ||
        r.checkout?.directory !== directory ||
        r.checkout.state !== "ready" ||
        r.member?.review !== "accepted"
      )
        return;
      this.tracked.delete(id);
      this.release(r);
    } catch {
      this.working = undefined;
      this.tracked.set(id, now + 5000);
    }
  }

  private release(r: Run) {
    const id = r.id;
    const c = r.checkout!;
    const path = pathOf(c);
    try {
      if (
        !c.accepted ||
        r.member?.review !== "accepted" ||
        c.accepted !== integrated(r) ||
        !clean(path, true) ||
        mounted(c.directory) ||
        this.db
          .all<Subject>("subjects")
          .some((s) => overlaps(s.key, c.directory)) ||
        this.db.active().some((j) => j.checkout?.directory === c.directory)
      )
        throw Error("Retained worktree");
      c.state = "releasing";
      this.run(r, ["worktree", "remove", path]);
      return;
    } catch {
      c.state = "retained";
      this.db.put("runs", r);
      this.db.event("delegation.worktree", id);
    }
  }
}
