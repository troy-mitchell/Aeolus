import { createHash } from "node:crypto";
import type { Exchange, Subject, Store } from "../../core/db.ts";
import { id } from "../../core/config.ts";
import type {
  Adoption,
  Candidate,
  SessionOption,
  Target,
  Change,
  Management,
  Operation,
  Confirmation,
} from "../../contracts/session.ts";
import { withdraw, type Notice } from "../../core/inbox.ts";
import type { Plan } from "./router.ts";
import { answerText } from "../../contracts/question.ts";
import { requestText } from "./compiler.ts";

function updated(c: Candidate) {
  return new Date(c.updatedAt).toISOString().slice(0, 16) + "Z";
}
function activity(c: Candidate) {
  return c.activity && (c.activity.status === "busy" ? "Busy" : "Open");
}
function describe(c: SessionOption) {
  const label = [
    c.managedSubject ? "Managed" : "External",
    c.adapter,
    activity(c),
    c.activity?.terminal,
    updated(c),
    c.title,
  ]
    .filter(Boolean)
    .join(" · ");
  // Keep the whole ID even when two long display labels coincide.
  return label.slice(0, 120) + " · " + (c.managedSubject ?? c.id);
}
export function confirmSession(
  c: Candidate,
  options: Pick<Adoption, "lookupId" | "requestRange"> & {
    refreshed?: boolean;
    request?: Exchange;
  } = {},
): Plan {
  const { refreshed, lookupId, request, requestRange } = options;
  return {
    kind: "confirm",
    action: {
      type: "adopt",
      candidate: c,
      lookupId,
      request: request?.id,
      requestRange,
    },
    answer: [
      refreshed
        ? "Session changed. Review the updated session before adopting it."
        : request
          ? c.activity
            ? "Close the other client first. Your request is saved."
            : "Adopt this session and send your request?"
          : "Adopt this session?",
      [c.adapter, c.title].filter(Boolean).join(" · "),
      "Project   " + c.cwd,
      "Session   " + c.id,
      ...(c.activity ? ["Status    " + activity(c)] : []),
      ...(c.activity?.terminal ? ["Terminal  " + c.activity.terminal] : []),
      "Updated   " + updated(c),
      "",
      ...(request
        ? [
            "Your request",
            requestText(request.text, requestRange),
            "",
            c.activity
              ? "Tell me when you have closed it. I will check again and send the saved request once. You can also approve here after closing it."
              : "Close any other client first. Approving will resume this session and send the request above.",
          ]
        : [
            c.activity
              ? "Close the other client before confirming. Aeolus will check again. You can tell me what to do while you wait."
              : "Close any other client using this session first.",
            "Aeolus will resume this session on your next message. No work starts now.",
          ]),
      "The fast model will receive a short excerpt to suggest a title. Future routing may include the title and matching topic terms.",
    ].join("\n"),
  };
}
function sessionPlan(option: SessionOption, lookupId: string): Plan {
  if (!option.managedSubject) return confirmSession(option, { lookupId });
  return {
    kind: "managed",
    subject: option.managedSubject,
    link: option,
    answer:
      "Already managed · " +
      option.adapter +
      " · " +
      option.title +
      "\n\nContinue here or press Ctrl+K then Enter to view the conversation. No work started.",
  };
}
export function discovered(
  options: SessionOption[],
  unavailable: string[],
  lookupId: string,
): Plan {
  const warning = unavailable.length
    ? "Unavailable: " + unavailable.join(", ") + ".\n"
    : "";
  if (!options.length)
    return {
      kind: "direct",
      answer: warning + "No eligible external sessions found.",
    };
  if (options.length === 1) {
    const plan = sessionPlan(options[0], lookupId);
    plan.answer = warning + plan.answer;
    return plan;
  }
  return {
    kind: "choose",
    answer:
      warning +
      "Select a conversation in " +
      options[0].cwd +
      " with Space n. External sessions require confirmation. No work starts on selection.",
    form: { choices: options.map(describe) },
    action: { type: "selectSession", options },
  };
}
export function selectSession(
  item: Notice,
  body: Record<string, unknown>,
): Plan {
  if (item.action?.type !== "selectSession" || body.decision !== undefined)
    throw Error("Select a session first");
  const selection = answerText(item.form, body);
  return sessionPlan(
    item.action.options[item.form!.choices.indexOf(selection)],
    item.source,
  );
}

function target(s: Subject): Target {
  return { id: s.id, revision: s.titleRevision ?? "" };
}
export function chooseSubject(options: Subject[], change: Change): Plan {
  if (!options.length)
    return { kind: "status", answer: "No matching subjects" };
  if (options.length > 12)
    throw Error("Narrow the selection with a title, directory or subject ID.");
  if (options.length === 1)
    return {
      management: { type: "manage", target: target(options[0]), change },
    };
  return {
    kind: "choose",
    answer:
      "Select a conversation to " +
      change.operation +
      (change.operation === "rename" ? " to " + change.title : "") +
      ".",
    form: {
      choices: options.map((s) =>
        [s.title, s.adapter, s.cwd, s.id].join(" · "),
      ),
    },
    action: { type: "selectSubject", options: options.map(target), change },
  };
}

export function selectSubject(
  item: Notice,
  body: Record<string, unknown>,
): Management {
  if (item.action?.type !== "selectSubject" || body.decision !== undefined)
    throw Error("Select a subject first");
  const index = item.form!.choices.indexOf(answerText(item.form, body));
  return {
    type: "manage",
    target: item.action.options[index],
    change: item.action.change,
  };
}

export function currentTarget(db: Store, t: Target) {
  const s = db.subject(t.id);
  if (s.removing) throw Error("Conversation deletion is in progress.");
  if (target(s).revision !== t.revision)
    throw Error("Conversation changed. Request the change again.");
  return s;
}

export function rename(db: Store, job: Management, suggestion?: string) {
  const s = currentTarget(db, job.target);
  const change = job.change;
  if (
    s.detached ||
    (change.operation !== "rename" && change.operation !== "regenerate")
  )
    throw Error("Cannot rename this conversation.");
  s.title = change.operation === "rename" ? change.title : suggestion!;
  s.naming = change.operation === "rename" ? "manual" : "generated";
  s.titleRevision = id();
  db.put("subjects", s);
  db.event("subject.renamed", s.id);
  return s;
}

export function stamp(db: Store, s: Subject, operation: Operation) {
  if ((operation === "restore") !== !!s.detached)
    throw Error("Conversation visibility changed.");
  if (s.rotatePending || db.active().some((r) => r.subject === s.id))
    throw Error("Finish or resolve the active work first.");
  const last = db.db
    .prepare(
      `SELECT id FROM runs WHERE json_extract(body,'$.subject')=? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(s.id);
  return createHash("sha256")
    .update(
      JSON.stringify([
        s.id,
        s.title,
        s.titleRevision,
        s.cwd,
        s.adapter,
        s.generation,
        s.profile,
        s.session,
        s.detached,
        last?.id,
      ]),
    )
    .digest("hex");
}

export function proposeChange(
  db: Store,
  s: Subject,
  operation: Operation,
  includeNative?: boolean,
): Plan {
  const restore = operation === "restore";
  return {
    kind: "confirm",
    action: {
      type: "confirmChange",
      target: target(s),
      operation,
      stamp: stamp(db, s, operation),
      includeNative,
    },
    answer: [
      (operation === "delete"
        ? includeNative
          ? "Review deletion of this conversation and its current native session"
          : "Delete this local conversation"
        : restore
          ? "Restore"
          : "Detach") + "?",
      s.title,
      s.cwd,
      s.adapter + " · " + s.id,
      operation === "delete"
        ? "Remove local history, run records, bindings and drafts. Keep project files and shared console messages." +
          (includeNative
            ? "\nNext, verify the current native session and confirm again. Nothing is deleted at this step."
            : " Keep all native sessions. This cannot be undone.")
        : restore
          ? "Return this conversation to the subject list with its saved history and draft. No work starts."
          : "Hide this conversation and its pending results. Keep history, drafts and native sessions for restoration.",
    ].join("\n"),
  };
}

export function invalidate(db: Store, subject: string) {
  for (const item of db.all<Notice>("inbox")) {
    const a = item.action;
    if (
      (a?.type === "confirmChange" && a.target.id === subject) ||
      (a?.type === "selectSubject" && a.options.some((t) => t.id === subject))
    )
      withdraw(db, item.source);
  }
  for (const x of db.all<Exchange>("exchanges"))
    if (x.clarify && (x.subject === subject || x.candidates?.includes(subject)))
      withdraw(db, x.id);
}

export function changeVisibility(db: Store, action: Confirmation): Plan {
  const s = currentTarget(db, action.target);
  if (stamp(db, s, action.operation) !== action.stamp)
    throw Error("Conversation changed. Review it again.");
  const restore = action.operation === "restore";
  invalidate(db, s.id);
  s.detached = restore ? undefined : true;
  if (s.naming === "running" || s.naming === "ready") s.naming = "failed";
  s.titleRevision = id();
  db.put("subjects", s);
  db.event(restore ? "subject.restored" : "subject.detached", s.id);
  return {
    kind: "managed",
    subject: restore ? s.id : undefined,
    answer: (restore ? "Restored" : "Detached") + " · " + s.title,
  };
}
