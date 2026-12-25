// Apply validated activity records to the attempt summary. The dispatcher
// calls this from its observation tick and persists the result.
import { closeSync, fstatSync, openSync, readSync, constants } from "node:fs";
import {
  activityLabel,
  displayTool,
  activityLimits,
  emptyActivity,
  parseActivity,
  type ActivityRecord,
  type AttemptActivity,
} from "../../contracts/activity.ts";
import type {
  ArchitectLine,
  ChildLabels,
  DisplayNote,
} from "../../contracts/progress.ts";
import type { Store } from "../../core/db.ts";

export type Applied = {
  // An operation started, ended or failed, or evidence went missing.
  transition: boolean;
  // Effective progress advanced lastProgressAt.
  progress: boolean;
};

// Identical consecutive failures of the same tool stop counting as
// progress after this many occurrences.
const repeatLimit = 3;

function remember(a: AttemptActivity, row: AttemptActivity["tail"][number]) {
  a.tail.push(row);
  if (a.tail.length > activityLimits.tail)
    a.tail.splice(0, a.tail.length - activityLimits.tail);
}

// Retain milestones apart from high frequency tool samples. Join by
// sequence when displaying so a burst cannot bury every public update.
function milestone(a: AttemptActivity, line: ArchitectLine) {
  const notes = (a.notes ??= []);
  notes.push(line);
  if (notes.length > activityLimits.tail) {
    notes.shift();
    a.notesTruncated = true;
  }
}

function continued(a: AttemptActivity, seq: number, at: number) {
  const last = a.notes?.at(-1);
  if (
    last?.kind === "child" &&
    ["completed", "failed", "stopped"].includes(last.status)
  )
    milestone(a, { kind: "continued", seq, at });
}

function display(
  a: AttemptActivity,
  note: DisplayNote,
  seq: number,
  at: number,
) {
  const { kind, slot, text } = note;
  if (slot == null) {
    if (kind === "title" || kind === "action") return;
    const last = a.notes?.at(-1);
    if (last?.kind === kind && last.text === text) return;
    milestone(a, { kind, seq, at, text });
    return;
  }
  const row = a.subagents?.items.find((i) => i.slot === slot);
  if (
    !row ||
    (row.status !== "running" && !(row.previousSession && kind === "title"))
  )
    return;
  if (kind === "title" || kind === "action") {
    if (text) row[kind] = text;
    else delete row[kind];
  } else if (kind === "summary" || kind === "progress") {
    if (text) row[kind] = { text, at };
    else delete row[kind];
  }
}

function gap(a: AttemptActivity, at: number) {
  if (!a.gap) remember(a, { seq: a.seq, at, kind: "gap" });
  a.request = undefined;
  delete a.backgroundCommands;
  a.gap = true;
}

// Charge each interval once. Parallel calls share a single tool clock.
// Start at the first observed request. Never reconstruct missing intervals.
function measure(a: AttemptActivity, r: ActivityRecord, at: number) {
  if (a.gap) return;
  if (a.timing && a.lastActivityAt !== undefined) {
    const delta = Math.max(0, at - a.lastActivityAt);
    if (a.open.length) a.timing.toolMs += delta;
    else if (a.request) a.timing.modelMs += delta;
    else a.timing.betweenMs += delta;
  }
  if (r.kind === "request.usage" && r.tokens && a.timing && a.request) {
    const previous = a.timing.tokens;
    const { context } = r.tokens;
    const sum = (key: "cacheRead" | "output" | "reasoning") => {
      const n = r.tokens?.[key];
      if (n === undefined || (previous && previous[key] === undefined)) return;
      return (previous?.[key] ?? 0) + n;
    };
    const reasoning = sum("reasoning");
    const { output, reasoning: current } = r.tokens;
    if (output !== undefined || current !== undefined)
      a.timing.lastUsage = { output, reasoning: current };
    a.timing.tokens = {
      context,
      peak: Math.max(previous?.peak ?? 0, context),
      samples: (previous?.samples ?? 0) + 1,
      cacheRead: sum("cacheRead"),
      output: sum("output"),
      ...(reasoning !== undefined && { reasoning }),
    };
  }
  if (r.kind === "request.started") {
    a.timing ??= { requests: 0, modelMs: 0, toolMs: 0, betweenMs: 0 };
    delete a.timing.lastUsage;
    a.timing.requests++;
  }
}

// `started` and `now` bound the extension clock. A record can never move
// activity before the attempt or after the daemon observed it.
export function apply(
  a: AttemptActivity,
  r: ActivityRecord,
  started: number,
  now: number,
): Applied {
  const out: Applied = { transition: false, progress: false };
  if (a.overflow || r.seq <= a.seq) return out; // Duplicate or stale frame.
  if (r.seq !== a.seq + 1) {
    gap(a, now);
    out.transition = true;
  }
  a.seq = r.seq;
  const at = Math.min(Math.max(r.at, started), now);
  // Display evidence cannot close a concurrent parent request.
  const concurrent =
    r.kind === "subagent.update" || r.kind === "background.commands";
  if (r.kind === "architect.note" || concurrent) {
    if (a.request?.seq === r.seq - 1) a.request.seq = r.seq;
  }
  if (
    r.kind === "background.commands" &&
    (a.gap || r.backgroundCommands === (a.backgroundCommands ?? 0))
  ) {
    if (a.review?.through === r.seq - 1) a.review.through = r.seq;
    return out;
  }
  const previous =
    r.subagent && "previousSession" in r.subagent && r.subagent.previousSession;
  if (r.kind === "architect.note" || previous) {
    // Display history alone cannot end a quiet interval.
    if (a.review?.through === r.seq - 1) a.review.through = r.seq;
    if (r.kind === "architect.note") {
      display(a, r.note!, r.seq, at);
      return out;
    }
  } else {
    measure(a, r, at);
    a.lastActivityAt = Math.max(a.lastActivityAt ?? 0, at);
  }
  const advance = () => {
    if ((a.lastProgressAt ?? 0) < at) a.lastProgressAt = at;
    out.progress = true;
  };
  if (!concurrent) a.request = undefined;
  switch (r.kind) {
    case "background.commands":
      if (r.backgroundCommands) a.backgroundCommands = r.backgroundCommands;
      else delete a.backgroundCommands;
      break;
    case "subagent.update": {
      const record = r.subagent!;
      const group = (a.subagents ??= { items: [] });
      if ("truncated" in record) {
        group.truncated = true;
        break;
      }
      const index = group.items.findIndex((v) => v.slot === record.slot);
      const old = group.items[index];
      if (old && record.previousSession) break;
      const labels: ChildLabels = {};
      if (old?.title) labels.title = old.title;
      if (
        old?.status === "running" &&
        record.status === "running" &&
        old.resumed === record.resumed
      ) {
        if (old.summary) labels.summary = old.summary;
        if (old.progress) labels.progress = old.progress;
        if (old.step === record.step && old.action) labels.action = old.action;
      }
      const row = { ...record, ...labels, at };
      if (!row.previousSession && old?.status !== row.status)
        milestone(a, {
          kind: "child",
          slot: row.slot,
          status: row.status,
          seq: r.seq,
          at,
        });
      if (index < 0) {
        group.items.push(row);
        // Recovered children can reappear in any order.
        group.items.sort((a, b) => a.slot - b.slot);
      } else group.items[index] = row;
      // Child activity is visible, but cannot acknowledge a parent
      // operation, change retry policy or advance an executor deadline.
      break;
    }
    case "session.started":
      if (a.session && r.session && a.session !== r.session) gap(a, now);
      a.session ??= r.session;
      remember(a, { seq: r.seq, at, kind: r.kind });
      out.transition = true;
      break;
    case "request.started":
      a.request = { seq: r.seq, at };
      // A new request after a failure in this attempt is the native retry.
      if (a.requestFailed && !a.recovered) {
        a.retries++;
        a.retrying = true;
      }
      break;
    case "request.failed":
      a.requestFailed = r.error;
      a.retrying = undefined;
      a.recovered = false;
      remember(a, { seq: r.seq, at, kind: r.kind, error: r.error });
      out.transition = true;
      break;
    case "retry.scheduled":
      remember(a, { seq: r.seq, at, kind: r.kind });
      out.transition = true;
      break;
    case "message.completed":
      if (a.requestFailed) a.recovered = true;
      a.retrying = undefined;
      advance();
      break;
    case "tool.update": {
      const opened = a.open.find(
        (o) => o.operation === r.operation && o.tool === r.tool,
      );
      if (opened) opened.outputAt = at;
      else gap(a, at);
      break;
    }
    case "tool.started": {
      if (a.open.some((o) => o.operation === r.operation)) break;
      if (a.open.length >= activityLimits.open) {
        a.open.shift();
        gap(a, now);
      }
      continued(a, r.seq, at);
      const tool = displayTool(r.tool);
      const label = activityLabel(tool, r.label);
      a.open.push({
        operation: r.operation!,
        tool,
        label,
        at,
        seq: r.seq,
        ...(r.commandClass ? { commandClass: r.commandClass } : {}),
      });
      remember(a, { seq: r.seq, at, kind: r.kind, tool, label });
      out.transition = true;
      break;
    }
    case "tool.unconfirmed":
    case "tool.ended": {
      const index = a.open.findIndex((o) => o.operation === r.operation);
      // A new envelope sequence is not a new result. A matching open
      // operation is consumed exactly once, including after a restart.
      const tool = displayTool(r.tool);
      if (index < 0 || a.open[index].tool !== tool) {
        gap(a, now);
        out.transition = true;
        break;
      }
      const [opened] = a.open.splice(index, 1);
      if (r.kind === "tool.unconfirmed") {
        gap(a, at);
        out.transition = true;
        break;
      }
      if (r.repeatedFailure) a.repeatedFailures = (a.repeatedFailures ?? 0) + 1;
      if (r.repeatedWrite) a.repeatedWrites = (a.repeatedWrites ?? 0) + 1;
      if (r.outcome === "failed") a.failed++;
      else a.completed++;
      if (a.requestFailed) a.recovered = true;
      a.retrying = undefined;
      remember(a, {
        seq: r.seq,
        at,
        kind: r.kind,
        tool,
        label: activityLabel(tool, opened.label),
        ...(opened.seq !== undefined ? { startedSeq: opened.seq } : {}),
        outcome: r.outcome,
      });
      out.transition = true;
      const key = tool + ":" + r.outcome;
      if (r.outcome === "failed" && a.repeat?.key === key) a.repeat.count++;
      else a.repeat = r.outcome === "failed" ? { key, count: 1 } : undefined;
      if (!a.repeat || a.repeat.count <= repeatLimit) advance();
      break;
    }
    case "overflow":
      a.overflow = true;
      gap(a, now);
      out.transition = true;
      break;
  }
  return out;
}

// Read complete lines appended since the saved offset. At most `budget`
// bytes are consumed per call so one burst cannot stall the daemon tick.
export function ingest(
  file: string,
  previous: AttemptActivity | undefined,
  started: number,
  now: number,
  budget = 64 * 1024,
  final = false,
  source: "executor" | "architect" = "executor",
) {
  const a: AttemptActivity = previous
    ? structuredClone(previous)
    : emptyActivity();
  const result: Applied & { changed: boolean; activity: AttemptActivity } = {
    transition: false,
    progress: false,
    changed: false,
    activity: a,
  };
  if (a.overflow) return result;
  const missing = () => {
    if (a.offset && !a.gap) {
      gap(a, now);
      result.changed = result.transition = true;
    }
    return result;
  };
  let fd;
  try {
    // A FIFO or device at this path must never block the daemon.
    fd = openSync(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return missing();
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return missing();
    const fileId = stat.dev + ":" + stat.ino;
    if (a.fileId && a.fileId !== fileId) return missing();
    a.fileId = fileId;
    if (stat.size < a.offset) {
      // The private file shrank. Keep the summary and mark the gap.
      gap(a, now);
      a.offset = stat.size;
      result.changed = result.transition = true;
      return result;
    }
    // Bound both the individual read and the total evidence accepted for
    // this attempt. Never chase a growing file from the settlement tick.
    const limit = Math.min(stat.size, activityLimits.file);
    const length = Math.min(limit - a.offset, budget);
    if (length <= 0) {
      if (stat.size > limit) {
        a.overflow = true;
        gap(a, now);
        result.changed = result.transition = true;
      }
      return result;
    }
    const bytes = Buffer.alloc(length);
    const read = readSync(fd, bytes, 0, length, a.offset);
    const end = read ? bytes.lastIndexOf(10, read - 1) : -1;
    const overflow =
      a.offset + read >= activityLimits.file && stat.size > activityLimits.file;
    const torn =
      read > end + 1 &&
      (final || overflow || read - end - 1 > activityLimits.line);
    const consumed = torn ? read : end + 1;
    if (!consumed) return result;
    // Even a malicious file of single-byte lines cannot make the daemon
    // parse more records than fit in a valid activity file.
    let lines = 0;
    for (const line of end < 0
      ? []
      : bytes.toString("utf8", 0, end).split("\n")) {
      if (++lines > 20_000) {
        gap(a, now);
        result.transition = true;
        break;
      }
      const record = line && parseActivity(line, source);
      if (
        !record ||
        ((record.kind === "subagent.update" ||
          record.kind === "background.commands" ||
          record.kind === "architect.note") &&
          source !== "architect")
      ) {
        gap(a, now);
        result.transition = true;
        continue;
      }
      if (source !== "architect") delete record.label;
      const applied = apply(a, record, started, now);
      result.transition ||= applied.transition;
      result.progress ||= applied.progress;
      if (a.overflow) break;
    }
    if (torn || overflow) {
      gap(a, now);
      if (overflow) a.overflow = true;
      result.transition = true;
    }
    a.offset += consumed;
    result.changed = true;
    return result;
  } catch {
    // Record a persistent read error once, not on every tick.
    if (!a.gap) {
      gap(a, now);
      result.changed = result.transition = true;
    }
    return result;
  } finally {
    closeSync(fd);
  }
}

// Write at most once per second while the attempt runs. Every write
// adds an event, so even operation starts and ends are coalesced.
const persistEvery = 1000;

// Read new activity for the run's current attempt. Returns the updated
// attempt summary when the caller should persist it, otherwise undefined.
// Unpersisted records are read again from the stored offset next time.
// `final` drains the whole file because the attempt is about to settle.
export function track(
  file: string,
  previous: AttemptActivity | undefined,
  started: number,
  now: number,
  final = false,
  reconcile = false,
  source: "executor" | "architect" = "executor",
) {
  if (
    !final &&
    !reconcile &&
    previous?.persistedAt !== undefined &&
    now - previous.persistedAt < persistEvery
  )
    return;
  const result = ingest(
    file,
    previous,
    started,
    now,
    final || reconcile ? activityLimits.file : undefined,
    final,
    source,
  );
  if (source === "architect" && final) {
    if (result.activity.backgroundCommands) {
      delete result.activity.backgroundCommands;
      result.changed = true;
    }
    // A clean parent exit does not attest to a background child's result.
    for (const row of result.activity.subagents?.items ?? []) {
      if (row.status !== "running") continue;
      row.status = "unknown";
      delete row.step;
      delete row.action;
      delete row.summary;
      delete row.progress;
      result.changed = true;
    }
  }
  if (!result.changed) return;
  const progress = result.progress;
  const a = result.activity;
  a.persistedAt = now;
  return { activity: a, progress };
}

// Only expose the current attempt for a visible run.
export function activityView(db: Store, id: string) {
  let run, attempt;
  try {
    run = db.run(id);
    if (db.subject(run.subject).detached) return;
    attempt = run.attempt
      ? db.get<{ run?: string; activity?: AttemptActivity }>(
          "attempts",
          run.attempt,
        )
      : undefined;
  } catch {
    return;
  }
  if (
    attempt &&
    (attempt.run !== undefined || !run.parent) &&
    attempt.run !== run.id
  )
    return;
  const a = attempt?.activity;
  return {
    run: run.id,
    attempt: run.attempt,
    session:
      run.parent && a?.session === run.executorSession ? a?.session : undefined,
    summary: run.activity,
    retries: a?.retries ?? 0,
    ...(a?.notes && { notes: a.notes, notesTruncated: a.notesTruncated }),
    tail: a?.tail ?? [],
  };
}
