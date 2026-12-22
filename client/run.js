import {
  backgroundCommands,
  inputClosed,
  waitingForClientExit,
} from "./model.js";
import { clientRetry } from "./progress.js";
import { tr } from "./text.js";

export function status(run) {
  if (run.status === "failed" && run.interruption) return tr("Interrupted");
  if (run.cancel && ["running", "delegated"].includes(run.status))
    return tr("Cancelling");
  if (run.directing) return tr("Architect deciding");
  if (clientRetry(run)) return tr("Client quota wait");
  if (run.status === "queued") {
    if (run.blockedReason === "session") return tr("Waiting for session");
    if (run.blockedReason === "uncertain")
      return tr("Waiting for worker recovery");
    if (run.blockedBy?.length) return tr("Waiting for workspace");
  }
  if (run.status === "queued" || run.status === "waiting_quota") {
    if (run.slotWait === "account") return tr("Waiting for account slot");
    if (run.slotWait === "capacity") return tr("Waiting for worker slot");
  }
  if (
    run.status === "running" &&
    run.externalWait?.attempt === run.attempt &&
    run.externalWait
  )
    return tr("Waiting externally");
  if (
    run.status === "running" &&
    !run.parent &&
    run.attempt &&
    (inputClosed(run) || run.interimReply?.attempt === run.attempt) &&
    backgroundCommands(run)
  )
    return tr("Background work");
  if (waitingForClientExit(run)) return tr("Waiting for client exit");
  if (run.status === "running" && (run.reviewing ?? run.review))
    return tr("Reviewing");
  return (
    {
      queued: tr("Queued"),
      running: tr("Running"),
      delegated: tr("Delegating"),
      waiting: tr("Waiting for reply"),
      waiting_quota: tr("Waiting for quota"),
      uncertain: tr("Needs review"),
      cancelled: tr("Cancelled"),
      failed: tr("Failed"),
      completed: tr("Completed"),
    }[run.status] || run.status
  );
}
