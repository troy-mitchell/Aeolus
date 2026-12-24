import { createHash } from "node:crypto";
import { displayNote, type NoteKind } from "../../contracts/progress.ts";
import type { Update } from "../../contracts/architect.ts";
import {
  counter,
  maxSubagents,
  type Subagent,
  type SubagentUpdate,
} from "../../contracts/subagents.ts";

type Change = Partial<Omit<Subagent, "slot" | "previousSession">>;

export function nativeHandle(id: unknown): id is string {
  return typeof id === "string" && /^[\w.:-]{1,160}$/.test(id);
}

// Adapters whitelist native roles, never custom agent names or task titles.
export function nativeRole(value: unknown): Subagent["role"] {
  switch (typeof value === "string" ? value.toLowerCase() : "") {
    case "explore":
    case "explorer":
      return "explore";
    case "plan":
    case "planner":
      return "plan";
    case "review":
    case "reviewer":
    case "code-reviewer":
      return "review";
    case "worker":
      return "worker";
    case "general-purpose":
    case "default":
      return "general";
  }
}

// One tracker per invocation, independent of the Aeolus delegation switch.
// Publish absolute samples, never deltas. A notification and a tool result
// can describe the same child, including when one of them omits usage.
export function nativeAgents(
  emit: (event: Update) => void,
  previous?: (string | null)[],
) {
  const rows = new Map<string, Subagent>();
  // Match a newly observed native child without copying its private handle
  // into activity, the work ledger or a model prompt. A match only affects
  // the row number. It cannot authorize a launch, resume or completion.
  const slots =
    Array.isArray(previous) && previous.length <= maxSubagents
      ? previous.map((x) =>
          typeof x === "string" && /^[a-f0-9]{64}$/.test(x) ? x : null,
        )
      : [];
  const used = new Set<number>();
  const digest = (id: string) => createHash("sha256").update(id).digest("hex");
  function previousSlot(handle: unknown) {
    return nativeHandle(handle) ? slots.indexOf(digest(handle)) + 1 : 0;
  }
  function link(key: unknown, handle: unknown) {
    const row = get(key);
    if (!row || !nativeHandle(handle)) return;
    const old = previousSlot(handle);
    if (old && old !== row.slot) return;
    slots[row.slot - 1] = digest(handle);
  }
  let truncated = false;
  const publish = (subagent: SubagentUpdate) =>
    emit({ type: "activity", event: { kind: "subagent.update", subagent } });
  const get = (id: unknown) => (nativeHandle(id) ? rows.get(id) : undefined);

  const captions = new Map<number, Partial<Record<NoteKind, string>>>();
  // Labels are sparse so a token tick never refreshes or recopies old text.
  function note(id: unknown, kind: NoteKind, value: unknown, replace = false) {
    const row = get(id);
    if (
      !row ||
      (row.status !== "running" && !(row.previousSession && kind === "title"))
    )
      return;
    const previous = captions.get(row.slot) ?? {};
    // A command without a readable line can replace a labelled one while the
    // native step stays "command". Explicitly retire that earlier label.
    const note =
      displayNote(kind, value, row.slot) ??
      (kind === "action" && previous.action
        ? displayNote("action", "", row.slot)
        : undefined);
    if (!note) return;
    if (
      previous[kind] === note.text ||
      (kind === "title" && previous.title && !replace)
    )
      return;
    previous[kind] = note.text;
    captions.set(row.slot, previous);
    emit({ type: "activity", event: { kind: "architect.note", note } });
  }

  function update(
    id: unknown,
    change: Change,
    restart: boolean | "new-run" = false,
  ) {
    const before = get(id);
    if (!before || !nativeHandle(id)) return;
    if (
      before.previousSession &&
      !(restart === "new-run" && change.resumed && change.status === "running")
    )
      return;
    const status =
      before.status === "running" || restart
        ? (change.status ?? before.status)
        : before.status;
    const after: Subagent = {
      slot: before.slot,
      ...((before.resumed || change.resumed) && { resumed: true }),
      status,
      role: change.role ?? before.role,
      step:
        status === "running"
          ? "step" in change
            ? change.step
            : before.step
          : undefined,
    };
    for (const key of ["tokens", "tools"] as const) {
      const value = counter(change[key]);
      const old = restart === "new-run" ? undefined : before[key];
      if (value !== undefined || old !== undefined)
        after[key] = Math.max(value ?? 0, old ?? 0);
    }
    const labels = captions.get(before.slot);
    if (labels) {
      // Two successive turns can both report running and resumed. Retire
      // the old caption even when the next absolute sample is identical.
      if (restart && before.status === "running" && status === "running") {
        for (const kind of ["summary", "progress", "action"] as const)
          if (labels[kind]) note(id, kind, "");
      }
      if (restart || status !== "running") {
        delete labels.summary;
        delete labels.progress;
      }
      if (restart || before.step !== after.step) delete labels.action;
    }
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    rows.set(id, after);
    publish(after);
  }
  function truncate() {
    if (!truncated) publish({ truncated: true });
    truncated = true;
  }
  function start(
    id: unknown,
    role?: Subagent["role"],
    handle?: unknown,
    initial: Subagent["status"] | "previous" = "running",
  ) {
    if (!nativeHandle(id)) return;
    if (rows.has(id)) {
      if (role) update(id, { role });
      return get(id);
    }
    if (rows.size >= maxSubagents) return truncate();
    const preferred = previousSlot(handle);
    let slot = preferred && !used.has(preferred) ? preferred : 0;
    if (!slot) {
      let first = 0;
      for (let n = 1; n <= maxSubagents; n++) {
        if (used.has(n)) continue;
        first ||= n;
        if (!slots[n - 1]) {
          slot = n;
          break;
        }
      }
      slot ||= first;
    }
    used.add(slot);
    const row: Subagent =
      initial === "previous"
        ? { slot, status: "unknown", previousSession: true, role }
        : { slot, status: initial, role };
    rows.set(id, row);
    if (slot <= slots.length) slots[slot - 1] = null;
    link(id, handle);
    publish(row);
    return row;
  }
  function abandon() {
    for (const [id, row] of rows)
      if (row.status === "running") update(id, { status: "unknown" });
  }
  function snapshot() {
    return slots.some(Boolean)
      ? Array.from(slots, (x) => x ?? null)
      : undefined;
  }
  return {
    get,
    start,
    update,
    note,
    abandon,
    link,
    previousSlot,
    snapshot,
    truncate,
  };
}

export type NativeAgents = ReturnType<typeof nativeAgents>;
