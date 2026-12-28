import type { Confirmation, Removal } from "../../contracts/session.ts";
import { artifacts, forget } from "../../core/cleanup.ts";
import { id, type Config } from "../../core/config.ts";
import type { Store } from "../../core/db.ts";
import { invalidate } from "../../core/inbox.ts";
import type { Architects } from "../architects/index.ts";
import { removable } from "../sessions/external.ts";
import { currentTarget, stamp } from "./management.ts";
import type { Plan } from "./router.ts";

function check(db: Store, request: Confirmation, owner?: string) {
  const s = owner
    ? db.subject(request.target.id)
    : currentTarget(db, request.target);
  if (
    s.removing !== owner ||
    request.operation !== "delete" ||
    stamp(db, s, "delete") !== request.stamp
  )
    throw Error("Conversation changed. Request deletion again.");
  return s;
}

// Another request can finish the same deletion first.
export const alreadyDeleted: Plan = {
  kind: "managed",
  answer: "This conversation is already deleted.",
};

export function claim(db: Store, job: Removal, exchange: string) {
  const s = check(db, job.request);
  if (job.type === "reviewRemoval") return;
  invalidate(db, s.id);
  s.removing = exchange;
  if (s.naming === "running" || s.naming === "ready") s.naming = "failed";
  db.put("subjects", s);
  db.event("subject.removing", s.id);
}

export async function prepareRemoval(
  db: Store,
  cfg: Config,
  catalog: Architects,
  signal: AbortSignal,
  job: Removal,
  exchange: string,
): Promise<Plan> {
  const { request } = job;
  const review = job.type === "reviewRemoval";
  const s = check(db, request, review ? undefined : exchange);
  if (request.includeNative) {
    const { access, removal } = removable(db, cfg, catalog, s);
    const scope = { cfg, signal, cwd: s.cwd };
    if (review) {
      const matches = await access.find(scope, s.session);
      signal.throwIfAborted();
      check(db, request);
      if (
        matches.length !== 1 ||
        matches[0].id !== s.session ||
        matches[0].activity ||
        !matches[0].revision ||
        !matches[0].messages?.length ||
        access.profile(cfg) !== s.profile
      )
        throw Error("Native session unavailable or busy. Local history kept.");
      return {
        kind: "confirm",
        action: { ...request, nativeRevision: matches[0].revision },
        answer: [
          "Permanently delete this conversation and its current native session?",
          s.title,
          s.cwd,
          "Subject " + s.id,
          s.adapter + " · " + s.session,
          removal.description,
          "Delete local history, bindings, run records, executor sessions, drafts and linked console messages. Keep the project, worktrees with unmerged commits or local files, older generations and other clients' sessions.",
          "Close other clients first. This cannot be undone.",
        ].join("\n"),
      };
    }
    if (!request.nativeRevision) throw Error("Missing native confirmation");
    artifacts(db, s.id);
    await removal.remove(scope, s.session, request.nativeRevision);
  }
  return {
    kind: "managed",
    answer:
      "Deleted · " +
      s.title +
      (request.includeNative
        ? " · Removed the selected native session."
        : " · Native sessions kept."),
  };
}

export function completeRemoval(db: Store, job: Removal, exchange: string) {
  const s = check(db, job.request, exchange);
  forget(db, exchange, artifacts(db, s.id));
}

export function release(db: Store, job: Removal, exchange: string) {
  const s = db.subject(job.request.target.id);
  if (s.removing !== exchange) return;
  s.removing = undefined;
  s.titleRevision = id();
  // The client might have applied deletion before a lost response.
  // A failed resume must not quietly select a fresh replacement.
  if (job.request.includeNative) s.firstResume = true;
  db.put("subjects", s);
  db.event("subject.removal_failed", s.id);
}
