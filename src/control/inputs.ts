import { correction } from "../modules/sessions/work.ts";
import { postReply } from "../modules/sessions/replies.ts";
import { Architects } from "../modules/architects/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { home, id } from "../core/config.ts";
import {
  notifyReply,
  offerPreview,
  previewKey,
  retireReply,
} from "../core/inbox.ts";
import { parseQuestion } from "../contracts/question.ts";
import type { Outcome } from "../contracts/architect.ts";
import {
  queueAfterReview,
  type Store,
  type Run,
  type NativeInput,
  type InterruptTimeline,
  type ReplyPreview,
} from "../core/db.ts";

export function base(r: Run) {
  if (!r.attempt || !/^[\w-]+$/.test(r.attempt))
    throw Error("Invalid run handle");
  return join(home, "workers", r.attempt);
}
export function read<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

function change(
  db: Store,
  input: NativeInput,
  status: NativeInput["status"],
  reason?: string,
) {
  if (status === input.status) return;
  db.put("inputs", { ...input, status, reason });
  correction(db, { ...input, status });
  db.event("input." + status, input.id);
  if (status === "unknown" || status === "rejected") {
    db.entry(
      input.subject,
      status === "unknown" ? "Needs review" : "Not delivered",
      reason!,
      input.run,
      input.id,
    );
    if (db.run(input.run).notify)
      db.entry(
        "main",
        db.subject(input.subject).title,
        reason!,
        input.run,
        input.id,
      );
  }
}

// Preserve submission order even if the socket appears between two sends.
// The worker closes each connection after parsing its single command.
const writes = new WeakMap<Store, Map<string, NativeInput[]>>();
function schedule(db: Store, input: NativeInput) {
  const queues = writes.get(db) ?? new Map<string, NativeInput[]>();
  writes.set(db, queues);
  const key = input.attempt!;
  const queue = queues.get(key) ?? [];
  queues.set(key, queue);
  if (queue.push(input) === 1) setImmediate(next);
  function next() {
    const pending = queue[0];
    if (!pending || !db.db.isOpen) {
      queues.delete(key);
      return;
    }
    send(db, pending, undefined, () => {
      queue.shift();
      if (queue.length) setImmediate(next);
      else queues.delete(key);
    });
  }
}

// Never retry a write. A connection can race worker startup before any bytes
// have been sent. A busy machine takes long to start a worker, so the deadline
// for its channel counts from when its client runs. A turn that ends before
// that is no longer current.
function send(
  db: Store,
  input: NativeInput,
  deadline: number | undefined,
  done: () => void,
) {
  function writable() {
    if (!db.db.isOpen) return false;
    const stored = db.db
      .prepare("SELECT body FROM inputs WHERE id=?")
      .get(input.id);
    return stored && JSON.parse(String(stored.body)).status === "sending";
  }
  function current() {
    const r = db.run(input.run);
    return r.status === "running" && r.attempt === input.attempt && !r.cancel;
  }
  function fail(unknown: boolean) {
    if (writable())
      db.tx(() =>
        change(
          db,
          input,
          unknown ? "unknown" : "rejected",
          unknown
            ? "Connection lost after sending. Check the original session."
            : "Native input channel unavailable. Message not delivered.",
        ),
      );
  }
  if (!writable()) return done();
  if (!current()) {
    fail(false);
    return done();
  }
  let sent = false,
    retry = false;
  const path = base(db.run(input.run));
  const sock = createConnection(path + ".sock");
  sock.setTimeout(2000, () => sock.destroy(Error("Input channel stalled")));
  sock.on("connect", () => {
    if (!writable() || !current()) {
      fail(false);
      sock.destroy();
      return;
    }
    sent = true;
    sock.end(
      JSON.stringify({
        commandId: input.id,
        prompt: input.text,
        mode: input.mode === "interrupt" ? input.mode : undefined,
      }) + "\n",
    );
  });
  sock.on("error", (e: NodeJS.ErrnoException) => {
    if (existsSync(path + ".pid")) deadline ??= Date.now() + 1500;
    retry = !sent && e.code === "ENOENT" && Date.now() < (deadline ?? Infinity);
    if (!retry) fail(sent);
  });
  sock.on("close", () => {
    if (retry) setTimeout(() => send(db, input, deadline, done), 30).unref();
    else done();
  });
}

function closed(r: Run) {
  if (!r.attempt || r.parent || r.status !== "running") return false;
  if (r.inputClosed === r.attempt) return true;
  const path = base(r);
  if (existsSync(path + ".closed")) return read(path + ".closed") === r.attempt;
  // Pre-marker workers remove their socket after the final receipt.
  return (
    r.interruptAttempt === r.attempt &&
    !existsSync(path + ".sock") &&
    read<Record<string, string>>(path + ".inputs")?.[r.attempt] === "completed"
  );
}

// Both kinds of stop need the same writer: a top-level turn with closed input
// and nothing staged, still owned by the conversation's current session.
function closedWriter(db: Store, r: Run) {
  if (
    !r.attempt ||
    r.inputClosed !== r.attempt ||
    r.status !== "running" ||
    r.parent ||
    r.group ||
    r.cancel ||
    r.discussion ||
    r.direction ||
    r.interrupt ||
    r.handoffPending ||
    !r.session
  )
    return false;
  const path = base(r);
  if (
    existsSync(path + ".done") ||
    existsSync(path + ".sock") ||
    existsSync(path + ".delegate") ||
    existsSync(path + ".delegate.declined")
  )
    return false;
  const owner = db.get<{
    run?: string;
    generation?: string;
    nativeSession?: string;
  }>("attempts", r.attempt);
  const subject = db.subject(r.subject);
  return (
    !!owner.generation &&
    owner.generation === subject.generation &&
    owner.run === r.id &&
    (owner.nativeSession ?? subject.session) === r.session
  );
}

// A completed input can have produced a question. Only the owning worker
// can distinguish an ordinary reply from a decision before publishing .done.
export function stoppable(db: Store, r: Run) {
  if (r.interruptAttempt !== r.attempt || !closedWriter(db, r)) return false;
  const path = base(r);
  if (
    read(path + ".closed") !== r.attempt ||
    read(path + ".stoppable") !== r.attempt
  )
    return false;
  const states = read<Record<string, string>>(path + ".inputs");
  return (
    !!states &&
    ["completed", "interrupted"].includes(states[r.attempt!]) &&
    Object.values(states).includes("completed") &&
    !Object.values(states).some(
      (s) => !["completed", "interrupted", "rejected"].includes(s),
    ) &&
    !db.db
      .prepare(
        "SELECT 1 FROM inputs WHERE json_extract(body,'$.attempt')=? AND json_extract(body,'$.status') NOT IN ('completed','interrupted','rejected') LIMIT 1",
      )
      .get(r.attempt!)
  );
}

// Ending an attempt is the user's explicit cancellation of its remaining
// work. It needs neither the stop proof nor completed input receipts.
export function endable(db: Store, r: Run) {
  return (
    !r.stopForInput &&
    r.endForInput?.attempt !== r.attempt &&
    closedWriter(db, r)
  );
}

export function append(
  db: Store,
  r: Run,
  text: string,
  notify: boolean,
  catalog = new Architects(),
  mode: "step" | "queue" | "interrupt" | "stopAndSend" | "endAndSend" = "step",
) {
  const capabilities = catalog.get(db.subject(r.subject).adapter).capabilities;
  const running = r.status === "running" && r.attempt && !r.cancel && !r.parent;
  const deferred = queueAfterReview(r);
  if (mode !== "step") {
    if ((!running && !(mode === "queue" && deferred)) || notify)
      throw Error("Send mode requires a running project");
    if (
      mode === "interrupt" &&
      (r.interruptAttempt !== r.attempt ||
        !capabilities.interrupt ||
        !capabilities.liveAppend)
    )
      throw Error("This client cannot interrupt the current step");
  }
  const stop = mode === "stopAndSend";
  if (
    stop &&
    (r.stopForInput || r.closedStopAttempt !== r.attempt || !stoppable(db, r))
  )
    throw Error(
      "Stop and send unavailable. Check the current turn before sending.",
    );
  const end = mode === "endAndSend";
  if (end) {
    if (!endable(db, r))
      throw Error(
        "End turn and send unavailable. Check the current turn before sending.",
      );
    // Without text the oldest held turn goes next. Never invent a message.
    const input = r.queuedTurns?.[0];
    if (!text) {
      if (!input) throw Error("Enter a message");
      db.protectDelivery();
      endFor(db, r, input);
      return {
        runId: r.id,
        subjectId: r.subject,
        inputId: input,
        delivery: "held" as const,
      };
    }
  }
  if (deferred || mode === "stopAndSend" || mode === "endAndSend")
    mode = "queue";
  if (mode !== "queue" && (r.interruptTimeline?.preview || closed(r)))
    throw Error("Client is finishing. Queue the message for the next turn.");
  if (mode !== "step") db.protectDelivery();
  if (mode === "interrupt" && !r.watchInterrupt) {
    r.watchInterrupt = true;
    db.put("runs", r);
  }
  const input: NativeInput = {
    id: id(),
    subject: r.subject,
    run: r.id,
    text,
    mode,
    actor: "user",
    ...(notify && mode === "queue" ? { notify: true as const } : {}),
    at: Date.now(),
    attempt: mode === "queue" ? undefined : r.attempt,
    status: mode === "queue" ? "held" : "sending",
  };
  db.put("inputs", input);
  const result = { runId: r.id, subjectId: r.subject, inputId: input.id };
  if (mode === "queue") {
    if (stop) {
      r.stopForInput = { attempt: r.attempt!, input: input.id };
      r.closedStopAttempt = undefined;
      (r.queuedTurns ??= []).unshift(input.id);
    } else if (end) {
      (r.queuedTurns ??= []).unshift(input.id);
      endFor(db, r, input.id);
    } else (r.queuedTurns ??= []).push(input.id);
    db.put("runs", r);
    db.event("input.held", input.id);
    return { ...result, delivery: "held" as const };
  }
  if (notify) {
    r.notify = true;
    db.put("runs", r);
  }
  correction(db, input);
  db.entry(r.subject, "You", text, r.id, input.id);
  const live = running && capabilities.liveAppend;
  if (!live)
    change(
      db,
      input,
      "rejected",
      "Session cannot receive input. Message not delivered.",
    );
  else schedule(db, input);
  return {
    ...result,
    delivery: live ? ("sending" as const) : ("rejected" as const),
  };
}

// Record the intent with the held turn, before the worker is asked to exit.
function endFor(db: Store, r: Run, input: string) {
  r.endForInput = { attempt: r.attempt!, input };
  r.closedEndAttempt = r.closedStopAttempt = undefined;
  db.put("runs", r);
  db.event("run.closed_stop", r.id);
}

// A worker reports an honoured cancellation as an error, not as a decision.
// Older ones return the raw question as their result, later ones withhold
// it. Restore the first form. The second leaves a reply without its text.
export function endedReply(out: Outcome) {
  if (!out.result)
    return out.commandIds?.length || out.replies?.length ? "withheld" : "none";
  let prompt;
  try {
    prompt = parseQuestion(JSON.parse(out.result));
  } catch {
    return "report";
  }
  if (!prompt) return "report";
  if (out.replies?.at(-1)?.text === out.result) out.replies.pop();
  Object.assign(out, prompt, { result: prompt.question, error: undefined });
  return "question";
}

// Called inside the run transition. Held text must never reach a packet,
// native socket or work history before its own turn becomes eligible.
export function settleQueue(db: Store, r: Run) {
  if (r.parent || !r.queuedTurns?.length) return;
  const [first, ...rest] = r.queuedTurns;
  const approved = r.stopForInput ?? r.endForInput;
  const stopped =
    r.status === "cancelled" &&
    !r.cancel &&
    r.issue === "interrupted" &&
    approved?.input === first &&
    approved.attempt === r.attempt;
  const cancel = r.cancel || (r.status === "cancelled" && !stopped);
  if (!cancel && !stopped && r.status !== "completed" && r.status !== "failed")
    return;
  r.stopForInput = r.endForInput = undefined;
  r.queuedTurns = undefined;
  for (const key of cancel ? [first, ...rest] : [first]) {
    const input = db.get<NativeInput>("inputs", key);
    if (
      input.status !== "held" ||
      input.mode !== "queue" ||
      input.subject !== r.subject
    )
      throw Error("Held turn changed");
    if (cancel) {
      input.status = "rejected";
      input.reason = "Run cancelled before this turn started";
      db.entry(
        r.subject,
        { role: "Not delivered", kind: "status" },
        input.text,
        r.id,
        input.id,
        undefined,
        undefined,
        input.id,
      );
    } else {
      const next = db.enqueue(
        db.managed(r.subject),
        input.text,
        input.notify === true,
        {
          messageId: input.id,
          rest: rest.length ? rest : undefined,
        },
      );
      input.status = "released";
      input.run = next.runId;
    }
    db.put("inputs", input);
    db.event("input." + input.status, input.id);
  }
  db.put("runs", r);
}

export function reconcile(db: Store, r: Run, ended: boolean, lost = false) {
  const pending = db.db
    .prepare(
      "SELECT body FROM inputs WHERE json_extract(body,'$.attempt')=? AND json_extract(body,'$.status') NOT IN ('completed','interrupted','rejected')",
    )
    .all(r.attempt!);
  if (!pending.length) return false;
  let unresolved = false;
  const states = read<Record<string, NativeInput["status"]>>(
    base(r) + ".inputs",
  );
  for (const row of pending) {
    const input: NativeInput = JSON.parse(String(row.body));
    const state = states?.[input.id];
    if (
      state === "completed" ||
      state === "interrupted" ||
      state === "rejected"
    )
      change(
        db,
        input,
        state,
        state === "rejected" ? "Native session rejected the input" : undefined,
      );
    else if (ended && states && !state)
      change(db, input, "rejected", "CLI exited before delivery");
    else if (lost || ended || state === "unknown") {
      unresolved = true;
      change(
        db,
        input,
        "unknown",
        "Missing final input receipt. Check the original session.",
      );
    } else if (state === "queued" || state === "started")
      change(db, input, state);
  }
  return unresolved;
}

// The worker's address and text of one public reply, or nothing.
function interimPreview(r: Run, p: any): ReplyPreview | undefined {
  if (
    typeof p?.id === "string" &&
    p.id.startsWith(r.attempt + ":") &&
    /^(0|[1-9]\d{0,9})$/.test(p.id.slice(r.attempt!.length + 1)) &&
    Number.isSafeInteger(p.at) &&
    p.at >= (r.started ?? 0) &&
    p.at <= Date.now() &&
    typeof p.text === "string" &&
    p.text.length <= 32768 &&
    p.text.trim() &&
    typeof p.truncated === "boolean"
  )
    return { id: p.id, at: p.at, text: p.text, truncated: p.truncated };
}
const commandList = (ids: unknown): ids is string[] =>
  Array.isArray(ids) && ids.every((id) => typeof id === "string");
const position = (r: Run, p: ReplyPreview) =>
  Number(p.id.slice(r.attempt!.length + 1));

// Do not infer a reply from a finding, a tool result or a quiet period.
// Only the owning worker can publish an interim client result. A complete
// one enters the conversation at once. It advances nothing: work history,
// receipts and the workspace wait for the settlement. A question asked
// during native work comes with its notice, whatever reply followed it.
function syncInterim(db: Store, r: Run, terminal: boolean) {
  const prior = r.interimReply;
  let next: Run["interimReply"];
  let commandIds: string[] | undefined;
  let question: ReplyPreview | undefined;
  let asked: { commandIds: string[]; prompt: string } | undefined;
  if (!terminal && !r.cancel && r.attempt && r.status === "running") {
    const file = base(r) + ".interim";
    const p = existsSync(file)
      ? read<
          NonNullable<Run["interimReply"]> & {
            commandIds?: unknown;
            question?: any;
          }
        >(file)
      : undefined;
    const preview = p?.attempt === r.attempt && interimPreview(r, p);
    if (p && preview) {
      next = { attempt: p.attempt, ...preview };
      // Workers of earlier versions omit the commands, so their replies stay
      // previews. So does the answer to a discussion: settlement repeats it
      // together with the question it belongs to.
      if (
        !p.truncated &&
        !(r.discussion && r.question) &&
        commandList(p.commandIds)
      )
        commandIds = p.commandIds;
      const q = p.question;
      question = r.discussion && r.question ? undefined : interimPreview(r, q);
      if (
        question &&
        !question.truncated &&
        commandList(q.commandIds) &&
        typeof q.prompt === "string" &&
        q.prompt.trim()
      )
        asked = { commandIds: q.commandIds, prompt: q.prompt };
      else question = undefined;
      // A missing or unreadable file says nothing about an open question,
      // whose notice never returns. Wait for a valid file or the end.
    } else if (prior?.question) return;
  }
  const open =
    question && previewKey(r.attempt!, position(r, question), question.text);
  if (
    prior?.id === next?.id &&
    prior?.at === next?.at &&
    prior?.text === next?.text &&
    prior?.truncated === next?.truncated &&
    prior?.question === open &&
    (!next || next.truncated || prior?.readId) &&
    (!commandIds || prior?.posted)
  )
    return;
  if (prior?.question && prior.question !== open)
    retireReply(db, r, prior.question);
  // Post in the order of arrival: the question's notice replaces that of a
  // reply before it, and a reply after it keeps the question's notice.
  const ask = () => {
    if (!question || !asked) return;
    offerPreview(r, question, position(r, question));
    if (!question.readId) return;
    const { readId, text, at } = question;
    const added = postReply(
      db,
      r,
      { id: readId, text, at, commandIds: asked.commandIds },
      !!r.notify,
    );
    if (added && !question.read) notifyReply(db, r, readId, asked.prompt);
    next!.question = readId;
  };
  const reply = () => {
    if (!next) return;
    if (next.id === question?.id && next.question) {
      Object.assign(next, { readId: next.question, posted: true });
      if (question?.read) next.read = true;
      return;
    }
    offerPreview(r, next, position(r, next));
    if (!next.readId || !commandIds) return;
    const { readId, text, at } = next;
    const added = postReply(
      db,
      r,
      { id: readId, text, at, commandIds },
      !!r.notify && !!commandIds.length,
    );
    if (added && commandIds.length && !next.read)
      notifyReply(db, r, readId, text, next.question);
    next.posted = true;
  };
  if (question && next && position(r, next) < position(r, question)) {
    reply();
    ask();
  } else {
    ask();
    reply();
  }
  r.interimReply = next;
  db.put("runs", r);
  db.event("run.interim", r.id);
}

// A worker may finish a correction while its native client drains an
// earlier background process. Only .done can settle the run or its queue.
export function syncTimeline(db: Store, r: Run, terminal: boolean) {
  if (!r.parent) syncInterim(db, r, terminal);
  if (
    !terminal &&
    !r.cancel &&
    r.attempt &&
    r.inputClosed !== r.attempt &&
    closed(r)
  ) {
    r.inputClosed = r.attempt;
    db.put("runs", r);
    db.event("run.input_closed", r.id);
  }
  const end = !terminal && endable(db, r) ? r.attempt : undefined;
  const stop = end && stoppable(db, r) ? end : undefined;
  if (r.closedStopAttempt !== stop || r.closedEndAttempt !== end) {
    r.closedStopAttempt = stop;
    r.closedEndAttempt = end;
    db.put("runs", r);
    db.event("run.closed_stop", r.id);
  }
  if (
    !r.watchInterrupt ||
    !r.attempt ||
    r.parent ||
    r.interruptAttempt !== r.attempt
  )
    return;
  const prior = r.interruptTimeline;
  if (prior?.preview && !terminal && !r.cancel) return;
  const data = read<InterruptTimeline>(base(r) + ".timeline");
  if (
    data?.attempt !== r.attempt ||
    !Array.isArray(data.segments) ||
    !data.segments.length
  ) {
    if (prior?.preview && (terminal || r.cancel)) {
      delete prior.preview;
      db.put("runs", r);
      db.event("run.timeline", r.id);
    }
    return;
  }
  if (terminal || r.cancel) {
    if (
      terminal &&
      !r.cancel &&
      data.preview &&
      Number.isSafeInteger(data.preview.at)
    )
      data.answeredAt = data.preview.at;
    delete data.preview;
  }
  if (
    prior?.attempt === r.attempt &&
    prior.segments.length === data.segments.length &&
    prior.answeredAt === data.answeredAt &&
    !prior.preview &&
    !data.preview
  )
    return;
  for (const segment of data.segments) {
    if (
      !segment ||
      typeof segment.id !== "string" ||
      !Number.isSafeInteger(segment.started)
    )
      return;
    const row = db.db
      .prepare("SELECT body FROM inputs WHERE id=?")
      .get(segment.id);
    if (!row) return;
    const input: NativeInput = JSON.parse(String(row.body));
    if (
      input.run !== r.id ||
      input.subject !== r.subject ||
      input.attempt !== r.attempt ||
      input.mode !== "interrupt" ||
      !["started", "completed", "interrupted"].includes(input.status)
    )
      return;
    if (
      data.preview &&
      input.id === data.preview.id &&
      input.status !== "completed"
    )
      return;
  }
  if (
    data.preview &&
    (data.preview.id !== data.segments.at(-1)?.id ||
      typeof data.preview.text !== "string" ||
      data.preview.text.length > 32768 ||
      !Number.isSafeInteger(data.preview.at))
  )
    return;
  if (data.preview) offerPreview(r, data.preview, data.preview.replyIndex);
  r.interruptTimeline = data;
  db.put("runs", r);
  db.event("run.timeline", r.id);
}
