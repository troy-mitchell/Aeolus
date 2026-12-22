import type { Run, Subject } from "./db.ts";
import type { DatabaseSync } from "node:sqlite";

type Workspace = Pick<Subject, "id" | "key">;

// Also used by read-only MCP tools. Keep this module independent of
// startup configuration, which captures the daemon's state directory.
export function overlaps(a: string, b: string) {
  return (
    a === b ||
    a === "/" ||
    b === "/" ||
    a.startsWith(b + "/") ||
    b.startsWith(a + "/")
  );
}

// Count conversations rather than processes. A reviewing parent and its
// parallel workers share one project identity, even in temporary trees.
export function otherSessions(subject: Workspace, active: Workspace[]) {
  return active.filter(
    (s) => s.id !== subject.id && overlaps(s.key, subject.key),
  ).length;
}

export function activeWorkspaces(db: DatabaseSync) {
  const rows = db
    .prepare(
      `SELECT DISTINCT s.id, json_extract(s.body,'$.key') AS root
    FROM runs r JOIN subjects s ON s.id=json_extract(r.body,'$.subject')
    WHERE json_extract(r.body,'$.status')='running'
    AND json_extract(s.body,'$.detached') IS NOT 1`,
    )
    .all();
  return rows.flatMap(({ id, root }) =>
    typeof id === "string" && typeof root === "string"
      ? [{ id, key: root }]
      : [],
  );
}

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
