import type { Adoption } from "../../contracts/session.ts";
import type { Exchange } from "../../core/db.ts";
import type { Notice } from "../../core/inbox.ts";
import type { Plan } from "./router.ts";
import type { Proposal } from "./types.ts";
import { confirmSession } from "./management.ts";
import { requestText } from "./compiler.ts";

// Keep the native identity in the addressed inbox item. Inference can
// describe the user's intent, but cannot supply a target or task body.
export type PendingAdoption = {
  source: Exchange;
  action: Adoption;
  lookup?: Exchange;
  request?: Exchange;
  unresolved?: Exchange;
};

export function adoptionContext(
  previous: Exchange[],
  inbox: Notice[],
): { selections: Set<string>; pending?: PendingAdoption } {
  // A later, faster exchange can already have published its own menu.
  // Only the choices visible at the start of this turn can supply a target.
  const notices = new Map(inbox.map((i) => [i.source, i]));
  const choices = previous.filter((x) => {
    const action = notices.get(x.id)?.action;
    return action?.type === "adopt" || action?.type === "selectSession";
  });
  const selections = new Set(choices.map((x) => x.id));
  if (choices.length !== 1) return { selections };
  const [source] = choices;
  const item = notices.get(source.id);
  const action = item?.action;
  if (item?.muted || source.kind !== "confirm" || action?.type !== "adopt")
    return { selections };
  const request = previous.find((x) => x.id === action.request);
  if (action.request && !request) return { selections };
  // Older previews did not store a lookup ID. Do not mistake their saved
  // work for the lookup itself. A repeated discovery can still be identified
  // by the identical earlier selection prompt.
  const lookup = action.lookupId
    ? previous.find((x) => x.id === action.lookupId)
    : request
      ? previous.findLast(
          (x) =>
            x.seq < request.seq &&
            (x.kind === "confirm" || x.kind === "choose") &&
            x.text.trim() === request.text.trim(),
        )
      : source;
  const pending = { source, action, lookup, request };
  if (request || !action.candidate.activity) return { selections, pending };
  // A request can already be waiting for a project. Offer only one
  // independent user message from the selected conversation. A different
  // subject in between breaks that link, a direct question does not.
  const later = previous.filter((x) => x.seq > source.seq);
  const open = later.filter(
    (x) =>
      x.clarify === "project" &&
      !x.subject &&
      !x.prior &&
      !x.respondingTo &&
      x.sources?.length === 1 &&
      x.sources[0] === x.id &&
      notices.get(x.id)?.kind === "question",
  );
  const unresolved =
    open.length === 1 &&
    !notices.get(open[0].id)?.muted &&
    !later.some((x) => x.subject && x.seq < open[0].seq)
      ? open[0]
      : undefined;
  return { selections, pending: { ...pending, unresolved } };
}

export function adoptionHint(pending: PendingAdoption) {
  return {
    activity: pending.action.candidate.activity?.status,
    selectionTurn: pending.source.seq,
    lookupTurn: pending.lookup?.seq,
    savedRequest:
      pending.request &&
      requestText(pending.request.text, pending.action.requestRange).slice(
        0,
        480,
      ),
    unresolvedRequest: pending.unresolved?.text.slice(0, 480),
  };
}

export function selectionStatus({ action, request }: PendingAdoption): Plan {
  const { candidate } = action;
  return {
    kind: "status",
    answer: candidate.activity
      ? request
        ? "Close the other client first. Tell me when it is closed and I will check before sending your saved request."
        : "The session is selected in Space n. Close the other client first. You can describe the work now or when you report closing it."
      : "Review the selected session in Space n. Close the other client before confirming. No work has started.",
  };
}

type Reply = Extract<Proposal, { name: "continue_adoption" }>;

// Mixed messages contain both an instruction for the console and work for
// the client. Accept only one unambiguous, literal span of the current input.
function projectRange(
  text: string,
  taskText?: string,
): Adoption["requestRange"] {
  const task = taskText?.trim();
  if (task && task !== text.trim()) {
    const start = text.indexOf(task);
    if (start >= 0 && start === text.lastIndexOf(task))
      return [start, start + task.length];
  }
  throw Error(
    "I could not separate the project request from the closure report. Please send the project request separately. Nothing was sent.",
  );
}

export function replyToAdoption(
  pending: PendingAdoption,
  x: Exchange,
  { clientClosed, work, taskText }: Reply,
): Plan {
  const { source, action, lookup, request, unresolved } = pending;
  const { candidate } = action;
  const lookupId = lookup?.id;
  const current = work === "current";
  if (taskText !== undefined && !(current && clientClosed))
    throw Error("Unexpected project excerpt.");
  const task = current
    ? x
    : work === "saved"
      ? (request ?? unresolved)
      : undefined;
  if (!task) {
    if (!clientClosed) return selectionStatus(pending);
    return {
      kind: "status",
      answer:
        "No project request was selected. Review the session in Space n. Nothing was sent.",
    };
  }
  const range = current
    ? clientClosed
      ? projectRange(x.text, taskText)
      : undefined
    : action.requestRange;
  if (lookup && requestText(task.text, range).trim() === lookup.text.trim())
    return {
      kind: "status",
      answer:
        "The session is already selected. Tell me what you want to do in it. Nothing was sent.",
    };
  if (clientClosed && candidate.activity)
    return {
      adoption: {
        type: "adopt",
        candidate,
        lookupId,
        request: task.id,
        requestRange: range,
      },
      consumes: source.id,
      clarification: current ? undefined : unresolved?.id,
    };
  if (!current) return selectionStatus(pending);
  return {
    ...confirmSession(candidate, {
      lookupId,
      request: task,
      requestRange: range,
    }),
    consumes: source.id,
  };
}
