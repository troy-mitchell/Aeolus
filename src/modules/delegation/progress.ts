import { createHash } from "node:crypto";
import type { Run, Store } from "../../core/db.ts";
import { id } from "../../core/config.ts";
import { fingerprint } from "../recovery/workspace.ts";
import { finish } from "../sessions/index.ts";

// Similar wording alone says very little about progress. Require the same
// concrete report and workspace on both sides of a revision. Distinguish
// numbered cases, paths and milestones even when boilerplate is identical.
function related(left: string, right: string) {
  const words = (s: string) =>
    new Set(s.toLowerCase().match(/[\p{L}\p{N}_./-]+/gu));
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
    last.status === "completed" &&
    last.category === category &&
    last.result?.trim() &&
    related(last.text, task)
  ) {
    const report = createHash("sha256")
      .update(last.result.trim().replace(/\s+/g, " "))
      .digest("hex");
    const workspace = fingerprint(db.subject(parent.subject));
    if (workspace) {
      parent.delegationEvidence = { report, workspace };
      suspect ||=
        previous?.report === report && previous.workspace === workspace;
    }
  }
  if (!suspect) {
    parent.repeatReview = undefined;
    return false;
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
