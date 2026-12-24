import type { Entry, Exchange, NativeInput, Run } from "../core/db.ts";

// Indices address one visibility-filtered snapshot. Clients retain durable
// IDs across frames. This display order never feeds routing or storage.
export type ConsoleTurn = {
  exchange?: number;
  target?: number;
  entries: number[];
  run?: number;
  previous?: { run: number; segment: number };
};

type Source = {
  entries: Entry[];
  exchanges: Pick<Exchange, "id" | "run" | "kind" | "subject" | "inputId">[];
  runs: (Pick<
    Run,
    "id" | "parent" | "subject" | "attempt" | "interruptTimeline" | "started"
  > & { interimReply?: { at: number } })[];
  inputs: Pick<
    NativeInput,
    "id" | "run" | "subject" | "status" | "at" | "attempt" | "mode"
  >[];
};

// Older workers omit the segment when a background review follows an
// already completed command. Use the submission clock only after a matching
// start receipt. This touches detached presentation rows, never delivery.
export function projectCommands({
  runs,
  inputs,
}: Pick<Source, "runs" | "inputs">) {
  const byRun = new Map(runs.map((r) => [r.id, r]));
  for (const input of inputs) {
    if (
      input.mode !== "interrupt" ||
      !input.attempt ||
      !["started", "completed"].includes(input.status)
    )
      continue;
    const run = byRun.get(input.run);
    if (
      !run ||
      run.parent ||
      run.subject !== input.subject ||
      input.attempt !== run.attempt
    )
      continue;
    const line = run.interruptTimeline;
    if (line && line.attempt !== run.attempt) continue;
    if (line?.segments.some((s) => s.id === input.id)) continue;
    if (
      !input.at ||
      !Number.isSafeInteger(input.at) ||
      input.at < (run.started ?? 0)
    )
      continue;
    const segments = [
      ...(line?.segments ?? []),
      {
        id: input.id,
        started: input.at,
        superseded: true as const,
      },
    ].sort((a, b) => a.started - b.started);
    run.interruptTimeline =
      segments.at(-1)?.id === input.id
        ? { attempt: input.attempt, segments }
        : { ...line!, segments };
  }
  for (const run of runs) {
    const line = run.interruptTimeline;
    const latest = line?.attempt === run.attempt && line?.segments.at(-1);
    if (latest && run.interimReply && run.interimReply.at < latest.started)
      delete run.interimReply;
  }
}

// Early versions stored entries without message IDs. Assign view-only
// addresses within their original conversation. They cannot be used as
// inbox addresses and never go back to the database.
export function addressEntries(entries: Entry[]) {
  const counts = new Map<string, number>();
  return entries.map((e) => {
    if (e.id) return e;
    const prefix = JSON.stringify([e.subject, e.run, e.at]);
    const n = counts.get(prefix) ?? 0;
    counts.set(prefix, n + 1);
    return { ...e, id: "legacy:" + prefix + ":" + n };
  });
}

export function timeline({ entries, exchanges, runs, inputs }: Source) {
  const order: { at: number; index: number; turn: ConsoleTurn }[] = [];
  const start = (index: number, at: number, turn: ConsoleTurn) => {
    order.push({ at, index, turn });
    return turn;
  };
  const projects = new Map(
    runs.flatMap((r, i) => (r.parent ? [] : [[r.id, i] as const])),
  );
  const parents = new Map<string, string>();
  for (const r of runs) {
    const index = r.parent && projects.get(r.parent);
    if (
      r.parent &&
      typeof index === "number" &&
      runs[index].subject === r.subject
    )
      parents.set(r.id, r.parent);
  }
  const commands = new Map(inputs.map((input) => [input.id, input]));
  const requests = new Map<string, ConsoleTurn>();
  const dispatches = new Map<string, ConsoleTurn>();
  const forwards = new Map<string, ConsoleTurn>();
  const mirrors = new Map<string, number>();
  const origins = new Map<string, ConsoleTurn>();
  const active = new Map<string, ConsoleTurn>();
  const key = (r: string, id: string) => JSON.stringify([r, id]);

  for (const [i, x] of exchanges.entries()) {
    const turn: ConsoleTurn = { exchange: i, entries: [] };
    requests.set(x.id, turn);
    if (!x.run || !x.subject) continue;
    const run = projects.get(x.run);
    if (run === undefined || runs[run].subject !== x.subject) continue;
    if (x.kind === "dispatch") {
      if (x.inputId) forwards.set(key(x.subject, x.inputId), turn);
      else dispatches.set(x.run, turn);
    } else if (x.kind === "answer" && x.inputId) {
      origins.set(key(x.run, x.inputId), turn);
    }
  }

  // A routing completion can arrive after later prompts and before its
  // compiled request. Attach only to the exchange that owns it.
  const prompts = new Set<ConsoleTurn>();
  for (const [i, e] of entries.entries()) {
    if (e.subject !== "main" || !e.run) continue;
    const turn = requests.get(e.run);
    if (turn) {
      if (e.role === "You" && !prompts.has(turn)) {
        prompts.add(turn);
        start(i, e.at, turn);
      } else {
        const id = exchanges[turn.exchange!].inputId;
        // A native receipt supersedes the console acknowledgement.
        if (e.role !== "Console" || !id || !commands.has(id))
          turn.entries.push(i);
      }
    } else if (e.id && projects.has(e.run)) {
      mirrors.set(key(e.run, e.id), i);
    }
  }
  for (const turn of requests.values())
    if (!prompts.has(turn)) start(-1, 0, turn);

  const used = new Set<number>();
  const managed = new Set<string>();
  let imported: ConsoleTurn | undefined;
  for (const [i, e] of entries.entries()) {
    // Adoption copies a bounded prefix of visible messages before a
    // subject's first managed run. The prefix can begin with a reply.
    // Never invent a run, join across subjects or attach it to later work.
    if (
      e.subject !== "main" &&
      !e.run &&
      !e.kind &&
      !managed.has(e.subject) &&
      (e.role === "You" || e.role === "Architect")
    ) {
      if (
        !imported ||
        entries[i - 1]?.subject !== e.subject ||
        e.role === "You"
      )
        imported = start(i, e.at, { target: i, entries: [] });
      imported.entries.push(i);
      continue;
    }
    imported = undefined;
    if (e.subject === "main" || !e.run) continue;
    managed.add(e.subject);
    const index = projects.get(e.run);
    if (index === undefined || runs[index].subject !== e.subject) continue;
    if (e.kind === "assignment" || e.kind === "job_result") continue;
    const mirror = e.id ? mirrors.get(key(e.run, e.id)) : undefined;
    if (mirror !== undefined) used.add(mirror);
    // Older paired system notices did not share IDs. They were written
    // consecutively in the same transition, unlike independent replies.
    const next = entries[i + 1];
    if (
      e.kind === "status" &&
      next?.subject === "main" &&
      next.run === e.run &&
      next.kind === "status"
    )
      used.add(i + 1);
    const input = e.inputId && commands.get(e.inputId);
    const command =
      input && input.subject === e.subject && input.run === e.run
        ? input
        : undefined;
    const run = e.run;
    const owner = (id: string) => origins.get(key(run, id));
    if (
      command &&
      !e.commandIds &&
      (e.role === "Not delivered" || e.role === "Needs review") &&
      owner(command.id)
    ) {
      if (
        next?.subject === "main" &&
        next.run === e.run &&
        next.inputId === command.id
      )
        used.add(i + 1);
      continue;
    }
    const answer = e.answerTo && e.id ? owner(e.id) : undefined;
    const request =
      e.role === "You" && !e.answerTo && !e.inputId && !e.commandIds;
    if (
      request ||
      answer ||
      (command && (e.role === "You" || e.id === command.id))
    ) {
      const initial = !active.has(e.run);
      const dispatched =
        answer ??
        (command
          ? forwards.get(key(e.subject, command.id))
          : initial
            ? dispatches.get(e.run)
            : undefined);
      const turn =
        dispatched ?? start(i, command?.at ?? e.at, { entries: [i] });
      turn.target = i;
      if (command) origins.set(key(run, command.id), turn);
      const attempt = runs[index].attempt;
      if ((initial || answer) && attempt) origins.set(key(run, attempt), turn);
      const line = runs[index].interruptTimeline;
      const segment =
        command && attempt && line?.attempt === attempt
          ? line.segments.findIndex((s) => s.id === command.id)
          : -1;
      const prior = active.get(run);
      if (segment >= 0 && prior && prior !== turn)
        prior.previous = { run: index, segment };
      // A queued correction or failed delivery cannot claim the live run.
      if (
        !command ||
        (segment >= 0 && command.status === "interrupted") ||
        ["started", "completed", "released"].includes(command.status)
      )
        active.set(e.run, turn);
      continue;
    }
    // A background return answers no command and stays in its project. A
    // report has no command list, and earlier daemons mirrored every return.
    if (e.architect && e.commandIds?.length === 0 && mirror === undefined)
      continue;
    const reply = e.commandIds?.findLast((id) => owner(id));
    const turn =
      (e.answerTo && owner(e.answerTo)) ||
      (reply && owner(reply)) ||
      active.get(e.run) ||
      dispatches.get(e.run);
    if (turn) {
      if (e.id) origins.set(key(run, e.id), turn);
      turn.entries.push(mirror ?? i);
    } else if (mirror !== undefined) start(i, e.at, { entries: [mirror] });
  }
  // Preserve unpaired notices. Never infer a project from a title, body
  // or workspace. A child report belongs in the project or Activity view.
  for (const [i, e] of entries.entries()) {
    if (
      e.subject !== "main" ||
      (e.run && requests.has(e.run)) ||
      used.has(i) ||
      e.kind === "assignment" ||
      e.kind === "job_result"
    )
      continue;
    const run = e.run && (parents.get(e.run) ?? e.run);
    const turn = run && (active.get(run) ?? dispatches.get(run));
    if (turn) turn.entries.push(i);
    else start(i, e.at, { entries: [i] });
  }
  for (const [id, index] of projects) {
    const turn = active.get(id) ?? dispatches.get(id);
    if (turn) turn.run = index;
  }
  return order
    .sort((a, b) => a.at - b.at || a.index - b.index)
    .map(({ turn }) => turn);
}
