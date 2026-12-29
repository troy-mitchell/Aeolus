import { endQuotaWait } from "../../core/wait-time.ts";
import { settleQueue } from "../../control/inputs.ts";
import { notifyRun } from "../../core/inbox.ts";
import { conclusion } from "../../core/latest.ts";
import { countTurn } from "../../core/title.ts";
import { record } from "./work.ts";
import { postReply } from "./replies.ts";
import { replace, select, advance } from "./bindings.ts";
export { replace, select, advance };
import { adopt } from "./migrate.ts";
export { adopt };
export { prepare, projected, type Packet } from "./packet.ts";
import type { EntryKind, Run, Store, Subject } from "../../core/db.ts";

// Save the review in the same transaction as the question. Only the
// question owns the inbox notice, answer address and console routing turn.
// A question shown during the turn already contains its review.
export function questionContext(
  db: Store,
  r: Run,
  s: Subject,
  text: string,
  commandIds?: string[],
  shown = false,
) {
  const architect = r.architect ?? s.adapter;
  record(db, r, {
    source: (r.attempt ?? r.id) + ":question-context",
    kind: "report",
    origin: architect,
    text,
    owner: r.generation,
    outcome: "reported",
  });
  if (shown) return;
  const key = db.entry(
    s.id,
    { role: "Architect", architect },
    text,
    r.id,
    undefined,
    commandIds,
  );
  if (r.notify)
    db.entry(
      "main",
      { role: s.title, architect },
      text,
      r.id,
      undefined,
      commandIds,
      null,
      key,
    );
}

export function finish(
  db: Store,
  r: Run,
  status: "completed" | "failed" | "cancelled" | "waiting" | "uncertain",
  message: string,
  commandIds?: string[],
  summary?: string,
  source?: "daemon",
  // `text` is the shown text, if it differs from the message.
  preview?: { id: string; read: boolean; text?: string },
) {
  r.status = status;
  if (status === "cancelled" || status === "failed" || status === "completed")
    r.reviewRetry = undefined;
  if (r.answer && status !== "waiting" && status !== "uncertain")
    db.answerEntry(
      r,
      r.answerReceipt === "received"
        ? "You"
        : r.checked
          ? "Verify answer delivery"
          : "Not delivered",
    );
  endQuotaWait(r);
  record(db, r, {
    kind: r.parent
      ? "job"
      : status === "waiting"
        ? "question"
        : status === "completed"
          ? "report"
          : "interruption",
    origin:
      source ??
      (r.parent
        ? "executor"
        : status === "completed" || status === "waiting"
          ? db.subject(r.subject).adapter
          : "daemon"),
    operation: r.parent ? r.id : undefined,
    source: (r.attempt ?? r.id) + ":" + status,
    outcome: status === "completed" && !r.parent ? "reported" : status,
    owner:
      !r.parent &&
      !source &&
      (status === "completed" ||
        (status === "waiting" && r.question === message))
        ? r.generation
        : undefined,
    // Preserve the same final report tail the first reviewer receives.
    text:
      r.parent && status === "completed"
        ? message.slice(-6000)
        : r.parent && status === "failed" && r.interruption
          ? JSON.stringify({
              cause: r.interruption.cause,
              established: r.interruption.established,
              error: r.interruption.error,
              operations: r.interruption.operations,
              unknownEffects: r.interruption.unknownEffects,
              resumable: r.interruption.eligible,
              report: r.interruption.report,
            })
          : message,
  });
  if (
    r.generation &&
    !r.parent &&
    (status === "completed" || status === "waiting")
  )
    advance(db, db.subject(r.subject));
  if (r.handoffPending) {
    const source = db.subject(r.subject);
    if (!source.resume) {
      replace(db, source, "Undelivered attempt closed");
    }
    r.handoffPending = undefined;
  }
  if (status !== "uncertain" && status !== "failed") r.progress = undefined;
  if (status !== "uncertain") r.clientAlive = undefined;
  if (status !== "waiting" && status !== "uncertain") r.ended = Date.now();
  if (status !== "waiting") {
    r.result = message;
    // Also without a console that asked for the summary, which is a single
    // statement even on several lines.
    if (status === "completed" && !r.parent)
      r.conclusion =
        conclusion(summary?.replace(/\s+/gu, " ")) ?? conclusion(message);
    // Keep a pending question recoverable if a late receipt rejects its answer.
    if (status !== "uncertain" || !r.answer) {
      r.discussion = undefined;
      r.form = undefined;
      r.question = r.questionId = undefined;
    }
  }
  if (status === "completed" && !r.parent && message.trim())
    countTurn(db, r.subject);
  db.put("runs", r);
  const role =
    source || (!r.parent && (status === "failed" || status === "cancelled"))
      ? "Aeolus"
      : r.parent
        ? "Execution result"
        : status === "uncertain"
          ? "Needs review"
          : "Architect";
  const kind: EntryKind | undefined = r.parent
    ? "job_result"
    : status === "failed" || status === "cancelled" || status === "uncertain"
      ? "status"
      : undefined;
  const architect =
    !r.parent && !source && (status === "completed" || status === "waiting")
      ? (r.architect ?? db.subject(r.subject).adapter)
      : undefined;
  const routing = { status, summary };
  if (preview) {
    // The report may already be in the conversation. Add only its result.
    const report = {
      id: preview.id,
      text: preview.text ?? message,
      commandIds,
    };
    postReply(db, r, report, !!r.notify, routing);
    notifyRun(db, r, preview.id, message, preview.read);
  } else {
    const key = db.entry(
      r.subject,
      { role, kind, architect },
      message,
      r.id,
      undefined,
      commandIds,
    );
    notifyRun(db, r, key, message);
    if (r.notify)
      db.entry(
        "main",
        { role: db.subject(r.subject).title, kind, architect },
        message,
        r.id,
        undefined,
        commandIds,
        routing,
        key,
      );
  }
  db.event("run." + status, r.id);
  settleQueue(db, r);
}
export function rotate(db: Store, s: Subject, reason = "Manual rotation") {
  adopt(db, s);
  const current = s.adapter;
  if (s.rotateTarget && s.rotateTarget !== current)
    select(db, s, s.rotateTarget, null);
  if (
    db.db
      .prepare(
        `SELECT 1 FROM inputs i JOIN runs r ON json_extract(i.body,'$.run')=r.id
    WHERE json_extract(r.body,'$.session')=? AND json_extract(r.body,'$.checked') IS NOT 1 AND
    json_extract(i.body,'$.status') NOT IN ('completed','interrupted','released','rejected') LIMIT 1`,
      )
      .get(s.session)
  )
    throw Error("Verify outstanding inputs before rotating");
  replace(db, s, reason);
  if (current !== s.adapter) select(db, s, current, null);
  s.rotatePending = false;
  s.rotateTarget = undefined;
  db.put("subjects", s);
}
