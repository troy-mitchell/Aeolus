import { createHash } from "node:crypto";
import type { Run, Store } from "../../core/db.ts";
import { id } from "../../core/config.ts";
import { fingerprint } from "../recovery/workspace.ts";
import { finish } from "../sessions/index.ts";
import { recoverySource, reviewInterruption } from "../recovery/strategy.ts";

// Similar wording alone says very little about progress. Require the same
// concrete report and workspace on both sides of a revision. Distinguish
// numbered cases, paths and milestones even when boilerplate is identical.
function related(left: string, right: string) {
  let segmenter: Intl.Segmenter | undefined;
  const words = (s: string) => {
    const text = s.toLowerCase().replace(/\p{Script=Han}+/gu, (phrase) => {
      segmenter ??= new Intl.Segmenter("zh", { granularity: "word" });
      return (
        " " +
        Array.from(segmenter.segment(phrase), (x) => x.segment).join(" ") +
        " "
      );
    });
    return new Set(text.match(/[\p{L}\p{N}_./-]+/gu));
  };
  const a = words(left),
    b = words(right);
  let common = 0;
  for (const w of a) {
    if (b.has(w)) common++;
    else if (/[\d./]/.test(w)) return false;
  }
  for (const w of b) if (/[\d./]/.test(w) && !a.has(w)) return false;
  return common >= 4 && common >= Math.max(a.size, b.size) * 0.75;
}

// Batch revisions carry this evidence on the replacement itself. A sibling
// finishing in between must neither trigger nor reset another job's guard.
export function evidenceFor(
  last: Run,
  category: string,
  task: string,
  workspace: () => string | undefined,
): Run["delegationEvidence"] {
  const result = (last.interruption?.report ?? last.result)?.trim();
  if (!result || last.category !== category || !related(last.text, task))
    return;
  const proof = workspace();
  if (!proof) return;
  return {
    report: createHash("sha256")
      .update(result.replace(/\s+/g, " "))
      .digest("hex"),
    workspace: proof,
  };
}
export function unchanged(
  previous: Run["delegationEvidence"],
  current: Run["delegationEvidence"],
) {
  return (
    !!current &&
    previous?.report === current.report &&
    previous.workspace === current.workspace
  );
}

export function repeated(
  db: Store,
  parent: Run,
  category: string,
  task: string,
  duplicate: boolean,
) {
  const last = parent.child && db.run(parent.child);
  const previous = parent.delegationEvidence;
  parent.delegationEvidence = undefined;
  let suspect = duplicate;
  if (
    last &&
    last.parent === parent.id &&
    last.subject === parent.subject &&
    last.status === "completed"
  ) {
    parent.delegationEvidence = evidenceFor(last, category, task, () =>
      fingerprint(db.subject(parent.subject)),
    );
    suspect ||= unchanged(previous, parent.delegationEvidence);
  }
  if (!suspect) {
    parent.repeatReview = undefined;
    return false;
  }
  if (
    last &&
    recoverySource(parent, last, category) &&
    last.interruption &&
    parent.status === "running" &&
    parent.attempt &&
    !parent.parent &&
    !parent.cancel &&
    !parent.group &&
    !parent.repeatReview
  ) {
    // Do not execute the same failed assignment, even when re-proposed
    // verbatim. Return the evidence to a review with no assignment tool.
    last.interruption.recovery = {
      ...last.interruption.recovery,
      action: "take_over",
    };
    last.interruption.eligible = false;
    parent.repeatReview = true;
    reviewInterruption(db, parent, last);
    return true;
  }
  if (
    last &&
    last.status === "completed" &&
    last.subject === parent.subject &&
    last.parent === parent.id &&
    parent.status === "running" &&
    parent.attempt &&
    !parent.cancel &&
    !parent.parent &&
    !parent.repeatReview
  ) {
    parent.status = "queued";
    parent.continuation = true;
    parent.repeatReview = true;
    db.put("runs", parent);
    db.event("delegation.progress_review", parent.id);
  } else {
    parent.questionId = id();
    parent.question = duplicate
      ? "This task was already delegated. Specify a new goal or cancel the run."
      : "Repeated work without observable progress. Specify what should change or cancel.";
    finish(
      db,
      parent,
      "waiting",
      parent.question,
      undefined,
      undefined,
      "daemon",
    );
  }
  return true;
}
