import {
  constants,
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readSync,
} from "node:fs";
import {
  waitDuration,
  waitReasons,
  type ArchitectWait,
} from "../../contracts/wait.ts";
import { minute } from "../../contracts/supervision.ts";
import type { AttemptActivity } from "../../contracts/activity.ts";
import type { Run, Store } from "../../core/db.ts";
import { answerText } from "../../contracts/question.ts";
import { publish, withdraw, type Notice } from "../../core/inbox.ts";
import { id } from "../../core/config.ts";

type Attempt = {
  id: string;
  started: number;
  waitConsumed?: boolean;
  activity?: AttemptActivity;
};
export const waitSource = (attempt: string) => "architect-wait:" + attempt;

// Read at most one small, private declaration. Never accept a model's
// absolute deadline or arbitrary display text.
function declaration(
  file: string,
  a: Attempt,
  now: number,
): ArchitectWait | undefined {
  if (!existsSync(file)) return;
  try {
    const fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 512) return;
      const buf = Buffer.alloc(stat.size);
      if (readSync(fd, buf) !== buf.length) return;
      const x = JSON.parse(buf.toString());
      if (
        x?.v !== 1 ||
        x.attempt !== a.id ||
        !Number.isSafeInteger(x.at) ||
        x.at < a.started ||
        x.at > now ||
        !waitReasons.includes(x.reason) ||
        Object.keys(x).some(
          (k) =>
            !["v", "attempt", "at", "duration", "interval", "reason"].includes(
              k,
            ),
        )
      )
        return;
      const { ms, intervalMs } = waitDuration(x.duration, x.interval);
      return {
        attempt: a.id,
        reason: x.reason,
        since: x.at,
        deadline: x.at + ms,
        intervalMs,
      };
    } finally {
      closeSync(fd);
    }
  } catch {
    return;
  }
}

export function retireWait(db: Store, r: Run) {
  if (!r.externalWait) return;
  withdraw(db, waitSource(r.externalWait.attempt));
  delete r.externalWait;
  db.put("runs", r);
  db.event("run.wait_ended", r.id);
}

export function observeWait(
  db: Store,
  r: Run,
  a: Attempt,
  path: string,
  terminal: boolean,
  now: number,
) {
  const file = path + ".delegate.wait";
  if (
    terminal ||
    r.cancel ||
    r.status !== "running" ||
    (r.externalWait && r.externalWait.attempt !== a.id)
  ) {
    retireWait(db, r);
    return;
  }
  let wait = r.externalWait;
  if (!wait && !a.waitConsumed) {
    wait = declaration(file, a, now);
    if (!wait) return;
    a.waitConsumed = true;
    db.put("attempts", a);
    if (r.timeoutMs)
      wait.deadline = Math.min(wait.deadline, a.started + r.timeoutMs);
    r.externalWait = wait;
    db.put("runs", r);
    db.event("run.wait", r.id);
  }
  if (!wait) return;
  const activity = a.activity;
  if (
    existsSync(file + "-end") ||
    activity?.gap ||
    activity?.overflow ||
    activity?.tail.some(
      (e) =>
        e.at >= wait.since &&
        (e.kind === "request.failed" || e.outcome === "failed"),
    ) ||
    (r.interruptTimeline?.segments.at(-1)?.started ?? 0) >= wait.since
  ) {
    retireWait(db, r);
    return;
  }
  if (now < wait.deadline || wait.notice) return;
  const key = id();
  const text =
    "Wait overdue: " +
    wait.reason +
    " · " +
    new Date(wait.deadline).toISOString() +
    ". Choose an action or type instructions to queue for the next turn. Stopping discards queued turns.";
  wait.notice = key;
  db.entry(
    r.subject,
    { role: "Supervision", kind: "status" },
    text,
    r.id,
    undefined,
    undefined,
    undefined,
    key,
  );
  publish(db, {
    id: key,
    source: waitSource(a.id),
    subject: r.subject,
    kind: "question",
    text,
    questionId: id(),
    form: { choices: ["Continue waiting (10 min)", "Stop task"], custom: true },
  });
  db.put("runs", r);
}

export function answerWait(
  db: Store,
  r: Run,
  a: Attempt,
  item: Notice,
  body: Record<string, unknown>,
  now: number,
): { stop?: true; text?: string } {
  const wait = r.externalWait;
  if (
    !wait ||
    wait.notice !== item.id ||
    wait.attempt !== r.attempt ||
    wait.attempt !== a.id ||
    r.status !== "running" ||
    r.cancel ||
    now < wait.deadline
  )
    throw Error("Wait changed");
  const { started } = a;
  let text: string | undefined;
  if (body.decision === undefined) {
    const answer = answerText(item.form, body);
    if (body.choices === undefined) text = answer;
    else if (Array.isArray(body.choices) && body.choices[0] === 1)
      return { stop: true };
  } else if (
    body.decision !== "decline" ||
    body.choices !== undefined ||
    body.text !== undefined
  )
    throw Error("Invalid wait decision");
  const deadline = Math.min(
    now + 10 * minute,
    r.timeoutMs ? started + r.timeoutMs : Infinity,
  );
  if (deadline <= now) throw Error("Attempt timeout reached");
  withdraw(db, waitSource(wait.attempt));
  delete wait.notice;
  wait.deadline = deadline;
  db.put("runs", r);
  db.event("run.wait_extended", r.id);
  return { text };
}
