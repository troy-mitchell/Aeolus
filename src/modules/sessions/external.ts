import {
  SessionOccupied,
  type Candidate,
  type SessionOption,
  type VisibleMessage,
} from "../../contracts/session.ts";
import {
  architectModel,
  id,
  overlaps,
  type Config,
} from "../../core/config.ts";
import { place, unchanged } from "../../core/general.ts";
import { journaled } from "../../core/cleanup.ts";
import type { Binding, Store, Subject } from "../../core/db.ts";
import type { Architects } from "../architects/index.ts";
import { advance } from "./bindings.ts";
import { record } from "./work.ts";

export type Lookup = { cwd: string; adapter?: string };
export type Attachment = { candidate: Candidate; messages: VisibleMessage[] };

function owners(db: Store) {
  const result = new Map<string, Subject | null>();
  // So does a deleted conversation whose native session could remain.
  for (const { id } of journaled(db, "session")) result.set(id, null);
  // Parked bindings and rotated generations reserve their IDs but are
  // never the target of a lookup for the current conversation.
  for (const s of db.all<Binding>("sessions"))
    result.set(s.adapter + "/" + s.session, null);
  for (const s of db.all<Subject>("subjects"))
    result.set(s.adapter + "/" + s.session, s);
  return result;
}
function matches(s: Subject, c: Candidate) {
  return (
    s.resume &&
    !s.detached &&
    !s.removing &&
    s.cwd === c.cwd &&
    s.key === c.key &&
    s.profile === c.profile
  );
}

// Recheck at commit, including a choice from a menu saved before a restart.
// A stale selection must never change recipients or fall back to adoption.
export function verifyManaged(
  db: Store,
  cfg: Config,
  catalog: Architects,
  option: SessionOption,
) {
  const owner = owners(db).get(option.adapter + "/" + option.id);
  const client = catalog.enabled(cfg).find((a) => a.id === option.adapter);
  if (
    !owner ||
    owner.id !== option.managedSubject ||
    !matches(owner, option) ||
    owner.title !== option.title ||
    !client?.capabilities.resume ||
    client.sessions?.profile(cfg) !== option.profile
  )
    throw Error("Managed conversation changed. Search again.");
}
function available(db: Store, cfg: Config, c: Candidate) {
  const key = c.adapter + "/" + c.id;
  if (journaled(db, "session").some(({ id }) => id === key))
    throw Error("This session belongs to a deleted conversation");
  if (owners(db).has(key))
    throw Error("This session already belongs to a subject");
  const current = place(cfg, c.cwd);
  if (current.cwd !== c.cwd || current.key !== c.key)
    throw Error("Project changed. Search again.");
  // A running client can have reported its native ID before the binding
  // is confirmed. A different session in the same directory is independent.
  if (
    db.active().some(
      (r) =>
        !r.parent &&
        r.session === c.id &&
        (r.architect ?? db.subject(r.subject).adapter) === c.adapter,
    )
  )
    throw Error("This session already belongs to a subject");
  return current;
}

export async function discover(
  db: Store,
  cfg: Config,
  catalog: Architects,
  signal: AbortSignal,
  lookup: Lookup,
) {
  const { cwd, key } = place(cfg, lookup.cwd);
  const clients = catalog
    .enabled(cfg)
    .filter(
      (client) =>
        client.sessions &&
        client.capabilities.resume &&
        (!lookup.adapter || lookup.adapter === client.id),
    );
  if (!clients.length)
    throw Error("No enabled architect supports this lookup.");
  const before = owners(db);
  const results = await Promise.allSettled(
    clients.map(async (client) => {
      const access = client.sessions!;
      const profile = access.profile(cfg);
      const list = await access.find({ cwd, cfg, signal });
      return list.map(
        ({ id, title, revision, updatedAt, activity, backing }): Candidate => ({
          adapter: client.id,
          profile,
          id,
          title,
          revision,
          updatedAt,
          activity,
          backing,
          cwd,
          key,
        }),
      );
    }),
  );
  signal.throwIfAborted();
  const bindings = owners(db);
  const options = results
    .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
    .flatMap((c): SessionOption[] => {
      const key = c.adapter + "/" + c.id;
      const owner = bindings.get(key);
      bindings.set(key, null);
      // A conversation that was deleted during the lookup had this one.
      if (owner === undefined && before.has(key)) return [];
      if (owner === undefined) return [c];
      if (!owner || !matches(owner, c)) return [];
      return [{ ...c, managedSubject: owner.id, title: owner.title }];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 12);
  const unavailable = clients
    .filter((_, i) => results[i].status === "rejected")
    .map((c) => c.id);
  return { options, unavailable };
}

export async function loadSelected(
  db: Store,
  cfg: Config,
  catalog: Architects,
  signal: AbortSignal,
  candidate: Candidate,
  afterClose = false,
): Promise<Attachment | { review: Candidate }> {
  available(db, cfg, candidate);
  const { adapter, id, cwd, profile, revision } = candidate;
  const access = catalog
    .enabled(cfg)
    .find((c) => c.id === adapter && c.capabilities.resume)?.sessions;
  if (!access || access.profile(cfg) !== profile)
    throw Error("Architect profile changed. Search again.");
  const list = await access.find({ cfg, cwd, signal }, id);
  signal.throwIfAborted();
  const selected = list.length === 1 && list[0].id === id ? list[0] : undefined;
  if (selected?.activity) throw new SessionOccupied(selected.activity);
  if (
    !selected?.messages?.length ||
    !selected.revision ||
    access.profile(cfg) !== profile
  )
    throw Error("Session changed or unavailable. Search again to review it.");
  if (selected.revision !== revision) {
    if (!candidate.activity) throw Error("Session changed. Search again.");
    available(db, cfg, candidate);
    const { title, updatedAt, revision: current, backing } = selected;
    const review: Candidate = {
      adapter,
      id,
      cwd,
      key: candidate.key,
      profile,
      title,
      updatedAt,
      revision: current,
      backing,
    };
    // Reporting closure explicitly selects the current state of this ID.
    // Older previews only have the client identity and an update time.
    // Only growth of the same file can skip an additional review.
    if (
      afterClose &&
      updatedAt >= candidate.updatedAt &&
      (!candidate.backing ||
        (candidate.backing.id === backing?.id &&
          backing.size > candidate.backing.size))
    )
      return { candidate: review, messages: selected.messages };
    return { review };
  }
  return { candidate, messages: selected.messages };
}

export function attach(
  db: Store,
  cfg: Config,
  { candidate: c, messages }: Attachment,
) {
  const project = available(db, cfg, c);
  const subject: Subject = {
    id: id(),
    naming: messages.some((m) => m.role === "assistant") ? "ready" : "awaiting",
    title: c.title || c.adapter + " session",
    ...project,
    adapter: c.adapter,
    session: c.id,
    profile: c.profile,
    firstResume: true,
    model: architectModel(cfg, c.adapter) ?? null,
    resume: true,
    generation: id(),
    through: 0,
    turns: 0,
  };
  db.create(subject);
  for (const [i, m] of messages.entries()) {
    const user = m.role === "user";
    db.entry(subject.id, user ? "You" : "Architect", m.text);
    record(
      db,
      { id: "adoption", subject: subject.id, status: "completed", text: "" },
      {
        source: "adoption:" + i,
        origin: user ? "user" : c.adapter,
        kind: user ? "request" : "report",
        text: m.text,
        owner: subject.generation,
        outcome: "imported",
      },
    );
  }
  // The original native session already saw this material. Only another
  // generation needs the history in a checkpoint.
  advance(db, subject);
  db.event("session.adopted", subject.id);
  return subject;
}

// Only the active binding can be named in a removal confirmation. Keep
// parked generations, executor sessions and every other project intact.
export function removable(
  db: Store,
  cfg: Config,
  catalog: Architects,
  s: Subject,
) {
  const access = catalog.enabled(cfg).find((c) => c.id === s.adapter)?.sessions;
  if (
    !access?.removal ||
    !s.profile ||
    s.profile !== access.profile(cfg) ||
    !s.resume
  )
    throw Error(
      "Cannot verify this client's deletion scope. Use local deletion only.",
    );
  if (
    !unchanged(s) ||
    db.active().some((r) => overlaps(db.subject(r.subject).key, s.key))
  )
    throw Error("Project changed or in use. Review the conversation again.");
  const others = [
    ...db.all<Subject>("subjects").filter((other) => other.id !== s.id),
    ...db.all<Binding>("sessions"),
  ];
  if (
    others.some(
      (other) => other.adapter === s.adapter && other.session === s.session,
    )
  )
    throw Error("This native session has another binding.");
  return { access, removal: access.removal };
}
