import { createHash, randomUUID } from "node:crypto";
import type { Dispatcher } from "../control/dispatcher.ts";
import { snapshot } from "./http.ts";

// Keep private native bindings, work packets and context histories on the daemon.
function project(d: Dispatcher) {
  const {
    throughSeq,
    features,
    preferences,
    language,
    profiles,
    quotaEnabled,
    mainstage,
    delegationAvailable,
    deleted,
    archived,
    archiveAfterDays,
    subjects,
    entries,
    timeline,
    runs,
    inputs,
    inbox,
    exchanges,
  } = snapshot(d);
  return {
    throughSeq,
    features,
    preferences,
    language,
    profiles,
    quotaEnabled,
    mainstage,
    delegationAvailable,
    deleted,
    archived,
    archiveAfterDays,
    timeline,
    subjects: subjects.map(
      ({
        id,
        title,
        naming,
        cwd,
        key,
        general,
        last,
        adapter,
        model,
        effortPreference,
        rotatePending,
        delegation,
        titleIcon,
        appearance,
        workspacePeers,
      }) => ({
        id,
        title,
        naming,
        cwd,
        key,
        general,
        last,
        adapter,
        model,
        effortPreference,
        rotatePending,
        delegation,
        titleIcon,
        appearance,
        workspacePeers,
      }),
    ),
    entries: entries.map(({ routing, ...entry }) => entry),
    runs: runs.map((run) => {
      const row = Object.fromEntries(
        Object.entries(run).filter(([key]) => fields.has(key)),
      );
      if (run.interruption) {
        const { cause, unknownEffects, recovery } = run.interruption;
        row.interruption = {
          cause,
          unknownEffects,
          recovery: recovery && {
            action: recovery.action,
            change: recovery.change,
          },
        };
      }
      return row;
    }),
    inputs: inputs.map(({ id, status, mode, reason }) => ({
      id,
      status,
      mode,
      reason,
    })),
    inbox: inbox.map((item) => ({
      ...item,
      needs:
        item.kind === "confirmation" ||
        item.kind === "question" ||
        !!item.requiresResolution,
    })),
    exchanges: exchanges.map(
      ({
        id,
        text,
        status,
        kind,
        answer,
        subject,
        run,
        inputId,
        previewsRequest,
      }) => ({
        id,
        text,
        status,
        kind,
        answer,
        subject,
        run,
        inputId,
        previewsRequest,
      }),
    ),
  };
}
const fields = new Set(
  "id subject architect parent child group member slotWait parallel serialReason resourceHolders dependencies isolation canAmend canDirectJob status text result attempt started ended activityAt activity question questionId issue cancel review reviewing takeover reviewStartedAt executor executorTarget category complexity recoveryOf interruptTimeline quotaWait quotaWaitMs nativeQuotaRetryAt nativeQuotaWindowMinutes externalWait blockedBy blockedReason supervision directing directionTarget canInterrupt canStopAndSend stoppingForInput canEndAndSend endingForInput queueAfterReview inputClosed interimReply quietReview clientAlive earlierVersion".split(
    " ",
  ),
);

// Encode only exact copies of visible strings. The canonical state (including
// revision hashes) and all positional patches always contain ordinary text.
export function withTextReferences(state: ReturnType<typeof project>) {
  const first = new Map<string, number>();
  function reference(value: unknown) {
    return typeof value === "string" && value.length >= 128
      ? (first.get(value) ?? value)
      : value;
  }
  const entries = state.entries.map((entry, i) => {
    const text = reference(entry.text);
    if (typeof text === "number") return { ...entry, text };
    if (typeof text === "string" && text.length >= 128) first.set(text, i);
    return entry;
  });
  return {
    ...state,
    entries,
    runs: state.runs.map((r) => ({
      ...r,
      text: reference(r.text),
      result: reference(r.result),
    })),
    exchanges: state.exchanges.map((x) => ({
      ...x,
      text: reference(x.text),
      answer: reference(x.answer),
    })),
  };
}

// Deltas are positional replacements relative to an exact revision. Reordering,
// deletion and a new daemon therefore cannot apply edits to the wrong record.
export function browserState(d: Dispatcher) {
  const versions = new Map<string, Map<string, string[]>>();
  let current: ReturnType<typeof project> | undefined,
    revision = "";
  return (base: string) => {
    if (!current || current.throughSeq !== d.db.seq()) {
      current = project(d);
      revision = randomUUID();
      const hashes = new Map<string, string[]>();
      for (const [key, rows] of Object.entries(current))
        if (Array.isArray(rows))
          hashes.set(
            key,
            rows.map((row) =>
              createHash("sha256").update(JSON.stringify(row)).digest("hex"),
            ),
          );
      versions.set(revision, hashes);
      if (versions.size > 4) versions.delete(versions.keys().next().value!);
    }
    const previous = versions.get(base);
    if (!previous) return { revision, state: current };
    const state: Record<string, unknown> = {},
      patch: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(current)) {
      if (!Array.isArray(value)) {
        state[key] = value;
        continue;
      }
      const old = previous.get(key),
        next = versions.get(revision)!.get(key)!;
      const edits = value.flatMap((row, i) =>
        old?.[i] === next[i] ? [] : [[i, row]],
      );
      if (edits.length || old?.length !== value.length)
        patch[key] = { length: value.length, edits };
    }
    return { revision, base, state, patch };
  };
}
