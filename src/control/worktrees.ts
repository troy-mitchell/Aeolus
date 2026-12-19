import { lstatSync, rmdirSync } from "node:fs";
import type { Run, Store, Subject } from "../core/db.ts";
import { identity, overlaps } from "../core/config.ts";
import { alive } from "../modules/recovery/index.ts";
import { settled } from "../modules/recovery/group.ts";
import {
  checked,
  integrated,
  pathOf,
  reserve,
} from "../modules/worktrees/index.ts";
import {
  change,
  clean,
  current,
  git,
  identityOf,
} from "../modules/worktrees/git.ts";
import { mounted } from "./scratch.ts";

// Intent is durable before Git runs. One management operation at a time
// bounds checkout pressure without serializing the workers themselves.
export class Worktrees {
  private db: Store;
  private tracked = new Set<string>();
  private working?: string;
  private disposed = false;
  private next = 0;
  constructor(db: Store) {
    this.db = db;
    for (const row of db.db
      .prepare(
        "SELECT id FROM runs WHERE json_extract(body,'$.checkout.state') IN ('ready','creating','releasing')",
      )
      .all())
      this.tracked.add(String(row.id));
  }
  dispose() {
    this.disposed = true;
  }
  ensure(r: Run, s: Subject) {
    if (!r.source) return true;
    this.tracked.add(r.id);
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
        const source = r.source!;
        if (
          !c.accepted ||
          identityOf(c.directory, true) !== c.owner ||
          lstatSync(pathOf(c), { throwIfNoEntry: false }) ||
          identityOf(source.root) !== source.identity ||
          git(source.root, "worktree", "list", "--porcelain", "-z")
            .split("\0")
            .includes("branch refs/heads/" + c.branch)
        )
          throw Error("Branch retained");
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
    for (const id of this.tracked) {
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
      this.tracked.delete(id);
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
}
