// Delete the native sessions of a deleted conversation. A client gets one
// request for each recorded session. After that, Aeolus only looks.
import {
  SessionOccupied,
  type NativeSession,
} from "../../contracts/session.ts";
import { journal, journaled, report, settle } from "../../core/cleanup.ts";
import { existingDirectory, type Config } from "../../core/config.ts";
import type { Binding, Store, Subject } from "../../core/db.ts";
import { unchanged } from "../../core/general.ts";
import type { Architects } from "../architects/index.ts";

type Session = { adapter: string; session: string; profile?: string };
export type Recorded = Session & {
  // The user opened an adopted session outside Aeolus. The client of an
  // unsupported one offers no deletion.
  kind: "created" | "adopted" | "unsupported";
};
const reasons = {
  client: "The client is not enabled or uses another profile.",
  project: "The project directory changed.",
  open: "The session is open in another client.",
  unchecked: "The client could not check the session.",
  unconfirmed: "The client did not confirm the deletion.",
};
type Reason = keyof typeof reasons;
// `sent` is durable before the request. A reason ends the work. An empty
// body only reserves the ID after its notice.
type Job = Session & {
  cwd: string;
  key: string;
  general?: true;
  title: string;
  state: "pending" | "sent" | Reason;
};
const key = (s: Session) => s.adapter + "/" + s.session;
const open = ({ state }: Job) => state === "pending" || state === "sent";

// Sessions that any other conversation uses or has used.
function elsewhere(db: Store, subject: string) {
  return new Set(
    db.db
      .prepare(
        `SELECT json_extract(body,'$.session') AS id FROM subjects WHERE id<>?1
        UNION SELECT json_extract(body,'$.session') FROM sessions
          WHERE json_extract(body,'$.subject')<>?1
        UNION SELECT json_extract(body,'$.session') FROM runs
          WHERE json_extract(body,'$.subject')<>?1
            AND json_extract(body,'$.parent') IS NULL
        UNION SELECT json_extract(a.body,'$.nativeSession') FROM attempts a
          JOIN runs r ON r.id=json_extract(a.body,'$.run')
          WHERE json_extract(r.body,'$.subject')<>?1`,
      )
      .all(subject)
      .map((row) => row.id),
  );
}

// The sessions of every generation, from local records only. A session of
// another conversation is none of this one's.
export function recorded(
  db: Store,
  catalog: Architects,
  s: Subject,
): Recorded[] {
  const bindings: Binding[] = [
    s,
    ...db.db
      .prepare(
        `SELECT body FROM sessions WHERE json_extract(body,'$.subject')=?
        ORDER BY rowid`,
      )
      .all(s.id)
      .map((row) => JSON.parse(String(row.body)) as Binding),
  ];
  const launches = db.db
    .prepare(
      `SELECT DISTINCT json_extract(body,'$.architect') AS adapter,
        json_extract(body,'$.session') AS session,
        json_extract(body,'$.generation') AS generation
      FROM runs WHERE json_extract(body,'$.subject')=?
        AND json_extract(body,'$.parent') IS NULL
        AND json_extract(body,'$.session') IS NOT NULL`,
    )
    .all(s.id);
  // A run that changed clients only names the last one. Its attempts keep
  // each generation and the ID that the client reported.
  const attempts = db.db
    .prepare(
      `SELECT DISTINCT json_extract(a.body,'$.generation') AS generation,
        json_extract(a.body,'$.nativeSession') AS session
      FROM attempts a JOIN runs r ON r.id=json_extract(a.body,'$.run')
      WHERE json_extract(r.body,'$.subject')=?
        AND json_extract(r.body,'$.parent') IS NULL`,
    )
    .all(s.id);
  const imported = new Set(
    db.db
      .prepare(
        `SELECT DISTINCT json_extract(body,'$.owner') AS generation FROM work
        WHERE subject=? AND source LIKE 'adoption:%'`,
      )
      .all(s.id)
      .map((row) => row.generation),
  );
  const shared = elsewhere(db, s.id);
  const found = new Map<string, Recorded>();
  function add(item: Session, adopted = false) {
    if (!item.session || shared.has(item.session)) return;
    const { adapter, session, profile } = item;
    const removal =
      catalog.has(adapter) && catalog.get(adapter).sessions?.removal;
    const kind = !removal ? "unsupported" : adopted ? "adopted" : "created";
    if (adopted || !found.has(key(item)))
      found.set(key(item), { adapter, session, profile, kind });
  }
  for (const b of bindings) {
    const adopted = !!b.generation && imported.has(b.generation);
    const own = attempts.filter(
      (a) => b.generation && a.generation === b.generation,
    );
    const reported = own.flatMap((a) => (a.session ? [String(a.session)] : []));
    for (const session of reported) add({ ...b, session }, adopted);
    // A client can choose the ID itself. Until it reports one, the binding
    // holds a placeholder that no client knows.
    if (
      b.resume ||
      (!reported.length &&
        (own.length || launches.some((l) => l.session === b.session)))
    )
      add(b, adopted);
  }
  const generations = new Set(bindings.map((b) => b.generation));
  for (const l of launches)
    if (!l.generation || !generations.has(String(l.generation)))
      add({
        adapter: String(l.adapter ?? s.adapter),
        session: String(l.session),
      });
  return [...found.values()];
}

export function count(sessions: Recorded[], client: string) {
  const tally = (list: Recorded[]) => {
    const n = (kind: Recorded["kind"]) =>
      list.filter((x) => x.kind === kind).length;
    return {
      created: n("created"),
      adopted: n("adopted"),
      unsupported: n("unsupported"),
    };
  };
  const clients = [...new Set(sessions.map((x) => x.adapter))].map((id) => ({
    client: id,
    ...tally(sessions.filter((x) => x.adapter === id)),
  }));
  return { client, ...tally(sessions), clients };
}

export class SessionRemovals {
  private readonly db: Store;
  private readonly cfg: Config;
  private readonly catalog: Architects;
  private readonly lifetime = new AbortController();
  private working?: Promise<void>;
  constructor(db: Store, cfg: Config, catalog: Architects) {
    this.db = db;
    this.cfg = cfg;
    this.catalog = catalog;
  }

  // Call in the transaction that deletes the conversation.
  plan(s: Subject, sessions: Session[]) {
    for (const { adapter, session, profile } of sessions)
      journal(this.db, "session", adapter + "/" + session, s.id, {
        adapter,
        session,
        profile,
        cwd: s.cwd,
        key: s.key,
        general: s.general,
        title: s.title,
        state: "pending",
      } satisfies Job);
  }

  // One session at a time, once the rest of its conversation is gone.
  tick(ready: (subject: string) => boolean) {
    if (this.working || this.lifetime.signal.aborted) return;
    const jobs = journaled<Job>(this.db, "session").filter(
      ({ body }) => body.state,
    );
    const next = jobs.find(({ body, subject }) => open(body) && ready(subject));
    if (next) {
      this.working = this.step(next.id, next.subject, next.body)
        // Stopped before an answer. The next start continues from the journal.
        .catch(() => {})
        .finally(() => {
          this.working = undefined;
        });
      return;
    }
    const unfinished = new Set(
      jobs.filter(({ body }) => open(body)).map(({ subject }) => subject),
    );
    for (const subject of new Set(jobs.map((job) => job.subject)))
      if (!unfinished.has(subject)) this.report(subject);
  }

  // Whether a session of this conversation still needs its directory.
  pending(subject: string) {
    return journaled<Job>(this.db, "session", subject).some(({ body }) =>
      open(body),
    );
  }

  // A look can stop at once. A request that was sent gets its answer, so
  // that a restart does not have to guess. It has a limit of its own.
  async shutdown() {
    this.lifetime.abort();
    await this.working;
  }

  private async step(id: string, subject: string, job: Job) {
    const save = (state: Job["state"]) =>
      journal(this.db, "session", id, subject, { ...job, state });
    const reason = await this.remove(subject, job, () => save("sent"));
    if (!this.db.db.isOpen) return;
    if (reason) save(reason);
    else settle(this.db, "session", id);
  }

  // Undefined if the session is gone or belongs to another conversation.
  private async remove(
    subject: string,
    job: Job,
    sending: () => void,
  ): Promise<Reason | undefined> {
    if (elsewhere(this.db, subject).has(job.session)) return;
    const sent = job.state === "sent";
    const access = this.catalog
      .enabled(this.cfg)
      .find((c) => c.id === job.adapter)?.sessions;
    const removal = access?.removal;
    const usable = () =>
      !!job.profile && access!.profile(this.cfg) === job.profile;
    if (!removal || !usable()) return sent ? "unconfirmed" : "client";
    try {
      if (existingDirectory(job.cwd) !== job.cwd || !unchanged(job))
        throw Error("Project changed");
    } catch {
      return sent ? "unconfirmed" : "project";
    }
    const { signal } = this.lifetime;
    const scope = { cfg: this.cfg, cwd: job.cwd, signal };
    const look = async () => {
      const [item] = await access.find(scope, job.session);
      signal.throwIfAborted();
      if (item) return { item };
      const left = removal.remains(job.cwd, job.session, this.cfg);
      if (left === "session") throw Error("Unreadable session");
      return left && {};
    };
    let found: { item?: NativeSession } | undefined;
    try {
      found = await look();
    } catch (error) {
      signal.throwIfAborted();
      if (sent) return "unconfirmed";
      return error instanceof SessionOccupied ? "open" : "unchecked";
    }
    if (!found) return;
    if (sent) return "unconfirmed";
    const { item } = found;
    if (item?.activity) return "open";
    if ((item && (item.id !== job.session || !item.revision)) || !usable())
      return "unchecked";
    sending();
    try {
      const limit = AbortSignal.timeout(20000);
      await removal.remove(
        { ...scope, signal: limit },
        job.session,
        item?.revision,
      );
      return;
    } catch {
      // The answer can be lost although the session is gone.
    }
    try {
      return (await look()) ? "unconfirmed" : undefined;
    } catch {
      signal.throwIfAborted();
      return "unconfirmed";
    }
  }

  // Keep only the IDs afterwards. They stay out of discovery.
  private report(subject: string) {
    const left = journaled<Job>(this.db, "session", subject).filter(
      ({ body }) => body.state,
    );
    this.db.tx(() => {
      report(
        this.db,
        "sessions:" + subject,
        [
          `Deleted · ${left[0].body.title}. Aeolus could not delete these native sessions and does not try again. Check them in their own client.`,
          ...left.map(
            ({ body: { adapter, session, state } }) =>
              `${adapter} · ${session} · ${reasons[state as Reason]}`,
          ),
        ].join("\n"),
      );
      for (const { id } of left) journal(this.db, "session", id, subject, {});
    });
  }
}
