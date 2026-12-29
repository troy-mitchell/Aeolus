import type { SessionJob } from "../contracts/session.ts";
import { historicalReport } from "../contracts/report.ts";
import type {
  ExecutorTarget,
  ExecutorDecision,
  RoutedAssignment,
} from "../contracts/executor.ts";
import type { Form } from "../contracts/question.ts";
import type { RunActivity } from "../contracts/activity.ts";
import type { Policy as SupervisionPolicy } from "../contracts/supervision.ts";
import {
  quietThreshold,
  type Supervision,
} from "../modules/supervision/schedule.ts";
import type { Interruption } from "../contracts/supervision.ts";
import { delegationState, delegationViews } from "./delegation.ts";
import { hidden, migrateInbox, quietAttempt, type Notice } from "./inbox.ts";
import {
  archivedSubjects,
  type Archived,
  type RestingSubjects,
} from "./archive.ts";
import { expireTitles, recentDeletions } from "./deleted.ts";
import { preferences } from "./preferences.ts";
import { conclusions, lastMessages, type Conclusions } from "./latest.ts";
import {
  type Appearance,
  type SubjectIcon,
  isSubjectIcon,
  visibleAppearance,
} from "./appearance.ts";
import { DatabaseSync } from "node:sqlite";
import { supportedSchema } from "./schema.ts";
import { join } from "node:path";
import { home, id, identity } from "./config.ts";
import { claim, conflict, otherSessions } from "./workspace.ts";
export type Subject = {
  id: string;
  title: string;
  naming?: "awaiting" | "ready" | "running" | "generated" | "manual" | "failed";
  titleRevision?: string;
  // Completed turns since the last automatic name or attempt at one. Owned by
  // core/title.ts. Unlike `turns` it goes on when the session is replaced.
  titleTurns?: number;
  titleIcon?: SubjectIcon;
  appearance?: Appearance;
  effortPreference?: { adapter: string; level: string };
  detached?: boolean;
  // Only valid while `detached`. Owned by core/archive.ts.
  archived?: Archived;
  removing?: string;
  cwd: string;
  // The shared project directory. Conversations with overlapping ones can
  // block each other.
  key: string;
  // Lives in the General directory. Decided once by core/general.ts.
  general?: true;
  rotatePending?: boolean;
  rotateTarget?: string;
  // Per-conversation switch owned by the delegation module. Only "off" is
  // ever written; a missing or other value follows delegation.yaml.
  delegation?: "off";
} & Binding;
export type Binding = {
  profile?: string;
  firstResume?: boolean;
  adapter: string;
  generation?: string;
  through?: number;
  // Last launch selection, also seeded on creation. Null means the client
  // chose. Retain this snapshot for in-flight work across daemon restarts.
  model?: string | null;
  session: string;
  resume: boolean;
  turns: number;
  sessionKey?: string;
  // Fingerprint of the full guidance last confirmed on this binding.
  workRevision?: string;
  nativeUsage?: Record<string, number>;
  context?: number;
  seed?: string;
};
export type Exchange = {
  job?: SessionJob;
  id: string;
  seq: number;
  text: string;
  status: "queued" | "running" | "done";
  kind?:
    | "managed"
    | "choose"
    | "ask"
    | "confirm"
    | "direct"
    | "clarify"
    | "status"
    | "dispatch"
    | "answer"
    | "cancel"
    | "failed"
    | "interrupted";
  answer?: string;
  respondingTo?: string;
  // Pin a workspace clarification to the question visible when it opened.
  waitingFor?: string;
  subject?: string;
  run?: string;
  inputId?: string;
  // Stable source IDs, even after the model window is compacted.
  sources?: string[];
  prior?: string;
  candidates?: string[];
  // The answer shows these conversations: archived ones that it offers or all
  // that an overview lists. A deletion looks here. Their texts go with them.
  archived?: string[];
  clarify?: "project" | "subject" | "question" | "dependency" | "cancel";
  // The answer previews the request that was sent. After an adoption the
  // message can be another one, so a client keeps the answer in sight.
  previewsRequest?: true;
  // Belonged to a deleted conversation, or ran during a deletion. No model
  // may read it again. An erased turn has no text and keeps its row only
  // for its request ID.
  deleted?: true;
};
// The previous architect attempt is closed until the delegated report
// reaches review. A follow-up must never target the executor's socket.
export function queueAfterReview(
  r: Pick<Run, "status" | "child" | "review" | "parent" | "cancel" | "attempt">,
) {
  return !!(
    !r.parent &&
    !r.cancel &&
    r.attempt &&
    r.child &&
    (r.status === "delegated" || (r.status === "queued" && r.review))
  );
}
export type NativeInput = {
  id: string;
  subject: string;
  run: string;
  attempt?: string;
  text: string;
  mode?: "step" | "interrupt" | "queue";
  actor?: "user";
  // Return only this held turn's result to the originating console.
  notify?: true;
  at?: number;
  // Released means promoted into a normal run, without claiming native delivery.
  status:
    | "held"
    | "released"
    | "sending"
    | "queued"
    | "started"
    | "completed"
    | "interrupted"
    | "rejected"
    | "unknown";
  reason?: string;
};
export type ReplyPreview = {
  id: string;
  at: number;
  text: string;
  truncated: boolean;
  readId?: string;
  read?: true;
};

// Display-only evidence. Neither a workspace release nor a final answer.
export type InterruptTimeline = {
  attempt: string;
  segments: { id: string; started: number; superseded?: true }[];
  answeredAt?: number;
  preview?: ReplyPreview & { replyIndex?: number };
};
export type Run = {
  // Client bound for the latest attempt of this turn.
  architect?: string;
  generation?: string;
  handoffPending?: boolean;
  exhaustedAt?: number;
  // Preserve the scope if the worker receipt is missing after restart.
  exhaustedCredit?: import("../contracts/quota.ts").CreditLimit;
  quotaWaitMs?: number;
  // Display and quiet supervision only. The live client retains its writer.
  nativeQuotaRetryAt?: number;
  nativeQuotaWindowMinutes?: number;
  quotaWait?: {
    since: number;
    checkAt?: number;
    workspace?: string;
    workspaceRetryAt?: number;
    availability?: "unknown" | "setup";
    selector?: "pending" | "paused";
    announced?: true;
  };
  continuation?: boolean;
  freshReview?: "pending" | "used";
  // Only a verified interruption can queue one native review per run.
  nativeReview?: "pending" | "used";
  // Set with continuation when the conversation's delegation switch
  // withheld a proposal. Owned by the delegation module's continuation
  // direction; cleared when the next attempt's result is handled.
  withheldProposal?: true;
  answerId?: string;
  answerAt?: number;
  answerTo?: string;
  answerReceipt?: "received" | "rejected";
  // One owner across delegation, questions, quota waits and daemon restart.
  queuedTurns?: string[];
  // Bound to the worker launched for this attempt. Absent on older workers.
  externalWait?: import("../contracts/wait.ts").ArchitectWait;
  inputClosed?: string;
  // A stop after EOF is explicit. Its correction stays in the held queue
  // until this writer has settled, including across daemon restarts.
  closedStopAttempt?: string;
  stopForInput?: { attempt: string; input: string };
  // The user ended this attempt with its background work. The held turn
  // runs next once the worker confirms the exit. Older writers ignore it.
  closedEndAttempt?: string;
  endForInput?: { attempt: string; input: string };
  // The latest public reply of the open attempt. `posted` means that its
  // entry with the ID `readId` exists. Any other text is provisional.
  // `question` is the read ID of a question that is still open. Private.
  interimReply?: ReplyPreview & {
    attempt: string;
    posted?: true;
    question?: string;
  };
  // Private until settlement. Only addresses actually offered can be read.
  previewReads?: Record<string, boolean>;
  interruptAttempt?: string;
  interruptTimeline?: InterruptTimeline;
  watchInterrupt?: boolean;
  handoff?: {
    from: string;
    to: string;
    reason?: "quota" | "priority";
    session: string;
    attempt?: string;
    at: number;
  };
  parent?: string;
  child?: string;
  group?: import("../contracts/parallel.ts").Group;
  member?: import("../contracts/parallel.ts").Member;
  // A diagnostic only. Earlier receipts omit the decision.
  serialReason?: import("../contracts/parallel.ts").SerialReason;
  // Largest number of running workers on this parent observed at admission.
  workerPeak?: number;
  source?: import("../contracts/checkout.ts").Source;
  checkout?: import("../contracts/checkout.ts").Checkout;
  revisionProof?: string;
  review?: string;
  // One delayed review for this settled child, never an executor replay.
  reviewRetry?: {
    job: string;
    attempt: string;
    // Wall-clock milliseconds. Mark consumed with the next worker launch.
    after: number;
    workspace: string;
    used?: true;
  };
  reviewPlan?: "reassign" | "take_over";
  reviewStartedAt?: number;
  questionId?: string;
  form?: Form;
  category?: string;
  executor?: string;
  executorTarget?: ExecutorTarget;
  // The locally bounded task tier. Native effort stays on the target.
  complexity?: import("../contracts/executor.ts").Complexity;
  executorRoute?: RoutedAssignment;
  executorDecision?: ExecutorDecision;
  executorDeclines?: { platform: string; modelId: string }[];
  executorSession?: string;
  executorResume?: boolean;
  // The verified predecessor and the workspace as reviewed, before any wait.
  resumeFrom?: { job: string; attempt: string; workspace: string };
  executorBinding?: string;
  policy?: {
    instructions: string;
    // Original policy for native session identity when capture omitted
    // unavailable optional categories. Never pass it to the client.
    bindingInstructions?: string;
    targets: Record<string, string | RoutedAssignment>;
    required: boolean;
    supervision?: SupervisionPolicy;
    concurrency?: import("../contracts/parallel.ts").Limits;
  };
  // First check proposed at delegation, counted from the child's start.
  checkAfterMs?: number;
  // Daemon-owned inactivity checks for the current child attempt.
  supervision?: Supervision;
  // One explicit user request beside a live child, scoped to that attempt.
  direction?: {
    id: string;
    attempt: string;
    binding: string;
    question?: string;
    instruction: string;
  };
  // A user-approved recoverable stop, recorded before the worker is asked.
  interrupt?: {
    at: number;
    attempt: string;
    reason: string;
    actor: "user" | "architect";
    plan?: "reassign" | "take_over";
    inspection: string;
  };
  // Evidence about a delegated child that stopped without a report.
  interruption?: Interruption;
  // Failed predecessor of a remaining-work job. Grants no session access.
  recoveryOf?: string;
  // Consecutive unsuccessful children of this parent since the last report.
  recoveries?: number;
  history?: string[];
  delegationEvidence?: { report: string; workspace: string };
  repeatReview?: boolean;
  notify?: boolean;
  checked?: boolean;
  issue?:
    | "worker_lost"
    | "output_limit"
    | "generation_failed"
    | "launch_failed"
    | "timeout"
    | "process_alive"
    | "delivery_unknown"
    | "conflicting_reply"
    | "interrupted";
  id: string;
  subject: string;
  text: string;
  status:
    | "queued"
    | "running"
    | "waiting_quota"
    | "delegated"
    | "completed"
    | "cancelled"
    | "failed"
    | "waiting"
    | "uncertain";
  attempt?: string;
  started?: number;
  // Explicit limit for the latest architect attempt, in milliseconds.
  timeoutMs?: number;
  ended?: number;
  result?: string;
  // One masked line about a completed turn, for the lists of a client and
  // the fast model of the console. It belongs into no other model request.
  // Older versions omit it.
  conclusion?: string;
  progress?: string;
  activityAt?: number;
  // The worker of an uncertain run is lost, but its client still works.
  // Shown only. A resolution checks the processes again.
  clientAlive?: boolean;
  // Display summary of the current attempt's activity.
  activity?: RunActivity;
  usage?: unknown;
  cancel?: boolean;
  question?: string;
  discussion?: "clarify" | "supplement";
  answer?: string;
  session?: string;
};
// A null routing record marks a display-only reply. Legacy entries lack the field.
export type RoutingResult = { status: Run["status"]; summary?: string };
export type EntryKind = "assignment" | "job_result" | "status";
export type Entry = {
  architect?: string;
  pendingAnswer?: true;
  answerTo?: string;
  id?: string;
  kind?: EntryKind;
  routing?: RoutingResult | null;
  subject: string;
  role: string;
  commandIds?: string[];
  inputId?: string;
  text: string;
  run?: string;
  at: number;
};
// A correction can be recorded before the previous answer settles. Keep
// both the temporary and final answer beside its own question, without
// moving the console mirror or reordering unrelated transcript entries.
function orderedAnswers(entries: Entry[]) {
  const replies = new Map<string, Entry>();
  for (const e of entries) if (e.answerTo) replies.set(e.answerTo, e);
  if (!replies.size) return entries;
  const paired = new Map<Entry, Entry>();
  for (const q of entries) {
    const reply = q.id && replies.get(q.id);
    if (
      reply &&
      !q.answerTo &&
      q.subject === reply.subject &&
      q.run === reply.run
    )
      paired.set(q, reply);
  }
  const moved = new Set(paired.values());
  return entries.flatMap((e) => {
    const answer = paired.get(e);
    if (answer) return [e, answer];
    return moved.has(e) ? [] : [e];
  });
}
// The daemon can learn of a reply after it stored later messages of the same
// run: between two ticks, while it was down or only at settlement. Show the
// reply where it arrived. Stored rows keep their order, because the ledger
// and the console follow it with a cursor.
function orderedReplies(entries: Entry[]) {
  const rows: Entry[] = [];
  const latest = new Map<string, number>();
  for (const e of entries) {
    const last = (e.run && latest.get(e.run)) || 0;
    if (e.run) latest.set(e.run, Math.max(last, e.at));
    let to = rows.length;
    if (e.architect && e.at < last)
      for (let i = to; i--;) {
        if (rows[i].run !== e.run) continue;
        if (rows[i].at <= e.at) break;
        to = i;
      }
    rows.splice(to, 0, e);
  }
  return rows;
}
// The entry already shows a posted reply, so a client must not draw it as a
// preview too. The rest still tells that the turn continues after a reply.
function shownInterim(reply: Run["interimReply"]) {
  if (!reply) return reply;
  const { question, ...rest } = reply;
  if (!rest.posted) return rest;
  const { text, posted, ...address } = rest;
  return address;
}
// Normalize stored role labels on read without changing the original transcript.
export const earlierRoles: ReadonlyMap<string, string> = new Map([
  ["你", "You"],
  ["主台", "Console"],
  ["架构师", "Architect"],
  ["待核对", "Needs review"],
  ["未投递", "Not delivered"],
  ["执行结果", "Execution result"],
  ["委派执行", "Delegated task"],
  ["答复待核对", "Verify answer delivery"],
  ["轮换失败", "Rotation failed"],
  ["错误", "Error"],
]);
export class Store {
  db = new DatabaseSync(join(home, "state.sqlite"));
  private readonly turnHistoryStart: number;
  private readonly resting: RestingSubjects = new Map();
  private readonly concluded: Conclusions = new Map();
  private readonly undoing: (() => void)[] = [];
  constructor() {
    try {
      this.db.exec("PRAGMA busy_timeout=3000");
      this.checkVersion();
      this.db.exec("PRAGMA journal_mode=WAL");
      this.turnHistoryStart = this.tx(() => {
        const version = this.checkVersion();
        this.db.exec(`
 CREATE TABLE IF NOT EXISTS inputs(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS exchanges(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS owner(pid INTEGER, birth TEXT);
 CREATE TABLE IF NOT EXISTS subjects(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY, body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS entries(body TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,topic TEXT,entity TEXT,at INTEGER);
 CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,input TEXT,output TEXT);
`);
        const prev = this.db.prepare("SELECT * FROM owner").get();
        if (prev && identity(Number(prev.pid)) === prev.birth)
          throw Error("daemon already running");
        this.db.exec("DELETE FROM owner");
        this.db
          .prepare("INSERT INTO owner VALUES(?,?)")
          .run(process.pid, identity(process.pid)!);
        if (version < 2) {
          // The first schema used local profile names for a single native adapter.
          this.db.exec(`
       UPDATE subjects SET body=json_set(json_remove(body,'$.architect'),'$.adapter','claude') WHERE json_type(body,'$.adapter') IS NULL;
       UPDATE runs SET body=json_remove(body,'$.mode');
       UPDATE runs SET body=json_set(body,'$.questionId',id) WHERE json_extract(body,'$.status')='waiting';
       UPDATE runs SET body=json_set(body,'$.status','uncertain') WHERE json_extract(body,'$.status') IN ('queued','running','delegated');
       PRAGMA user_version=2;`);
        }
        if (version < 3)
          this.db.exec(`
          CREATE TABLE work(subject TEXT NOT NULL, position INTEGER NOT NULL,
            source TEXT NOT NULL, body TEXT NOT NULL,
            PRIMARY KEY(subject,position), UNIQUE(subject,source));
          PRAGMA user_version=3;`);
        if (version < 4)
          this.db.exec(`
        CREATE TABLE quota_state(adapter TEXT PRIMARY KEY, body TEXT NOT NULL);
        PRAGMA user_version=4;`);
        if (version < 5) migrateInbox(this);
        if (version < 6)
          this.db
            .exec(`CREATE TABLE IF NOT EXISTS local_cleanup(id TEXT PRIMARY KEY,body TEXT NOT NULL);
        PRAGMA user_version=6;`);
        if (version < 7)
          this.db
            .exec(`CREATE TABLE IF NOT EXISTS executor_state(id TEXT PRIMARY KEY, body TEXT NOT NULL);
        PRAGMA user_version=7;`);
        // Keep the first successful start across restarts and older writes.
        // A later attempt can replace the run summary. Index earlier evidence
        // without fetching private attempt bodies on each snapshot.
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS executor_scratch(
            attempt TEXT PRIMARY KEY, run TEXT NOT NULL, owner TEXT NOT NULL, identity TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS deleted_subjects(
            id TEXT PRIMARY KEY, at INTEGER NOT NULL, title TEXT);
          CREATE TABLE IF NOT EXISTS deletion_journal(
            kind TEXT NOT NULL, id TEXT NOT NULL, subject TEXT NOT NULL,
            body TEXT NOT NULL, PRIMARY KEY(kind,id));
          CREATE TABLE IF NOT EXISTS archive_check(
            id INTEGER PRIMARY KEY CHECK(id=1), at INTEGER NOT NULL,
            hold INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0);
          CREATE TABLE IF NOT EXISTS preferences(
            id TEXT PRIMARY KEY, body TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS turn_history(
            id INTEGER PRIMARY KEY CHECK(id=1), first_start INTEGER NOT NULL);
          CREATE INDEX IF NOT EXISTS attempt_activity ON attempts(json_extract(body,'$.run'))
            WHERE json_type(body,'$.activity')='object';`);
        // Settlement looks up every reply of a turn by its ID. A daemon from
        // before live replies can derive the same ID, but gives each notice a
        // source of its own. After a downgrade the trigger lets it replace the
        // notice of a running turn. The duplicate ID would block the settlement.
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS entry_id ON entries(json_extract(body,'$.id'));
          CREATE INDEX IF NOT EXISTS topic_subject ON entries(json_extract(body,'$.subject'));
          CREATE TRIGGER IF NOT EXISTS reply_notice BEFORE INSERT ON inbox
            WHEN NEW.id LIKE 'preview-%' BEGIN DELETE FROM inbox WHERE id=NEW.id; END;`);
        this.db
          .prepare(
            "INSERT INTO turn_history VALUES(1,?) ON CONFLICT(id) DO NOTHING",
          )
          .run(Date.now());
        expireTitles(this);
        return Number(
          this.db
            .prepare("SELECT first_start FROM turn_history WHERE id=1")
            .get()!.first_start,
        );
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  private checkVersion() {
    const version = Number(
      this.db.prepare("PRAGMA user_version").get()?.user_version,
    );
    if (version > supportedSchema) throw Error("Database created by a newer version");
    return version;
  }
  // Old writers can strand siblings or release a dependent job early.
  // A schema 11 writer can launch a verification job as an ordinary edit,
  // lose the restriction on revision and accept a changed checkout.
  protectBatch(verificationOnly = false) {
    if (!this.db.isTransaction)
      throw Error("Batch must be recorded atomically");
    const version = this.checkVersion();
    if (verificationOnly && version < 12)
      this.db.exec("PRAGMA user_version=12");
    else if (version < 11) this.db.exec("PRAGMA user_version=11");
  }
  // Older writers cannot retire a pending decision or enforce a takeover.
  protectDirection() {
    if (!this.db.isTransaction)
      throw Error("Direction must be recorded atomically");
    if (this.checkVersion() < 10) this.db.exec("PRAGMA user_version=10");
  }
  // Writers through schema 7 cannot drain held turns or interpret an interrupted receipt.
  protectDelivery(discussion = false) {
    if (!this.db.isTransaction)
      throw Error("Delivery must be recorded atomically");
    // Earlier writers would deliver a discussion as an ordinary answer.
    if (discussion && this.checkVersion() < 9)
      this.db.exec("PRAGMA user_version=9");
    else if (this.checkVersion() < 8) this.db.exec("PRAGMA user_version=8");
  }
  tx<T>(f: () => T): T {
    const nested = this.db.isTransaction;
    const before = nested ? this.undoing.length : 0;
    this.db.exec(nested ? "SAVEPOINT inner_tx" : "BEGIN IMMEDIATE");
    try {
      const v = f();
      this.db.exec(nested ? "RELEASE inner_tx" : "COMMIT");
      if (!nested) this.undoing.length = 0;
      return v;
    } catch (e) {
      this.db.exec(
        nested ? "ROLLBACK TO inner_tx; RELEASE inner_tx" : "ROLLBACK",
      );
      for (const step of this.undoing.splice(before).reverse())
        try {
          step();
        } catch {
          // The original error says more.
        }
      throw e;
    }
  }
  // Take back a change outside the database if the current transaction, or
  // one around it, fails later. A daemon that dies in between leaves it.
  undo(step: () => void) {
    if (!this.db.isTransaction) throw Error("Nothing to undo");
    this.undoing.push(step);
  }
  once(key: string, input: string, f: () => unknown) {
    if (!key || key.length > 256) throw Error("invalid requestId");
    return this.tx(() => {
      const prev = this.db
        .prepare("SELECT * FROM receipts WHERE id=?")
        .get(key);
      if (prev) {
        if (prev.input !== input) throw Error("requestId conflict");
        return JSON.parse(String(prev.output));
      }
      const out = f();
      this.db
        .prepare("INSERT INTO receipts VALUES(?,?,?)")
        .run(key, input, JSON.stringify(out));
      return out;
    });
  }
  // What a recorded command returned. Nothing for an unknown ID, and nothing
  // for a command whose conversation was deleted.
  receipt(key: string): unknown {
    const row = this.db
      .prepare("SELECT output FROM receipts WHERE id=?")
      .get(key);
    if (row?.output) return JSON.parse(String(row.output));
  }
  event(topic: string, entity: string) {
    this.db
      .prepare("INSERT INTO events(topic,entity,at) VALUES(?,?,?)")
      .run(topic, entity, Date.now());
  }
  events(seq: number) {
    return this.db
      .prepare("SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT 200")
      .all(seq);
  }
  seq() {
    return Number(
      this.db.prepare("SELECT max(seq) AS seq FROM events").get()?.seq || 0,
    );
  }
  put<T extends { id: string }>(
    table:
      "subjects" | "runs" | "attempts" | "exchanges" | "inputs" | "sessions",
    item: T,
  ) {
    this.db
      .prepare(
        "INSERT INTO " +
          table +
          " VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      )
      .run(item.id, JSON.stringify(item));
  }
  get<T>(
    table:
      | "inbox"
      | "subjects"
      | "runs"
      | "attempts"
      | "exchanges"
      | "inputs"
      | "sessions",
    key: string,
  ): T {
    const row = this.db
      .prepare("SELECT body FROM " + table + " WHERE id=?")
      .get(key);
    if (!row) throw Error("unknown " + table);
    return JSON.parse(String(row.body));
  }
  subject(key: string) {
    return this.get<Subject>("subjects", key);
  }
  managed(key: string) {
    const s = this.subject(key);
    if (s.removing) throw Error("Conversation deletion is in progress.");
    if (s.detached) throw hidden(s);
    return s;
  }
  run(key: string) {
    return this.get<Run>("runs", key);
  }
  all<T>(
    table:
      | "inbox"
      | "subjects"
      | "runs"
      | "entries"
      | "exchanges"
      | "inputs"
      | "sessions",
    active = false,
  ): T[] {
    const where = active
      ? " WHERE json_extract(body,'$.status') IN ('running','waiting','waiting_quota','queued','uncertain','delegated')"
      : "";
    return this.db
      .prepare("SELECT body FROM " + table + where + " ORDER BY rowid")
      .all()
      .map((r) => {
        const item = JSON.parse(String(r.body));
        if (table === "entries" && earlierRoles.has(item.role)) {
          // Background notices on the console use a user-supplied title.
          if (
            item.subject !== "main" ||
            this.db
              .prepare("SELECT 1 FROM exchanges WHERE id=?")
              .get(item.run ?? null)
          )
            item.role = earlierRoles.get(item.role);
        }
        return item;
      });
  }
  pendingExchanges(): Exchange[] {
    return this.db
      .prepare(
        "SELECT body FROM exchanges WHERE json_extract(body,'$.status')<>'done' ORDER BY rowid",
      )
      .all()
      .map((r) => JSON.parse(String(r.body)));
  }
  active() {
    return this.all<Run>("runs", true);
  }
  entry(
    subject: string,
    author:
      | string
      | (Pick<Entry, "role" | "kind" | "architect" | "answerTo"> & {
          at?: number;
        }),
    text: string,
    run?: string,
    inputId?: string,
    commandIds?: string[],
    routing?: RoutingResult | null,
    messageId: string = id(),
  ) {
    const { role, kind, architect, answerTo, at } =
      typeof author === "string" ? { role: author } : author;
    this.db.prepare("INSERT INTO entries VALUES(?)").run(
      JSON.stringify({
        id: messageId,
        architect,
        answerTo,
        kind,
        subject,
        role,
        text,
        run,
        inputId,
        commandIds,
        routing,
        at: at ?? Date.now(),
      }),
    );
    this.event("message", subject);
    return messageId;
  }
  answerEntry(
    r: Run,
    role: "You" | "Not delivered" | "Verify answer delivery",
    commandId?: string,
  ) {
    if (!r.answer) return;
    this.entry(
      r.subject,
      { role, answerTo: r.answerTo, at: r.answerAt },
      r.answer,
      r.id,
      undefined,
      commandId ? [commandId] : undefined,
      undefined,
      r.answerId,
    );
    r.answer =
      r.answerId =
      r.answerAt =
      r.answerReceipt =
      r.answerTo =
        undefined;
  }
  private attention(includeMuted: boolean) {
    const quiet = new Map<string, Notice>();
    const notices: Notice[] = [];
    const rows = this.db
      .prepare(
        `SELECT i.body FROM inbox i
      LEFT JOIN subjects s ON json_extract(i.body,'$.subject')=s.id
      WHERE json_extract(s.body,'$.detached') IS NOT 1
        AND (? OR json_type(i.body,'$.muted') IS NOT 'true') ORDER BY i.rowid`,
      )
      .all(Number(includeMuted));
    for (const row of rows) {
      const item = JSON.parse(String(row.body)) as Notice;
      if (item.muted !== true) delete item.muted;
      const attempt = quietAttempt(item);
      if (attempt) quiet.set(attempt, item);
      else notices.push(item);
    }
    return { notices, quiet };
  }
  pendingNotices(includeMuted = false) {
    return this.attention(includeMuted).notices;
  }
  // What clients list as the archive.
  archived(subjects = this.all<Subject>("subjects")) {
    return archivedSubjects(
      this,
      subjects.filter((s) => s.detached),
      this.resting,
    );
  }
  snapshot(
    canDirect?: (child: Run) => boolean,
    slotWait?: ReadonlyMap<string, "account" | "capacity">,
    limits?: import("../contracts/parallel.ts").Limits,
  ) {
    // First, so that nothing committed during the reads below is claimed. A
    // client that has this number does not ask again.
    const throughSeq = this.seq();
    const allSubjects = this.all<Subject>("subjects");
    const detached = new Set(
      allSubjects.filter((s) => s.detached).map((s) => s.id),
    );
    const subjects = allSubjects.filter((s) => !s.detached);
    const owners = new Map(subjects.map((s) => [s.id, s]));
    const allRuns = this.all<Run>("runs");
    const runs = allRuns.filter((r) => !detached.has(r.subject));
    const working = new Set(
      runs.filter((r) => r.status === "running").map((r) => r.subject),
    );
    const active = subjects.filter((s) => working.has(s.id));
    // Repair only completed architect output in this snapshot. Preserve the
    // original records, user input, child reports and routing history.
    const reports = new Map<
      string,
      { raw: string; result: string; architect: string; subject: string }
    >();
    for (const r of runs) {
      if (r.parent || !r.architect || r.status !== "completed" || !r.result)
        continue;
      const result = historicalReport(r.result);
      if (!result) continue;
      reports.set(r.id, {
        raw: r.result,
        result,
        architect: r.architect,
        subject: r.subject,
      });
      r.result = result;
    }
    const hidden = new Set(
      allRuns.filter((r) => detached.has(r.subject)).map((r) => r.id),
    );
    const titles = new Map(subjects.map((s) => [s.id, s.title]));
    const labels = new Map(runs.map((r) => [r.id, titles.get(r.subject)]));
    const writers = runs.flatMap((r) => {
      const owner = owners.get(r.subject);
      return owner && (r.status === "running" || r.status === "uncertain")
        ? [claim(owner, r)]
        : [];
    });
    const childRuns = new Map(
      runs.filter((r) => r.parent).map((r) => [r.id, r]),
    );
    const { views, resourceHolders } = delegationViews(runs, limits);
    const assigned = new Set<string>();
    const recorded = this.db.prepare(
      "SELECT 1 FROM attempts WHERE json_extract(body,'$.run')=? AND json_type(body,'$.activity')='object' LIMIT 1",
    );
    const inputs = this.all<NativeInput>("inputs").filter(
      (i) => !detached.has(i.subject),
    );
    const pending: Entry[] = [];
    const held = new Map(
      inputs.filter((i) => i.status === "held").map((i) => [i.id, i]),
    );
    for (const r of runs) {
      // Pending text stays out of history and model context. The permanent
      // entry takes its identity when the answer settles or the turn starts.
      if (r.answer && r.answerId) {
        const role =
          r.answerReceipt === "rejected"
            ? "Not delivered"
            : r.status === "uncertain" && !r.answerReceipt
              ? "Verify answer delivery"
              : "You";
        pending.push({
          id: r.answerId,
          subject: r.subject,
          run: r.id,
          inputId: r.answerId,
          answerTo: r.answerTo,
          text: r.answer,
          role,
          at: r.answerAt ?? r.activityAt ?? r.started ?? 0,
          pendingAnswer: role === "You" && !r.answerReceipt ? true : undefined,
        });
      }
      for (const key of r.queuedTurns ?? []) {
        const input = held.get(key);
        if (input?.subject === r.subject)
          pending.push({
            id: input.id,
            inputId: input.id,
            subject: r.subject,
            run: r.id,
            role: "You",
            text: input.text,
            at: input.at ?? 0,
          });
      }
    }
    const entries = this.all<Entry>("entries");
    const lastAt = lastMessages(entries, inputs, runs);
    const lastText = conclusions(runs, this.concluded);
    const { notices, quiet } = this.attention(true);
    const discussions = new Set(
      notices
        .filter(
          (i) =>
            i.kind === "question" &&
            i.subject !== "main" &&
            !i.source.startsWith("architect-wait:") &&
            !i.source.startsWith("inspection:") &&
            !i.source.startsWith("direction:") &&
            (!i.form || i.form.custom),
        )
        .map((i) => i.id),
    );
    return {
      throughSeq,
      features: {
        inbox: ["ignore", "restore"],
        send: ["queue", "interrupt"],
        jobs: ["amend", "redirect", "cancel"],
        subjects: ["configure", "delete", "archive", "restore", "rename"],
        environment: ["checks", "requiresConsole"],
        live: ["turns"],
        preferences: ["usage"],
        projects: ["general", "directories"],
      },
      preferences: preferences(this),
      deleted: recentDeletions(this),
      archived: this.archived(allSubjects),
      inbox: notices.map(({ action, ...item }) => {
        const report = reports.get(item.source);
        if (
          report &&
          item.kind === "unread" &&
          item.subject === report.subject &&
          item.text === report.raw.slice(0, 320)
        )
          item.text = report.result.slice(0, 320);
        const target =
          action?.type === "send"
            ? action.target
            : action?.type === "reply"
              ? action.entry
              : item.id;
        return discussions.has(target) ? { ...item, replyOptions: true } : item;
      }),
      exchanges: this.all<Exchange>("exchanges")
        .filter((x) => !x.deleted || x.text)
        .map(({ job, deleted, archived, ...x }) => {
          if (x.subject && detached.has(x.subject)) {
            delete x.subject;
            delete x.run;
            delete x.inputId;
          }
          if (x.candidates)
            x.candidates = x.candidates.filter((id) => owners.has(id));
          return x;
        }),
      // Report the delegation switch only when it is effectively off.
      subjects: subjects.map(({ titleTurns, ...s }) => ({
        ...s,
        titleIcon: isSubjectIcon(s.titleIcon) ? s.titleIcon : undefined,
        appearance: visibleAppearance(s.appearance),
        delegation: s.delegation === "off" ? s.delegation : undefined,
        general: s.general === true ? s.general : undefined,
        last: lastAt.has(s.id)
          ? { at: lastAt.get(s.id)!, text: lastText.get(s.id)?.text }
          : undefined,
        workspacePeers: otherSessions(s, active) || undefined,
      })),
      inputs,
      runs: runs.map(
        ({
          policy,
          workerPeak,
          history,
          delegationEvidence,
          repeatReview,
          freshReview,
          nativeReview,
          withheldProposal,
          reviewRetry,
          queuedTurns,
          answerReceipt,
          inputClosed,
          closedStopAttempt,
          stopForInput,
          closedEndAttempt,
          endForInput,
          interruptAttempt,
          watchInterrupt,
          previewReads,
          direction,
          supervision,
          interrupt,
          interruption,
          resumeFrom,
          source,
          checkout,
          revisionProof,
          conclusion,
          ...fields
        }) => {
          // Coordination handles and continuation proofs stay in the store.
          // Generic Ctrl+X is safe only when there is one possible target.
          const candidates = fields.group?.jobs
            .map((id) => childRuns.get(id))
            .filter((j) => j?.status === "running");
          const child = candidates
            ? candidates.length === 1
              ? candidates[0]
              : undefined
            : fields.child
              ? childRuns.get(fields.child)
              : undefined;
          const warning =
            !fields.parent &&
            fields.attempt &&
            fields.status === "running" &&
            !fields.cancel &&
            fields.ended === undefined
              ? quiet.get(fields.attempt)
              : undefined;
          const run = {
            ...fields,
            interimReply: shownInterim(fields.interimReply),
            quietReview:
              warning && warning.subject === fields.subject
                ? {
                    id: warning.id,
                    subject: warning.subject,
                    attempt: fields.attempt,
                    text: warning.text,
                    at: warning.at,
                  }
                : undefined,
            ...delegationState(fields, views.get(fields.id), owners.get(fields.subject)?.delegation === "off"),
            parallel: views.get(fields.id),
            resourceHolders: resourceHolders(fields),
            slotWait:
              fields.parent &&
              !fields.member &&
              (fields.status === "queued" || fields.status === "waiting_quota")
                ? slotWait?.get(fields.id)
                : undefined,
            dependencies: fields.member?.after.map((job) => ({
              id: job,
              name: childRuns.get(job)?.member?.name,
              accepted:
                childRuns.get(job)?.member?.review === "accepted" ||
                childRuns.get(job)?.member?.completedByArchitect === true,
            })),
            canAmend:
              fields.member &&
              !fields.cancel &&
              fields.status === "queued" &&
              !fields.attempt &&
              !fields.executorDeclines?.length &&
              !fields.quotaWait
                ? true
                : undefined,
            isolation: checkout && {
              branch: checkout.branch,
              base: checkout.base,
              accepted: checkout.accepted,
              state: checkout.state,
            },
            directing: direction
              ? direction.question
                ? "question"
                : "deciding"
              : undefined,
            canDirectJob:
              fields.member && canDirect?.(fields) ? true : undefined,
            directionTarget:
              fields.status === "delegated" &&
              !fields.cancel &&
              child &&
              child.parent === fields.id &&
              child.subject === fields.subject &&
              canDirect?.(child)
                ? { job: child.id, attempt: child.attempt }
                : undefined,
            earlierVersion:
              fields.started !== undefined &&
              Number.isSafeInteger(fields.started) &&
              fields.started > 0 &&
              fields.started < this.turnHistoryStart &&
              !fields.activity &&
              !supervision &&
              !recorded.get(fields.id)
                ? true
                : undefined,
            queueAfterReview: queueAfterReview(fields) || undefined,
            inputClosed:
              inputClosed &&
              inputClosed === fields.attempt &&
              fields.status === "running"
                ? true
                : undefined,
            canStopAndSend:
              fields.attempt &&
              inputClosed === fields.attempt &&
              closedStopAttempt === fields.attempt &&
              fields.status === "running" &&
              !stopForInput &&
              !endForInput &&
              !fields.cancel
                ? true
                : undefined,
            canEndAndSend:
              fields.attempt &&
              inputClosed === fields.attempt &&
              closedEndAttempt === fields.attempt &&
              fields.status === "running" &&
              !stopForInput &&
              !endForInput &&
              !fields.cancel
                ? true
                : undefined,
            endingForInput:
              fields.attempt &&
              endForInput?.attempt === fields.attempt &&
              fields.status === "running" &&
              !fields.cancel
                ? true
                : undefined,
            stoppingForInput:
              fields.attempt &&
              stopForInput?.attempt === fields.attempt &&
              fields.status === "running" &&
              !fields.cancel
                ? true
                : undefined,
            canInterrupt:
              inputClosed !== fields.attempt &&
              interruptAttempt &&
              fields.attempt === interruptAttempt &&
              !fields.interruptTimeline?.preview &&
              fields.status === "running" &&
              !fields.parent &&
              !fields.cancel
                ? true
                : undefined,
            supervision: supervision && {
              v: supervision.v,
              attempt: supervision.attempt,
              startedAt: supervision.startedAt,
              idleMs: supervision.idleMs,
              excessMs: supervision.excessMs,
              quietThreshold: quietThreshold(supervision),
              hardLimitMs: supervision.hardLimitMs,
              lastProgressAt: supervision.lastProgressAt,
              progressSeq: supervision.progressSeq,
              plannedAt: supervision.plannedAt,
              deferredAt: supervision.deferredAt,
              checkAt: supervision.checkAt,
              checkReason: supervision.checkReason,
              paused: supervision.paused,
              reason: supervision.reason,
              last: supervision.last,
              unavailable: supervision.unavailable,
              inspection: supervision.inspection && {
                claimedAt: supervision.inspection.claimedAt,
              },
              pending: supervision.pending && {
                kind: supervision.pending.question
                  ? "question"
                  : "confirmation",
              },
            },
            interrupt: interrupt && {
              actor: interrupt.actor,
              plan: interrupt.plan,
              attempt: interrupt.attempt,
              at: interrupt.at,
              reason: interrupt.reason,
            },
            interruption: interruption && {
              cause: interruption.cause,
              recovery: interruption.recovery,
              established: interruption.established,
              operations: interruption.operations,
              unknownEffects: interruption.unknownEffects,
              eligible: interruption.eligible,
            },
            resumeFrom: resumeFrom && { job: resumeFrom.job },
          };
          if (run.status !== "queued") return run;
          const owner = owners.get(run.subject);
          if (!owner) return run;
          const candidate = claim(owner, { ...fields, source, checkout });
          const blockers = writers.flatMap((writer) => {
            const reason = conflict(writer, candidate);
            return reason ? [{ id: writer.id, reason }] : [];
          });
          return {
            ...run,
            blockedBy: blockers.map((w) => w.id),
            blockedReason:
              blockers.find((w) => w.reason === "uncertain")?.reason ??
              blockers[0]?.reason,
          };
        },
      ),
      entries: orderedReplies(
        orderedAnswers(entries.concat(pending)),
      )
        .filter((e) =>
          e.subject === "main"
            ? !e.run || !hidden.has(e.run)
            : !detached.has(e.subject),
        )
        .map((e) => {
          const report = e.run && reports.get(e.run);
          if (
            report &&
            !e.kind &&
            !e.inputId &&
            e.architect === report.architect &&
            (e.subject === report.subject || e.subject === "main") &&
            e.text === report.raw
          )
            e.text = report.result;
          if (e.subject === "main" && e.run && labels.get(e.run) !== undefined)
            e.role = labels.get(e.run)!;
          // A historical label is meaningful only in the child's own
          // transcript and with the matching stored assignment or outcome.
          if (!e.kind && e.subject !== "main" && !e.inputId && e.run) {
            const child = childRuns.get(e.run);
            if (child?.subject === e.subject) {
              if (
                e.role === "Delegated task" &&
                !assigned.has(child.id) &&
                e.text === child.text
              ) {
                assigned.add(child.id);
                e.kind = "assignment";
              } else if (
                e.role === "Execution result" &&
                child.result !== undefined &&
                e.text === child.result &&
                (child.status === "completed" ||
                  child.status === "failed" ||
                  child.status === "cancelled" ||
                  child.status === "uncertain")
              ) {
                e.kind = "job_result";
              }
            }
          }
          return e;
        }),
      events: this.db
        .prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 30")
        .all(),
    };
  }
  create(s: Subject) {
    this.put("subjects", s);
    this.event("subject.created", s.id);
  }
  enqueue(
    s: Subject,
    text: string,
    notify = false,
    held?: { messageId: string; rest?: string[] },
  ) {
    const r: Run = {
      id: id(),
      subject: s.id,
      architect: s.adapter,
      queuedTurns: held?.rest,
      text,
      notify,
      status: "queued",
    };
    this.put("runs", r);
    this.entry(
      s.id,
      "You",
      text,
      r.id,
      held?.messageId,
      undefined,
      undefined,
      held?.messageId,
    );
    this.event("run.queued", r.id);
    return { subjectId: s.id, runId: r.id };
  }
}
