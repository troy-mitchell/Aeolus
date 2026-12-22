import { overlaps } from "./config.ts";
import type { Run, Subject } from "./db.ts";

// One representation for admission and snapshot diagnostics. A managed
// checkout reserves its allocation, which contains the actual worktree.
export function claim(subject: Subject, run: Run) {
  const allocation = run.source && run.checkout;
  return {
    id: run.id,
    subject: subject.id,
    key: allocation?.directory ?? subject.key,
    isolated: !!allocation,
    uncertain: run.status === "uncertain",
    native: run.parent
      ? run.executorSession &&
        JSON.stringify(["executor", run.executor, run.executorSession])
      : JSON.stringify(["architect", subject.adapter, subject.session]),
    observed:
      !run.parent &&
      run.session &&
      JSON.stringify([
        "architect",
        run.architect ?? subject.adapter,
        run.session,
      ]),
  };
}

export type Claim = ReturnType<typeof claim>;

export function conflict(writer: Claim, next: Claim) {
  if (writer.id === next.id) return;
  if (
    next.native &&
    (writer.native === next.native || writer.observed === next.native)
  )
    return writer.uncertain ? "uncertain" : "session";
  if (!overlaps(writer.key, next.key)) return;
  if (writer.uncertain) return "uncertain";
  if (writer.subject === next.subject || writer.isolated || next.isolated)
    return "workspace";
}
