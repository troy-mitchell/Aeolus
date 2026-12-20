import { receive } from "./group.ts";
import { identity, id } from "../../core/config.ts";
import type { Run, Store } from "../../core/db.ts";
import { finish } from "../sessions/index.ts";
import { excerpt } from "../../contracts/work.ts";
import type { Interruption } from "../../contracts/supervision.ts";
import {
  reviewContext,
  type AttemptActivity,
} from "../../contracts/activity.ts";
export function alive(process?: { pid?: number; birth?: string }) {
  return (
    !!process?.pid && !!process.birth && identity(process.pid) === process.birth
  );
}

export function childGroupAlive(child?: { pid?: number; birth?: string }) {
  if (!child?.pid || child.pid < 2) return false;
  const current = identity(child.pid);
  if (current) return !child.birth || current === child.birth;
  // A detached CLI can leave the process group running after its leader exits.
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function awaitingResult(r: Run) {
  return (
    r.status === "uncertain" &&
    !!r.attempt &&
    (r.issue === "worker_lost" || r.issue === "launch_failed")
  );
}

// A verified worker receipt may be used only for its original attempt,
// subject generation and private log. Check again before launch.
export function continuable(db: Store, previous: Run, native?: string) {
  const stop = previous.interruption;
  if (
    previous.status !== "failed" ||
    previous.cancel ||
    !previous.attempt ||
    !stop?.eligible ||
    stop.established !== "receipt" ||
    stop.unknownEffects ||
    stop.operations?.interrupted ||
    stop.attempt !== previous.attempt ||
    !native ||
    native !== stop.native ||
    !stop.session ||
    stop.session !== previous.executorSession
  )
    return false;
  const subject = db.subject(previous.subject);
  if (stop.workspace !== subject.key || stop.generation !== subject.generation)
    return false;
  const cause = previous.issue ?? "exit";
  if (
    cause !== stop.cause ||
    (cause !== "exit" &&
      cause !== "output_limit" &&
      cause !== "timeout" &&
      !(
        cause === "interrupted" &&
        previous.interrupt?.actor === "user" &&
        previous.interrupt.attempt === previous.attempt
      ))
  )
    return false;
  const row = db.db
    .prepare("SELECT body FROM attempts WHERE id=?")
    .get(previous.attempt);
  if (!row) return false;
  const attempt = JSON.parse(String(row.body));
  return (
    attempt.run === previous.id &&
    attempt.executor === previous.executor &&
    !!attempt.finished
  );
}

// Unsuccessful children in a row before Aeolus asks the user instead of
// returning the evidence to the architect again.
const recoveryLimit = 3;

// Build the evidence for a child that failed after its worker settled.
// `alive` means a child process group outlived the worker.
export function interruption(
  child: Run,
  evidence: {
    error: string;
    report?: string;
    unconfirmed?: boolean;
    activity?: AttemptActivity;
    workspace: string;
    resumable: boolean;
    native?: string;
    generation?: string;
    established?: Interruption["established"];
  },
): Interruption {
  const a = evidence.activity;
  const cause: Interruption["cause"] =
    evidence.established === "user"
      ? "confirmed_stopped"
      : child.issue === "timeout" || child.issue === "output_limit"
        ? child.issue
        : child.issue === "interrupted"
          ? "interrupted"
          : child.issue === "launch_failed"
            ? "launch_failed"
            : "exit";
  const session = a?.session === child.executorSession ? a?.session : undefined;
  const unknownEffects =
    evidence.established !== "not_started" &&
    (!a ||
      !!evidence.unconfirmed ||
      evidence.established === "user" ||
      !!a?.gap ||
      !!a?.overflow ||
      !!a?.open.length ||
      (!!a?.session && !session));
  return {
    cause,
    established: evidence.established ?? "receipt",
    error: excerpt(evidence.error, 300),
    operations: a && {
      completed: a.completed,
      failed: a.failed,
      interrupted: a.open.length,
    },
    report: evidence.report?.trim()
      ? excerpt(evidence.report.slice(-6000), 6000)
      : undefined,
    unknownEffects,
    session,
    workspace: evidence.workspace,
    attempt: child.attempt,
    generation: evidence.generation,
    native: evidence.native,
    eligible:
      child.interrupt?.actor !== "architect" &&
      evidence.resumable &&
      !!child.attempt &&
      !!evidence.native &&
      !child.cancel &&
      !unknownEffects &&
      (child.issue === undefined ||
        child.issue === "output_limit" ||
        child.issue === "timeout" ||
        (child.issue === "interrupted" &&
          child.interrupt?.attempt === child.attempt)) &&
      !!child.executorSession &&
      session === child.executorSession,
  };
}

export function collect(db: Store, child: Run) {
  const parent = db.run(child.parent!);
  if (parent.group) return receive(db,parent,child);
  if (parent.status !== "delegated" || parent.child !== child.id) return;
  if (child.status === "uncertain") return;
  if (parent.cancel || child.cancel || child.status === "cancelled")
    return finish(db, parent, "cancelled", "Delegation cancelled");
  parent.reviewPlan = child.interrupt?.plan;
  if (child.status === "completed") {
    parent.recoveries = 0;
    parent.review = JSON.stringify({
      category: child.category,
      resumable: !!child.executorSession,
      toolReview:
        child.activity?.repeatedFailures || child.activity?.repeatedWrites
          ? true
          : undefined,
      contextReview:
        reviewContext(
          child.activity?.timing?.requests ?? 0,
          child.activity?.timing?.tokens?.peak,
        ) || undefined,
      task: excerpt(child.text, 32000),
      report: child.result && excerpt(child.result.slice(-6000), 6000),
    });
    parent.status = "queued";
    db.put("runs", parent);
    db.event("delegation.review_queued", parent.id);
    return;
  }
  parent.recoveries = (parent.recoveries ?? 0) + 1;
  // The dispatcher holds uncertain work until the stop is confirmed.
  if (parent.recoveries >= recoveryLimit) {
    parent.questionId = id();
    parent.question =
      "The delegated " +
      (child.category ?? "") +
      " job stopped without a report " +
      parent.recoveries +
      " times in a row. Last cause: " +
      excerpt(child.result ?? "unknown", 300) +
      "\nGive guidance for the remaining work or cancel.";
    finish(
      db,
      parent,
      "waiting",
      parent.question,
      undefined,
      undefined,
      "daemon",
    );
    return;
  }
  const stop =
    child.interruption ??
    interruption(child, {
      error: child.result ?? "Executor stopped",
      workspace: db.subject(child.subject).key,
      resumable: false,
    });
  if (!child.interruption) {
    child.interruption = stop;
    db.put("runs", child);
  }
  parent.review = JSON.stringify({
    category: child.category,
    resumable: stop.eligible,
    toolReview:
      child.activity?.repeatedFailures || child.activity?.repeatedWrites
        ? true
        : undefined,
    task: excerpt(child.text, 32000),
    interruption: {
      cause: stop.cause,
      established: stop.established,
      error: stop.error,
      operations: stop.operations,
      unknownEffects: stop.unknownEffects,
    },
    report: stop.report,
  });
  parent.status = "queued";
  db.put("runs", parent);
  db.event("delegation.interruption_queued", parent.id);
}
