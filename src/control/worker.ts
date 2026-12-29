// A detached worker owns exactly one process group and never opens the database.
import type { InterruptTimeline } from "../core/db.ts";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createInterface } from "node:readline";
import { createServer } from "node:net";
import { evidence } from "./evidence.ts";
import { activityWriter } from "../modules/supervision/writer.ts";
import { excerpt } from "../contracts/work.ts";
import { questionText } from "../contracts/report.ts";
import { appendFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import {
  architect,
  type Spec,
  type Outcome,
  type Receipt,
  type Invocation,
  type Update,
} from "../modules/architects/index.ts";
import { fingerprint } from "../modules/recovery/workspace.ts";
import { staged } from "../modules/delegation/bridge.ts";
import { identity } from "../core/config.ts";
import { withPrivateInputs } from "../core/launch.ts";

export async function runWorker(base: string, spec: Spec, open = architect) {
  const { publish, hint, flush, finish } = evidence(base);
  const activity = activityWriter(() => base + ".activity");
  const receipts: Record<string, Receipt> = Object.create(null);
  const cancelled = () => existsSync(base + ".cancel");
  let invocation: Omit<Invocation, "read"> & {
    live: boolean;
    read?: Invocation["read"];
  };
  let child: ChildProcessWithoutNullStreams;
  let workspace: { cwd: string; key: string } | undefined;
  let baseline: string | undefined;
  try {
    if (cancelled()) throw Error("cancelled");
    if (spec.executor && spec.compareWorkspace) {
      const cwd = process.cwd();
      workspace = { cwd, key: cwd };
      baseline = fingerprint(workspace);
      if (cancelled()) throw Error("cancelled");
    }
    invocation = spec.executor
      ? {
          bin: spec.executor.command,
          args: spec.executor.args,
          live: false,
          cancel: "SIGTERM",
          input: (_, prompt) => prompt,
        }
      : open({ ...spec, state: base });
    // Node's typed three-pipe overload excludes additional descriptors.
    child = withPrivateInputs(
      dirname(base),
      invocation.files,
      (fds) =>
        spawn(invocation.bin, invocation.args, {
          detached: true,
          env: {
            ...invocation.defaults,
            ...process.env,
            ...invocation.env,
          },
          stdio: ["pipe", "pipe", "pipe", ...fds],
        }) as ChildProcessWithoutNullStreams,
    );
  } catch (error) {
    if (!spec.executor) publish(".inputs", { [spec.commandId]: "rejected" });
    await finish({
      result: "",
      error: String(error),
      issue: spec.executor ? "launch_failed" : undefined,
    });
    return;
  }
  const pid = child.pid;
  publish(".pid", { pid, birth: pid && identity(pid) });
  let closing = false,
    stopped = "",
    err = "",
    output = "";
  let lastOutput = 0;
  let evidenceBytes = 0;
  // A missing result can still follow completed work. Only matched tool
  // receipts are evidence that the sole command ran and stopped cleanly.
  const openTools = new Set<string>();
  let incomplete = false,
    settledTool = false;
  let outcome: Outcome | undefined;
  // Two replies can arrive within one millisecond. Keep their times apart,
  // because the daemon may store them in another order.
  let arrived = 0;
  const arrive = () => (arrived = Math.max(Date.now(), arrived + 1));
  let terminal: (() => Update) | undefined;
  let background: "running" | "returned" | "unknown" | undefined;
  let drainInput: NodeJS.Timeout | undefined;
  let conflict = false;
  let reportAfterError = false;
  let proposalReply = false;
  let limitRejected = false;
  let creditDenied = false,
    terminalRefusal = false;
  let refusalDeadline: NodeJS.Timeout | undefined;
  const refusalTimeout = "Quota refusal did not settle. Verify delivery.";
  let refusalReply = false;
  let workAfterRefusal = false;
  let windows: import("../contracts/quota.ts").Quota["windows"] = [];
  const replies: NonNullable<Outcome["replies"]> = [];
  let last: string[] = [];
  // These sets contain identifiers only. Input bytes go directly to the CLI.
  const sent = new Set<string>();
  const answered = new Set<string>();
  // A clean question asked while native work continues stays the outcome
  // until a later decision replaces it or an input sent after it is
  // answered. `sent` lists the inputs on their way when it arrived. `index`
  // is its public position, in `replies` once another reply follows it.
  let asked:
    { sent: Set<string>; index: number; at: number; text: string } | undefined;
  // A question and an assignment in one attempt never delegate, even when
  // the question was answered in between.
  let askedAny = false;
  // Positions in `replies` that hold questions, not plain replies.
  const questions = new Set<number>();
  // Only a positive native receipt observed before the exclusive staging
  // file exists can place a follow-up before a proposed assignment.
  const beforeStage = new Set<string>();
  let stagedFor: string[] | undefined;
  const hasStage = () =>
    !!spec.tool?.categories.length && existsSync(spec.tool.file);
  const corrections = new Set<string>();
  const started = new Map<string, number>();
  const timeline: InterruptTimeline = { attempt: spec.commandId, segments: [] };
  const proposed = () =>
    !!spec.tool?.categories.length &&
    (hasStage() || existsSync(spec.tool.file + ".declined"));
  function coversInputs() {
    if (pending()) return false;
    const live = [...sent].filter(
      (id) => id !== spec.commandId && receipts[id] !== "rejected",
    );
    const latest = live.at(-1);
    if (!latest) return !replies.length || stagedFor !== undefined;
    return (
      live.every((id) => beforeStage.has(id)) &&
      receipts[latest] === "completed" &&
      stagedFor?.includes(latest) === true
    );
  }
  function updateTimeline() {
    if (!corrections.size) return;
    let changed = false;
    for (const [id, at] of started) {
      const previous = timeline.segments.at(-1)?.id ?? spec.commandId;
      if (
        (receipts[previous] !== "interrupted" &&
          receipts[previous] !== "completed") ||
        receipts[id] === "rejected" ||
        timeline.segments.some((segment) => segment.id === id)
      )
        continue;
      // A background review can accept a correction after the original
      // command completed. Its receipt stays completed, even as the card moves.
      timeline.segments.push({
        id,
        started: at,
        ...(receipts[previous] === "completed"
          ? { superseded: true as const }
          : {}),
      });
      delete timeline.preview;
      changed = true;
    }
    const current = timeline.segments.at(-1);
    if (
      current &&
      !timeline.preview &&
      !background &&
      !pending() &&
      last.includes(current.id) &&
      receipts[current.id] === "completed" &&
      outcome?.result &&
      !outcome.error &&
      !outcome.unconfirmed &&
      !outcome.delegate &&
      !proposed() &&
      !outcome.question &&
      !conflict &&
      !stopped
    ) {
      const limit = 32768;
      timeline.preview = {
        id: current.id,
        replyIndex: replies.length,
        at: Date.now(),
        text: outcome.result.slice(0, limit).toWellFormed(),
        truncated: outcome.result.length > limit,
      };
      changed = true;
    }
    if (changed) {
      try {
        hint(".timeline", timeline);
      } catch {
        // Presentation evidence must never prevent terminal reconciliation.
      }
    }
  }
  const pending = () =>
    [...sent].some(
      (id) =>
        receipts[id] !== "rejected" &&
        receipts[id] !== "interrupted" &&
        (receipts[id] !== "completed" || !answered.has(id)),
    );
  const clean = (o: Outcome) =>
    !o.error && !o.unconfirmed && !o.issue && !o.exhausted && !o.delegate;
  // The open question becomes public history once another reply follows it.
  function place() {
    if (!asked || replies.length !== asked.index) return;
    questions.add(asked.index);
    replies.push({ commandIds: last, text: asked.text, at: asked.at });
  }
  function track(live: boolean) {
    asked = undefined;
    if (
      !outcome?.question ||
      !clean(outcome) ||
      !live ||
      conflict ||
      proposalReply ||
      stagedFor !== undefined ||
      proposed()
    )
      return;
    // A preview holds 32768 characters. A long review goes first on its own.
    if (questionText(outcome).length > 32768 && outcome.questionContext) {
      replies.push({
        commandIds: last,
        text: outcome.questionContext,
        at: arrived,
      });
      outcome.questionContext = undefined;
      arrive();
    }
    asked = {
      sent: new Set(sent),
      index: replies.length,
      at: arrived,
      text: questionText(outcome),
    };
    askedAny = true;
  }
  function send(id: string, prompt: string, interrupt = false) {
    if (sent.has(id) || Object.hasOwn(receipts, id)) return;
    if (
      closing ||
      cancelled() ||
      !child.stdin.writable ||
      !pid ||
      (interrupt && !invocation.interrupt)
    ) {
      receipts[id] = "rejected";
      publish(".inputs", receipts);
      return;
    }
    sent.add(id);
    if (interrupt) {
      corrections.add(id);
      return invocation.interrupt!(id, prompt);
    }
    const data = invocation.input(id, prompt);
    if (data) child.stdin.write(data);
  }
  const server = createServer((socket) => {
    let raw = "";
    socket.setEncoding("utf8");
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    function consume(b: string) {
      raw += b;
      if (!raw.includes("\n")) return;
      socket.off("data", consume);
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        socket.destroy();
        return;
      }
      if (
        typeof data?.commandId === "string" &&
        typeof data.prompt === "string"
      )
        send(data.commandId, data.prompt, data.mode === "interrupt");
      socket.end();
    }
    socket.on("data", consume);
  });
  let drained: Promise<void> | undefined;
  // EOF alone says nothing about the reply. Offer a stop only once, for
  // an ordinary confirmed result while the client drains after EOF.
  let offered = false;
  function canStopForInput() {
    return (
      invocation.live &&
      closing &&
      !stopped &&
      !cancelled() &&
      !pending() &&
      !!outcome?.result?.trim() &&
      !outcome.error &&
      !outcome.issue &&
      !outcome.question &&
      !outcome.delegate &&
      !outcome.unconfirmed &&
      !outcome.exhausted &&
      !background &&
      !terminal &&
      !incomplete &&
      !openTools.size &&
      !conflict &&
      !limitRejected &&
      !proposalReply &&
      !proposed() &&
      ["completed", "interrupted"].includes(receipts[spec.commandId]) &&
      Object.values(receipts).includes("completed")
    );
  }
  function revokeStop() {
    if (!offered || stopped) return;
    offered = false;
    try {
      hint(".stoppable", null);
    } catch {
      // The in-memory veto still prevents a stale marker from signalling.
    }
  }
  function closeInput() {
    if (closing) return;
    closing = true;
    clearTimeout(drainInput);
    if (invocation.live && !spec.executor) {
      try {
        hint(".closed", spec.commandId);
        if (canStopForInput() && !existsSync(base + ".interrupt")) {
          hint(".stoppable", spec.commandId);
          offered = true;
        }
      } catch {
        // Losing a display hint must not prevent closing the native channel.
      }
    }
    if (server.listening)
      drained = new Promise((resolve) => server.close(() => resolve()));
    child.stdin.end();
  }
  const signal = (sig: NodeJS.Signals) => {
    if (pid)
      try {
        process.kill(-pid, sig);
      } catch {}
  };
  let timer: NodeJS.Timeout | undefined;
  function stop(reason: string) {
    if (stopped) return;
    stopped = reason;
    closeInput();
    signal(invocation.cancel);
    timer = setTimeout(() => signal("SIGKILL"), 2000);
  }
  const cancel = () => stop("cancelled");
  process.on("SIGTERM", cancel);
  const start = Date.now();
  const check = setInterval(() => {
    if (cancelled()) cancel();
    flush();
    activity.flush();
    // The daemon records the target before requesting a recoverable
    // stop for executor review or an explicit correction after EOF.
    if (!stopped && existsSync(base + ".interrupt")) {
      if (spec.executor) stop("interrupted");
      else if (offered) {
        let proof: unknown;
        try {
          proof = JSON.parse(readFileSync(base + ".stoppable", "utf8"));
        } catch {
          // A missing or incomplete proof cannot authorize a signal.
        }
        if (proof === spec.commandId && canStopForInput()) stop("interrupted");
        else revokeStop();
      }
    }
    // Only an explicit operator limit ends an attempt by elapsed time.
    if (spec.timeoutMs !== undefined && Date.now() - start >= spec.timeoutMs)
      stop("timeout");
  }, 100);
  child.on("error", (e) => {
    err = e.message;
  });
  child.stdin.on("error", () => {
    if (!closing) stop("Input channel disconnected");
  });
  child.stderr.on("data", (b) => {
    if (!invocation.privateStderr) err = (err + b).slice(-1200);
  });
  const decode = invocation.read;
  if (!decode) {
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output = (output + chunk).slice(-64000);
      // Do not stream potentially sensitive executor output into progress.
      const at = Date.now();
      if (at - lastOutput >= 1000) {
        publish(".progress", { text: "Receiving executor output", at });
        lastOutput = at;
      }
    });
  } else {
    invocation.bind?.((frame) => {
      if (!closing) child.stdin.write(frame);
    }, handle);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const event = decode(line);
      if (event) handle(event);
    });
  }
  let shown: unknown;
  let previewTimer: NodeJS.Timeout | undefined;
  function interim() {
    if (
      !outcome ||
      spec.executor ||
      !invocation.live ||
      outcome.error ||
      outcome.unconfirmed ||
      outcome.delegate ||
      conflict ||
      proposed() ||
      stopped ||
      cancelled() ||
      timeline.preview ||
      receipts[spec.commandId] !== "completed"
    )
      return;
    const limit = 32768;
    const completed = (ids: string[]) =>
      ids.every((id) => receipts[id] === "completed");
    let reply, question;
    if (asked) {
      // The file has one slot and the daemon polls it. Name the open question
      // beside the latest plain reply, so neither can hide the other.
      if (!completed(last) || asked.text.length > limit) return;
      question = {
        id: spec.commandId + ":" + asked.index,
        at: asked.at,
        commandIds: last,
        text: asked.text.toWellFormed(),
        truncated: false,
        prompt: outcome.question,
      };
      const latest = replies.findLastIndex(
        (entry, i) => !questions.has(i) && completed(entry.commandIds),
      );
      const plain = replies[latest];
      // An older daemon reads only the main fields, so keep them for the
      // latest plain reply. A question would hide it until settlement.
      reply = plain
        ? {
            id: spec.commandId + ":" + latest,
            at: plain.at,
            commandIds: plain.commandIds,
            text: plain.text.slice(0, limit).toWellFormed(),
            truncated: plain.text.length > limit,
          }
        : { ...question, prompt: undefined };
    } else {
      if (!outcome.result?.trim() || outcome.question || pending()) return;
      reply = {
        id: spec.commandId + ":" + replies.length,
        at: arrived,
        commandIds: last,
        text: outcome.result.slice(0, limit).toWellFormed(),
        truncated: outcome.result.length > limit,
      };
    }
    // A followed question keeps its outcome, so also compare positions.
    const key = question ? question.id + " " + reply.id : outcome;
    if (shown === key) return;
    try {
      hint(".interim", { attempt: spec.commandId, ...reply, question });
      shown = key;
    } catch {
      // Display evidence is independent of the exit and input receipts.
    }
  }
  function settleInput() {
    clearTimeout(drainInput);
    if (closing || !outcome) return;
    if (outcome.unconfirmed) return closeInput();
    if (pending()) return;
    if (!background || outcome.error || conflict || terminalRefusal)
      return closeInput();
    if (background === "returned" && !openTools.size) {
      // A foreground tool can predate the final background return. Its
      // start could not have cleared a drain timer that did not yet exist.
      // Some clients deliver a final task notification without another
      // reply and wait for EOF. Allow a review to start first. This only
      // drains stdin, never stops a process or releases the workspace.
      drainInput = setTimeout(() => {
        if (!pending() && background === "returned") closeInput();
      }, 15000).unref();
    }
  }
  function handle(event: Update) {
    // Never apply an older stop request to new work or a later decision.
    if (event.type !== "activity" && event.type !== "receipt") revokeStop();
    if (
      terminalRefusal &&
      (event.type === "observation" || event.type === "progress")
    )
      workAfterRefusal = true;
    if (
      event.type === "observation" ||
      event.type === "progress" ||
      (event.type === "quota" && event.nativeRetryAt !== undefined)
    )
      clearTimeout(drainInput);
    if (event.type === "drain") {
      if (terminal || outcome) conflict = true;
      else terminal = event.finish;
      closeInput();
      return;
    }
    if (event.type === "background") {
      if (background === "unknown") return;
      if (event.active === "unknown") {
        background = "unknown";
        incomplete = true;
        return closeInput();
      }
      background = event.active ? "running" : "returned";
      settleInput();
      return;
    }
    if (event.type === "activity") {
      activity.emit(event.event);
      return;
    }
    if (event.type === "observation") {
      const { kind, operation, outcome } = event.event;
      if (kind === "gap") incomplete = true;
      if (kind === "tool") {
        if (!operation || openTools.size >= 1024) incomplete = true;
        else if (outcome === "started") openTools.add(operation);
        else if (
          !openTools.delete(operation) ||
          !["succeeded", "failed"].includes(outcome ?? "")
        )
          incomplete = true;
        else settledTool = true;
      }
      const frame = { ...event.event, text: excerpt(event.event.text) };
      const line = JSON.stringify(frame) + "\n";
      evidenceBytes += Buffer.byteLength(line);
      try {
        appendFileSync(base + ".work", line, { mode: 0o600, flush: true });
      } catch {
        incomplete = true;
        // Preserve the child and its receipts. The length in the final
        // outcome makes a failed append visible during reconciliation.
      }
      return;
    }
    if (event.type === "quota") {
      if (event.nativeRetryAt !== undefined) {
        if (terminalRefusal || creditDenied || stopped) return;
        limitRejected = false;
        if (spec.trackQuota !== false)
          publish(".quota", {
            ...event.quota,
            nativeRetryAt: event.nativeRetryAt,
          });
        return;
      }
      limitRejected = event.rejected === true;
      creditDenied = limitRejected && !!event.quota.creditLimit;
      terminalRefusal = limitRejected && !!event.terminalRefusal;
      refusalReply = false;
      workAfterRefusal = false;
      clearTimeout(refusalDeadline);
      if ((creditDenied || terminalRefusal) && !stopped) {
        // Bound a missing terminal receipt. A deadline can end a stuck
        // stream but cannot prove rejection or authorize replay.
        if (terminalRefusal) closeInput();
        refusalDeadline = setTimeout(() => {
          if (cancelled()) cancel();
          else stop(refusalTimeout);
        }, 5000);
      }
      if (event.quota.windows.length) windows = event.quota.windows;
      if (spec.trackQuota !== false) publish(".quota", event.quota);
      return;
    }
    if (event.type === "progress") {
      publish(".progress", { text: event.text, at: Date.now() });
      return;
    }
    if (event.type === "session") {
      publish(".session", event.id);
      return;
    }
    if (event.type === "receipt") {
      const { id, state } = event;
      if (!sent.has(id)) return;
      if (
        receipts[id] === "rejected" ||
        receipts[id] === "interrupted" ||
        receipts[id] === "completed" ||
        (receipts[id] === "started" && state === "queued")
      )
        return;
      if (
        corrections.has(id) &&
        (state === "started" || state === "completed") &&
        !started.has(id)
      )
        started.set(id, Date.now());
      if (
        spec.tool?.categories.length &&
        id !== spec.commandId &&
        (state === "started" || state === "completed") &&
        !hasStage()
      )
        beforeStage.add(id);
      receipts[id] = state;
      publish(".inputs", receipts);
      // A refused follow-up must not terminate the active command.
      if (
        !pending() &&
        (receipts[spec.commandId] === "rejected" ||
          (receipts[spec.commandId] === "interrupted" && !outcome))
      )
        closeInput();
    } else {
      refusalReply =
        event.terminalRefusal === true &&
        event.commandIds?.length === 1 &&
        event.commandIds[0] === spec.commandId;
      if (
        event.outcome.resumeFailure &&
        !receipts[spec.commandId] &&
        !outcome &&
        sent.size === 1
      ) {
        receipts[spec.commandId] = "rejected";
        publish(".inputs", receipts);
      }
      const ids =
        event.commandIds ??
        [...sent].filter(
          (id) =>
            !answered.has(id) &&
            ["started", "completed"].includes(receipts[id]),
        );
      if (ids.some((id) => !sent.has(id))) return;
      const live = (!!background && background !== "unknown") || !!asked;
      // A clean reply can answer or replace a question asked during native
      // work. Every input it names was accepted; nothing was proposed.
      const settles =
        asked &&
        outcome &&
        clean(outcome) &&
        clean(event.outcome) &&
        background !== "unknown" &&
        !conflict &&
        !stopped &&
        !cancelled() &&
        !terminalRefusal &&
        !limitRejected &&
        !proposalReply &&
        stagedFor === undefined &&
        !proposed() &&
        event.commandIds?.every(
          (id) => receipts[id] === "started" || receipts[id] === "completed",
        );
      // A native background return can follow a complete decision. It
      // owns neither a user input nor a second decision. Keep the original
      // question or proposal and take only the client's updated counters.
      const follow =
        background &&
        background !== "unknown" &&
        event.commandIds?.length === 0 &&
        outcome &&
        !outcome.error &&
        !outcome.unconfirmed &&
        !outcome.issue &&
        !outcome.exhausted &&
        !pending() &&
        !event.outcome.error &&
        !event.outcome.issue &&
        !event.outcome.unconfirmed &&
        !event.outcome.exhausted &&
        !event.outcome.question &&
        !event.outcome.delegate;
      if (background === "returned") background = undefined;
      if (settles && outcome && asked) {
        const { result, usage, totals, context, question } = event.outcome;
        // A reply to an input sent before the question cannot answer it.
        if (!question && ids.every((id) => asked!.sent.has(id))) {
          if (result) {
            place();
            replies.push({ commandIds: ids, text: result, at: arrive() });
          }
          outcome.usage = usage ?? outcome.usage;
          outcome.totals = totals ?? outcome.totals;
          outcome.context = context ?? outcome.context;
        } else {
          place();
          outcome = event.outcome;
          arrive();
          last = ids;
          track(live);
        }
        for (const id of ids) answered.add(id);
      } else if (follow && outcome && (outcome.question || stagedFor)) {
        const { result, usage, totals, context } = event.outcome;
        if (outcome.question && result) {
          place();
          replies.push({ commandIds: [], text: result, at: arrive() });
        }
        outcome.usage = usage ?? outcome.usage;
        outcome.totals = totals ?? outcome.totals;
        outcome.context = context ?? outcome.context;
      } else {
        if (outcome) {
          if (proposalReply) conflict = true;
          else if (asked) place();
          else if (
            !outcome.question &&
            outcome.result &&
            outcome.result !== outcome.error
          )
            replies.push({
              commandIds: last,
              text: outcome.result,
              at: arrived,
            });
          if (outcome.error && event.commandIds?.length === 0)
            reportAfterError = true;
          if (
            outcome.delegate ||
            outcome.question ||
            outcome.error ||
            outcome.unconfirmed
          )
            conflict = true;
        }
        if (hasStage()) stagedFor ??= event.commandIds ?? [];
        proposalReply = proposed();
        outcome = event.outcome;
        arrive();
        last = ids;
        for (const id of ids) answered.add(id);
        track(live);
      }
    }
    updateTimeline();
    // A native result is public, but cannot release the writer. Avoid
    // producing a preview file on the normal fast path to process exit.
    if (background || asked) interim();
    else if (outcome && !pending() && !previewTimer)
      previewTimer = setTimeout(() => {
        previewTimer = undefined;
        if (closing) interim();
      }, 450).unref();
    // Tool-interleaved inputs may complete before a shared result, or after it.
    settleInput();
  }

  const exit = new Promise<number | null>((resolve) =>
    child.on("close", resolve),
  );
  if (invocation.live) {
    server.on("error", () => stop("Cannot listen for additional input"));
    server.listen(base + ".sock", () => {
      if (server.listening) chmodSync(base + ".sock", 0o600);
    });
    send(spec.commandId, spec.prompt);
  } else child.stdin.end(invocation.input(spec.commandId, spec.prompt));

  const code = await exit;
  clearTimeout(previewTimer);
  clearTimeout(refusalDeadline);
  closeInput();
  clearInterval(check);
  process.off("SIGTERM", cancel);
  await drained;
  function groupAlive() {
    if (!pid) return false;
    try {
      process.kill(-pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code !== "ESRCH";
    }
  }
  if (timer && groupAlive()) signal("SIGKILL");
  clearTimeout(timer);
  // A client may exit just before its native helpers or MCP servers.
  // Keep the workspace until they drain, even without a delegation tool.
  // A killed helper also needs a moment before its exit can be confirmed.
  for (let n = 0; n < 40 && groupAlive(); n++) await delay(50);
  const alive = groupAlive();
  if (terminal && !conflict && code === 0 && !alive && !stopped && !cancelled())
    handle(terminal());
  activity.close();
  // Completed tools can be handed off with their evidence. Only a separately
  // authorized review without any effects can be retried before work.
  let beforeWork = false;
  let quotaCheckAt: number | undefined;
  if (
    !spec.executor &&
    code === 0 &&
    !alive &&
    !stopped &&
    outcome?.issue === "generation_failed" &&
    outcome.error &&
    !outcome.result &&
    !outcome.question &&
    !outcome.delegate &&
    !outcome.exhausted &&
    !limitRejected &&
    !incomplete &&
    !openTools.size &&
    !replies.length &&
    !proposalReply &&
    !proposed() &&
    sent.size === 1 &&
    last.length === 1 &&
    last[0] === spec.commandId &&
    receipts[spec.commandId] === "interrupted"
  ) {
    if (spec.trackQuota !== false) quotaCheckAt = outcome.quotaCheckAt;
    if (!evidenceBytes && !settledTool) {
      try {
        beforeWork = invocation.failedBeforeWork?.() === true;
      } catch {
        // Absent or inaccessible evidence leaves automatic recovery disabled.
      }
    }
  }
  invocation.dispose?.();
  if (spec.executor && output.trim()) outcome = { result: output.trim() };
  // The client may keep its streams open for background helpers after
  // acknowledging the API interruption. A drain deadline is NOT a receipt.
  const safeDenial =
    terminalRefusal &&
    !workAfterRefusal &&
    !cancelled() &&
    !alive &&
    !incomplete &&
    !openTools.size &&
    !existsSync(base + ".delegate") &&
    !proposed() &&
    !conflict &&
    !replies.length &&
    !spec.executor &&
    sent.size === 1 &&
    (!outcome || (outcome.error && !outcome.unconfirmed));
  const confirmedDenial =
    safeDenial &&
    refusalReply &&
    (receipts[spec.commandId] === "interrupted" ||
      receipts[spec.commandId] === "completed");
  if (confirmedDenial && stopped === refusalTimeout) stopped = "";
  // Only a naturally drained, paired refusal can fill a missing receipt.
  // An acknowledged command always continues with its existing evidence.
  const inferredDenial =
    safeDenial &&
    !stopped &&
    receipts[spec.commandId] === "started" &&
    (!outcome || refusalReply) &&
    (!evidenceBytes || settledTool);
  if (inferredDenial) {
    receipts[spec.commandId] = settledTool ? "interrupted" : "rejected";
  }
  if (!stopped && (confirmedDenial || inferredDenial)) {
    outcome = {
      ...outcome,
      result: "",
      error: creditDenied
        ? "Model requires usage credits. Switch models or check the credit balance."
        : "Subscription quota exhausted. Verify prior effects.",
    };
  }
  if (!pid && !spec.executor) {
    receipts[spec.commandId] = "rejected";
    publish(".inputs", receipts);
  } else if (invocation.live) {
    for (const id of sent)
      if (!["completed", "rejected", "interrupted"].includes(receipts[id]))
        receipts[id] = "unknown";
    publish(".inputs", receipts);
  }
  // Never promote a native acknowledgement to a launch receipt. Only the
  // daemon can accept the request after this process group has drained.
  if (outcome && spec.tool && (proposalReply || proposed())) {
    if (outcome.error && outcome.error === outcome.result)
      outcome.error = "Architect failed before delegation was confirmed.";
    outcome.result = outcome.question ?? "";
    outcome.questionContext = undefined;
    outcome.summary = undefined;
    if (
      !existsSync(spec.tool.file) &&
      !outcome.question &&
      !outcome.error &&
      !stopped
    ) {
      if (spec.tool.allowFreshReview && !replies.length && sent.size === 1) {
        try {
          if (readFileSync(spec.tool.file + ".declined", "utf8") === "resume")
            outcome.resumeDeclined = true;
        } catch {
          /* No reliable rejection receipt. Keep the question. */
        }
      }
      outcome.question =
        "No assignment was staged. How should the architect proceed?";
      outcome.result = outcome.question;
    }
  }
  if (
    spec.tool?.categories.length &&
    existsSync(spec.tool.file) &&
    outcome &&
    !outcome.error &&
    !stopped
  ) {
    // Earlier replies are history. A later or unattributed correction
    // still invalidates the handoff, even after the client has drained.
    if (conflict || outcome.question || askedAny || !coversInputs())
      conflict = true;
    else {
      try {
        outcome.delegate = staged(spec.tool);
        const decision = outcome.delegate.batch?.review?.decision;
        if (
          spec.reviewWorkspace &&
          (outcome.delegate.resume ||
            decision === "revise" ||
            (decision === "accept" && spec.reviewWorkspace.isolated))
        )
          outcome.delegate.reviewedWorkspace = fingerprint(
            spec.reviewWorkspace,
          );
      } catch {
        conflict = true;
      }
    }
  }
  // A successful interim report can outlive both its helpers and the
  // client itself. Never turn it into a final answer on process exit.
  const missingReview =
    !!background &&
    !!outcome &&
    !outcome.error &&
    !outcome.question &&
    !stopped;
  const unconfirmed =
    (background === "unknown" && !stopped) ||
    (missingReview &&
      (incomplete ||
        !!openTools.size ||
        !!outcome?.delegate ||
        proposed() ||
        creditDenied ||
        limitRejected)) ||
    (terminalRefusal && !safeDenial && !cancelled()) ||
    alive ||
    !!outcome?.unconfirmed ||
    (!!pid &&
      !invocation.live &&
      !spec.executor &&
      !outcome &&
      stopped !== "cancelled") ||
    conflict ||
    (!stopped && pending()) ||
    (stopped !== "cancelled" && Object.values(receipts).includes("unknown"));
  // A signal can race a complete decision already buffered on stdout.
  // Preserve its address and choices. The held correction is not an answer.
  // An ordinary cancellation discards the decision when the daemon settles.
  const decision =
    (stopped === "interrupted" || stopped === "cancelled") &&
    !!outcome?.question &&
    !outcome.error &&
    !unconfirmed &&
    !pending() &&
    !proposed();
  let error = decision ? undefined : stopped || outcome?.error;
  if (pid && !error && receipts[spec.commandId] === "rejected")
    error = "CLI rejected the input";
  if (alive) error = "Child processes remain. Check the run.";
  else if (reportAfterError)
    error =
      "The original request failed and a separate result arrived. Check the run before continuing.";
  else if (conflict)
    error =
      "Additional input conflicts with a handoff, question, or error. Check the run.";
  else if (missingReview)
    error = "Native background work ended without a final architect review.";
  else if (!error && !decision && (code !== 0 || !outcome))
    error = spec.executor?.observed
      ? "Executor failed or did not return a report"
      : err || "Missing run result";
  else if (!error && unconfirmed)
    error = "Check native input or reply delivery";
  const done: Outcome = error
    ? {
        result: outcome?.question ? "" : (outcome?.result ?? ""),
        error,
        usage: outcome?.usage,
        nativeSession: outcome?.nativeSession,
        totals: outcome?.totals,
        context: outcome?.context,
      }
    : outcome!;
  if (
    !stopped &&
    !unconfirmed &&
    outcome?.error &&
    (limitRejected || outcome.exhausted)
  ) {
    if (outcome.exhausted && !creditDenied && spec.trackQuota !== false)
      publish(".quota", {
        state: "exhausted",
        checkedAt: Date.now(),
        windows,
      });
    done.exhausted = true;
  }
  if (
    outcome?.resumeFailure &&
    !unconfirmed &&
    !stopped &&
    spec.resume &&
    receipts[spec.commandId] === "rejected" &&
    sent.size === 1 &&
    !evidenceBytes &&
    !existsSync(base + ".work") &&
    !existsSync(base + ".delegate")
  )
    done.resumeFailure = outcome.resumeFailure;
  if (last.length) done.commandIds = last;
  if (unconfirmed) done.unconfirmed = true;
  if (alive) done.issue = "process_alive";
  else if (spec.executor && !pid) done.issue = "launch_failed";
  else if (conflict) done.issue = "conflicting_reply";
  else if (stopped === "timeout") done.issue = "timeout";
  else if (stopped === "interrupted" && !decision) done.issue = "interrupted";
  else if (unconfirmed) done.issue = "delivery_unknown";
  else if (
    !stopped &&
    outcome?.error &&
    (outcome.issue === "generation_failed" || outcome.issue === "output_limit")
  )
    done.issue = outcome.issue;
  if (done.issue === "generation_failed" && !unconfirmed && !done.exhausted) {
    if (beforeWork) done.beforeWork = true;
    if (quotaCheckAt) done.quotaCheckAt = quotaCheckAt;
  }
  if (
    error &&
    outcome?.result &&
    !outcome.question &&
    outcome.result !== error &&
    outcome.result !== outcome.error &&
    !spec.executor
  )
    replies.push({ commandIds: last, text: outcome.result, at: arrived });
  if (error) place();
  if (replies.length) done.replies = replies;
  if (done.question && asked && replies.length > asked.index)
    done.questionIndex = asked.index;
  if (evidenceBytes) done.evidenceBytes = evidenceBytes;
  if (missingReview && !unconfirmed && !cancelled()) done.nativeReview = true;
  if (done.exhausted || done.quotaCheckAt || done.nativeReview)
    done.agentSlots = invocation.agentSlots?.();
  if (workspace && baseline && !alive && !unconfirmed && !cancelled()) {
    const final = fingerprint(workspace);
    if (final) done.workspaceChanged = final !== baseline;
  }
  await finish(done);
}

if (import.meta.main) {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  await runWorker(process.argv[2], JSON.parse(input));
}
