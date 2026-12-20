import type { Store, Run } from "../../core/db.ts";
import { id } from "../../core/config.ts";
import { publish, withdraw, type Notice } from "../../core/inbox.ts";
import { record } from "../sessions/work.ts";
import type { Supervisor } from "./index.ts";
import type { Advice, Adviser } from "./adviser.ts";
import { excerpt } from "../../contracts/work.ts";

const source = (child: Run) => "direction:" + child.id;
const stale = () =>
  Error("Delegated job changed. Check the assignment before sending.");
const fallback =
  "Immediate decision unavailable. The message is saved for architect review. No stop requested.";
// One explicitly authorized decision per live child. Durable user evidence
// survives even when the client disconnects or the job wins the race.
export class Directions {
  client?: Adviser;
  private live = new Map<string, AbortController>();
  private closed = false;
  private db: Store;
  private supervisor: Supervisor;
  constructor(db: Store, supervisor: Supervisor) {
    this.db = db;
    this.supervisor = supervisor;
  }
  available(c: Run) {
    return !!(
      !this.closed &&
      c.parent &&
      c.status === "running" &&
      c.attempt &&
      c.supervision?.attempt === c.attempt &&
      !c.cancel &&
      !c.interrupt &&
      !c.direction &&
      !c.supervision.pending &&
      this.client?.supports(c)
    );
  }
  private bound(p: Run, c: Run) {
    return (
      (p.status === "delegated" ||
        (p.status === "running" &&
          p.group?.reviewing &&
          p.group.reviewing === p.child &&
          p.group.reviewing !== c.id)) &&
      !p.cancel &&
      (p.group
        ? !!c.member && p.group.jobs.includes(c.id)
        : p.child === c.id) &&
      c.parent === p.id &&
      p.subject === c.subject &&
      c.status === "running" &&
      !c.cancel &&
      !c.interrupt &&
      c.attempt &&
      c.supervision?.attempt === c.attempt
    );
  }
  start(parent: Run | undefined, text: string, body: Record<string, unknown>) {
    if (
      !parent?.child ||
      !parent.attempt ||
      parent.id !== body.expectedRun ||
      parent.attempt !== body.expectedAttempt ||
      typeof body.expectedJob !== "string" ||
      !(parent.group
        ? parent.group.jobs.includes(body.expectedJob)
        : parent.child === body.expectedJob)
    )
      throw stale();
    const child = this.db.run(body.expectedJob);
    if (
      !this.available(child) ||
      !this.bound(parent, child) ||
      child.attempt !== body.expectedJobAttempt
    )
      throw stale();
    return this.accept(parent, child, text, text);
  }
  answer(item: Notice, b: Record<string, unknown>) {
    const c = this.db.run(item.source.slice("direction:".length)),
      d = c.direction;
    if (
      !d?.question ||
      !c.parent ||
      d.id !== item.questionId ||
      d.attempt !== c.attempt ||
      d.binding !== this.supervisor.binding(c, true) ||
      b.mode !== undefined ||
      b.choices !== undefined
    )
      throw stale();
    const p = this.db.run(c.parent);
    if (!this.bound(p, c)) throw stale();
    if (b.decision === "decline" && b.text === undefined) {
      this.clear(c);
      this.db.put("runs", c);
      this.db.entry(
        c.subject,
        "Aeolus",
        "Clarification dismissed. No stop requested.",
        p.id,
      );
      return { subjectId: c.subject, runId: p.id };
    }
    if (
      b.decision !== undefined ||
      typeof b.text !== "string" ||
      !b.text.trim()
    )
      throw Error("Enter a clarification");
    withdraw(this.db, source(c));
    return this.accept(
      p,
      c,
      b.text,
      d.instruction + "\nUser clarification: " + b.text,
    );
  }
  private accept(p: Run, c: Run, text: string, instruction: string) {
    if (instruction.length > 8000)
      throw Error("Shorten the instruction to fit the decision context.");
    this.db.protectDirection();
    const key = id();
    this.supervisor.prioritize(c, key);
    c.direction = {
      id: key,
      attempt: c.attempt!,
      binding: this.supervisor.binding(c, true),
      instruction: excerpt(instruction, 8000),
    };
    this.db.put("runs", c);
    this.db.entry(
      p.subject,
      "You",
      text,
      p.id,
      undefined,
      undefined,
      undefined,
      key,
    );
    record(this.db, p, {
      source: "direction:" + key,
      kind: "correction",
      origin: "user",
      text,
      outcome: "completed",
    });
    this.db.event("direction.accepted", c.id);
    // The request journal and parent evidence must commit before inference.
    queueMicrotask(() => {
      void this.run(c.id, key).catch(() => {
        if (!this.closed && this.db.db.isOpen) this.fail(c.id, key);
      });
    });
    return { runId: p.id, subjectId: p.subject, itemId: key };
  }
  private fail(job: string, key: string) {
    this.db.tx(() => {
      const c = this.db.run(job);
      if (c.direction?.id === key) this.interrupted(c);
    });
  }
  interrupted(c: Run) {
    this.clear(c);
    this.db.put("runs", c);
    this.db.entry(c.subject, "Aeolus", fallback, c.parent);
  }
  private clear(c: Run) {
    withdraw(this.db, source(c));
    c.direction = undefined;
    this.supervisor.changed();
  }
  settle(c: Run) {
    if (!c.direction) return;
    const key = c.direction.id;
    this.clear(c);
    this.live.get(key)?.abort();
    if (!c.cancel)
      this.db.entry(
        c.subject,
        "Aeolus",
        "Job returned before the decision. Message retained for review.",
        c.parent,
      );
  }
  dispose() {
    this.closed = true;
    for (const ctrl of this.live.values()) ctrl.abort();
    this.live.clear();
  }
  private async run(job: string, key: string) {
    if (this.closed) return;
    const pending = this.db.run(job);
    if (pending.direction?.id !== key) return;
    if (this.supervisor.reconcile?.(pending) === false) throw stale();
    const c = this.db.run(job);
    if (c.direction?.id !== key) return;
    const p = this.db.run(c.parent!);
    if (
      !this.bound(p, c) ||
      !this.client ||
      c.direction.binding !== this.supervisor.binding(c, true)
    )
      throw stale();
    const ctrl = new AbortController();
    this.live.set(key, ctrl);
    try {
      const decision = await this.client.decide(
        {
          parent: p,
          child: c,
          supervision: c.supervision!,
          signal: ctrl.signal,
          processes: this.supervisor.processes?.(c),
        },
        c.direction.instruction,
      );
      if (this.closed || ctrl.signal.aborted) return;
      // Drain a result published during inference before considering a stop.
      if (this.supervisor.reconcile?.(this.db.run(job)) === false)
        throw stale();
      this.db.tx(() => {
        const child = this.db.run(job);
        const d = child.direction;
        if (!d || d.id !== key) return;
        const parent = this.db.run(p.id);
        if (
          !this.bound(parent, child) ||
          parent.attempt !== p.attempt ||
          d.binding !== this.supervisor.binding(child, true) ||
          child.attempt !== d.attempt
        )
          throw stale();
        this.apply(parent, child, decision);
      });
    } finally {
      this.live.delete(key);
    }
  }
  private apply(p: Run, c: Run, decision: Advice) {
    const { action, text } = decision;
    const d = c.direction!;
    let message = text;
    if (action === "reassign" || action === "take_over") {
      const processes = this.supervisor.processes?.(c);
      if (!processes?.worker || !processes.group) throw stale();
      c.interrupt = {
        attempt: d.attempt,
        actor: "architect",
        inspection: d.id,
        at: Date.now(),
        reason: text,
        plan: action,
      };
      this.db.event("run.interrupt_requested", c.id);
      message =
        (action === "reassign"
          ? "Stopping for reassignment"
          : "Stopping for architect review") +
        " · " +
        text;
    }
    if (action === "continue") message = "Continuing delegated work · " + text;
    const entry = this.db.entry(
      p.subject,
      { role: "Architect", architect: this.db.subject(p.subject).adapter },
      message,
      p.id,
    );
    record(this.db, p, {
      source: "decision:" + d.id,
      kind: action === "clarify" ? "question" : "finding",
      origin: this.db.subject(p.subject).adapter,
      text: message,
      outcome: action,
    });
    if (action === "clarify") {
      d.question = text;
      publish(this.db, {
        id: entry,
        subject: p.subject,
        source: source(c),
        questionId: d.id,
        kind: "question",
        text,
      });
    } else {
      this.clear(c);
      publish(this.db, {
        id: entry,
        subject: p.subject,
        source: entry,
        kind: "unread",
        text: message,
      });
    }
    this.db.put("runs", c);
    this.db.event("direction." + action, c.id);
  }
}
