// Conversations with every kind of record and file that Aeolus keeps for
// one. Each text carries the word of its conversation.
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as httpServer } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Notice } from "../src/core/inbox.ts";
import type { Binding, Run, Subject } from "../src/core/db.ts";
import type { Config } from "../src/core/config.ts";
import type { DeletionPreview } from "../src/contracts/deletion.ts";
import type { Inference, ModelRequest } from "../src/contracts/model.ts";
import type { NativeSession, SessionScope } from "../src/contracts/session.ts";
import { call, consoleFixture, project } from "./console-fixture.ts";
const { home } = await import("../src/core/config.ts");
const { finish } = await import("../src/modules/sessions/index.ts");
const { syncTimeline } = await import("../src/control/inputs.ts");
const { pathOf } = await import("../src/modules/worktrees/index.ts");
const { application } = await import("../src/server/http.ts");
const { Architects } = await import("../src/modules/architects/index.ts");

export const secret = "zebrafish";
export const safe = "albatross";
const uuid = () => crypto.randomUUID();
const extensions = [
  "activity",
  "cancel",
  "closed",
  "delegate",
  "delegate.declined",
  "delegate.history",
  "delegate.off",
  "delegate.wait",
  "delegate.wait-end",
  "done",
  "inputs",
  "interim",
  "interrupt",
  "progress",
  "quota",
  "rules",
  "service",
  "session",
  "stoppable",
  "timeline",
  "tmp",
  "work",
];
export const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export function write(path: string, text: string) {
  mkdirSync(dirname(join(home, path)), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, path), text, { mode: 0o600 });
}

// Every regular file and socket below the state directory.
export function stateFiles() {
  const found = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const st = lstatSync(path);
      if (st.isDirectory()) {
        found.set(relative(home, path) + "/", "");
        walk(path);
      } else if (!name.startsWith("state.sqlite"))
        found.set(
          relative(home, path),
          st.isFile() ? readFileSync(path, "latin1") : "",
        );
    }
  };
  walk(home);
  return found;
}

export function deletionFixture(
  t: TestContext,
  options: Partial<Config> = {},
  reply?: (request: ModelRequest) => Promise<Inference> | undefined,
) {
  const f = consoleFixture(
    t,
    (req, exchangeId) =>
      reply?.(req) ??
      (req.kind === "title"
        ? { text: "Named" }
        : call("manage_subject", { exchangeId, operation: "delete" })),
    options,
  );
  const catalog = new Architects();
  const profile = catalog.get("claude").sessions!.profile();
  // Native sessions without a client process. A test replaces a step or
  // counts the requests in `finds` and `removals`.
  const native = {
    stored: new Map<string, { adapter: string; cwd: string }>(),
    finds: [] as string[],
    removals: [] as string[],
    unreadable: new Set<string>(),
    // Sessions without a transcript that left other files.
    data: new Set<string>(),
    look: undefined as
      ((id: string, signal: AbortSignal) => unknown) | undefined,
    remove: undefined as ((id: string) => unknown) | undefined,
    add(s: { adapter: string; session: string }, cwd: string) {
      native.stored.set(s.session, { adapter: s.adapter, cwd });
    },
  };
  for (const adapter of ["claude", "codex"]) {
    const access = catalog.get(adapter).sessions!;
    const listed = (cwd: string, id?: string) =>
      [...native.stored]
        .filter(
          ([key, x]) =>
            x.adapter === adapter && x.cwd === cwd && (!id || key === id),
        )
        .map(([key]) => ({
          id: key,
          title: secret,
          updatedAt: 42,
          revision: "revision " + key,
          messages: [{ role: "user" as const, text: secret }],
        }));
    t.mock.method(
      access,
      "find",
      async (scope: SessionScope, id?: string): Promise<NativeSession[]> => {
        native.finds.push(id ?? "list");
        const found = listed(scope.cwd, id);
        const changed = await native.look?.(id ?? "list", scope.signal);
        return (changed as NativeSession[] | undefined) ?? found;
      },
    );
    t.mock.method(
      access.removal!,
      "remove",
      async (scope: SessionScope, id: string, revision?: string) => {
        native.removals.push(id);
        const data = native.data.has(id);
        assert.equal(revision, data ? undefined : "revision " + id);
        assert.equal(listed(scope.cwd, id).length, data ? 0 : 1);
        await native.remove?.(id);
        native.stored.delete(id);
        native.data.delete(id);
      },
    );
    t.mock.method(access.removal!, "remains", (_: string, id: string) =>
      native.unreadable.has(id)
        ? "session"
        : native.data.has(id)
          ? "data"
          : undefined,
    );
  }

  function newProject(name: string) {
    const cwd = join(dirname(project), name);
    mkdirSync(cwd);
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    git(cwd, "init", "-q", "-b", "dev");
    for (const [key, value] of [
      ["user.name", "Test"],
      ["user.email", "example@example.invalid"],
      ["commit.gpgSign", "false"],
    ])
      git(cwd, "config", key, value);
    writeFileSync(join(cwd, "file"), "source");
    writeFileSync(join(cwd, ".gitignore"), "ignored\n");
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "initial");
    return cwd;
  }
  function create(title: string, cwd: string, fields: Partial<Subject> = {}) {
    const s: Subject = {
      id: uuid(),
      adapter: "claude",
      session: uuid(),
      generation: uuid(),
      profile,
      cwd,
      key: cwd,
      turns: 1,
      resume: true,
      title,
      ...fields,
    };
    f.db.create(s);
    return s;
  }
  // A settled job in its own worktree, allocated by the daemon's own code.
  async function job(s: Subject, parent: string, fields: Partial<Run> = {}) {
    const { capture } = await import("../src/modules/worktrees/index.ts");
    const r: Run = {
      id: uuid(),
      subject: s.id,
      parent,
      category: "code",
      status: "queued",
      text: "Job",
      member: { name: "work", after: [], resources: [] },
      source: capture(s),
      ...fields,
    };
    f.db.put("runs", r);
    const owner = f.dispatcher.worktrees;
    owner.ensure(r, s);
    for (let n = 0; f.db.run(r.id).checkout?.state !== "ready"; n++) {
      if (n > 500) throw Error("No worktree");
      await delay(10);
    }
    const ready = f.db.run(r.id);
    ready.status = "failed";
    ready.checkout!.state = "retained";
    f.db.put("runs", ready);
    const { checkout } = ready;
    return {
      run: r.id,
      path: pathOf(checkout!),
      directory: checkout!.directory,
      branch: checkout!.branch,
    };
  }

  async function seed(title: string, word: string, waiting = false) {
    const cwd = newProject(title.toLowerCase());
    const s = create(title, cwd);
    const ids = [s.id, s.session, s.generation!];
    const use = (key: string = uuid()) => {
      ids.push(key);
      return key;
    };
    const request = `request ${title}`;
    const { runId } = f.db.once(request, `hash ${word}`, () =>
      f.db.enqueue(s, `${word} request`, true),
    ) as { runId: string };
    use(runId);
    const attempt = use();
    const run = f.db.run(runId);
    Object.assign(run, {
      attempt,
      generation: s.generation,
      session: s.session,
    });
    f.db.put("attempts", {
      id: attempt,
      run: runId,
      generation: s.generation,
      started: 1,
      finished: 2,
      progress: word,
    });
    // A public reply that entered both transcripts while the turn ran.
    write(
      `workers/${attempt}.interim`,
      JSON.stringify({
        attempt,
        id: attempt + ":0",
        at: Date.now(),
        commandIds: [attempt],
        text: `${word} reply`,
        truncated: false,
      }),
    );
    run.status = "running";
    syncTimeline(f.db, run, false);
    const posted = use(run.interimReply!.readId!);
    assert.equal(
      f.db.snapshot().entries.filter((e) => e.id === posted).length,
      2,
    );
    // One job by a private executor and two in worktrees.
    const child = use();
    const work = use();
    const executorSession = use();
    f.db.put("runs", {
      id: child,
      subject: s.id,
      parent: runId,
      attempt: work,
      status: "running",
      text: `${word} job`,
      executor: "impl",
      executorSession,
    } satisfies Run);
    f.db.put("attempts", { id: work, run: child, started: 1, finished: 2 });
    finish(f.db, f.db.run(child), "completed", `${word} job result`);
    const clean = await job(s, runId);
    const unmerged = await job(s, runId);
    writeFileSync(join(unmerged.path, "file"), word + " change");
    git(unmerged.path, "commit", "-qam", word + " work");
    use(clean.run);
    use(unmerged.run);
    finish(f.db, run, "completed", `${word} result`);
    const input = use();
    f.db.put("inputs", {
      id: input,
      subject: s.id,
      run: runId,
      text: `${word} correction`,
      status: "delivered",
    });
    f.db.once(`append ${title}`, "hash", () => ({ inputId: input }));
    const parked = use();
    f.db.put("sessions", {
      id: `binding:${s.id}:codex`,
      subject: s.id,
      adapter: "codex",
      session: parked,
      generation: use(),
      profile: catalog.get("codex").sessions!.profile(),
      resume: true,
      turns: 1,
      seed: word,
    } as Binding & { id: string; subject: string });
    const archived = use();
    f.db.put("sessions", {
      id: archived,
      subject: s.id,
      adapter: "claude",
      session: archived,
      generation: use(),
      profile,
      resume: true,
      turns: 3,
      reason: `${word} rotated`,
    } as Binding & { id: string; subject: string });
    const sessions = [s.session, archived, parked];
    native.add(s, cwd);
    native.add({ adapter: "claude", session: archived }, cwd);
    native.add({ adapter: "codex", session: parked }, cwd);
    // The console turn that sent the request and mirrors its result.
    const turn = f.stage.accept(`${title}: ${word} please`).exchangeId;
    const x = f.db.get<{ id: string }>("exchanges", turn);
    f.db.put("exchanges", {
      ...x,
      status: "done",
      kind: "dispatch",
      subject: s.id,
      run: runId,
      answer: `${word} dispatched`,
      sources: [turn],
    } as typeof x);
    f.db.entry("main", "Console", `${word} dispatched`, turn);
    f.db.once("ms:" + turn, word, () => ({ subjectId: s.id, runId }));
    f.db.db
      .prepare("UPDATE main_summary SET summary=summary||?")
      .run(` ${word} summary`);
    // Usage records keep their attempt and hold no text.
    f.db.db
      .prepare("INSERT INTO executor_state VALUES(?,?)")
      .run("usage-" + title, JSON.stringify({ attempt: work, tokens: 5 }));

    for (const id of [attempt, work]) {
      for (const ext of extensions)
        write(`workers/${id}.${ext}`, `${word} ${ext}`);
      write(`workers/${id}.pid`, JSON.stringify({ pid: 0, note: word }));
      const socket = createServer();
      socket.listen(join(home, "workers", id + ".sock"));
      await once(socket, "listening");
      t.after(() => socket.close());
    }
    write(`instructions/${runId}/delegation.md`, word);
    write(`drafts/draft-${s.id}.json`, word);
    write(`drafts/draft-${s.id}.${uuid()}.tmp`, word);
    const log = `executors/pi/impl/sessions/2026-01-01_${executorSession}.jsonl`;
    write(log, `{"id":"${executorSession}","text":"${word}"}\n`);
    const scratch = f.dispatcher.scratch.allocate(work, child)!;
    assert(scratch);
    mkdirSync(join(scratch, "build"));
    writeFileSync(join(scratch, "build", "log"), word);
    if (waiting) {
      const { runId } = f.db.enqueue(f.db.subject(s.id), `${word} next`, true);
      const r = f.db.run(use(runId));
      r.question = `Keep the ${word} format?`;
      r.questionId = use();
      finish(f.db, r, "waiting", r.question);
      const held = use();
      f.db.put("inputs", {
        id: held,
        subject: s.id,
        run: runId,
        text: `${word} later`,
        status: "held",
      });
      f.db.put("runs", { ...f.db.run(runId), queuedTurns: [held] });
      use(f.db.enqueue(f.db.subject(s.id), `${word} queued`).runId);
      const quota = f.db.run(
        use(f.db.enqueue(f.db.subject(s.id), `${word} quota`).runId),
      );
      f.db.put("runs", { ...quota, status: "waiting_quota" });
    }
    for (const n of f.db.pendingNotices(true))
      if (n.subject === s.id) use(n.id);
    return {
      s: f.db.subject(s.id),
      word,
      ids,
      runId,
      child,
      attempt,
      work,
      executorSession,
      log,
      scratch,
      clean,
      unmerged,
      request,
      sessions,
    };
  }
  type Seeded = Awaited<ReturnType<typeof seed>>;

  // Every row in every table, including indexes and leftovers in no table.
  // The hourly clock of the archive names nobody and moves on its own.
  function rows() {
    const sql = f.db.db;
    return sql
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name<>'archive_check'",
      )
      .all()
      .flatMap(({ name }) =>
        sql
          .prepare(`SELECT * FROM "${name}"`)
          .all()
          .map((row) => name + " " + JSON.stringify(row)),
      );
  }
  const mentions = (
    text: string,
    { ids, word }: Pick<Seeded, "ids" | "word">,
  ) => [word, ...ids].filter((key) => text.includes(key));
  // What Aeolus still stores about a conversation.
  const recorded = (c: Pick<Seeded, "ids" | "word">) =>
    rows().filter((row) => mentions(row, c).length);
  const stored = (c: Pick<Seeded, "ids" | "word">) =>
    [...stateFiles()].filter(
      ([name, text]) => mentions(name + "\n" + text, c).length,
    );

  // Run the background work of the daemon without starting any run. The ID
  // of a native session that could remain stays reserved.
  const unfinished = () =>
    f.db.db
      .prepare(
        "SELECT * FROM deletion_journal WHERE kind<>'session' OR body<>'{}'",
      )
      .all();
  let time = Date.now();
  const clock = () => (time += 1000);
  async function settle(done = () => !unfinished().length) {
    for (let n = 0; n < 400; n++) {
      const { deletions, scratch, worktrees } = f.dispatcher;
      const now = clock();
      deletions.tick(now);
      scratch.tick(now);
      await scratch.drain();
      worktrees.tick(now);
      if (done()) return;
      await delay(10);
    }
    throw Error("Unfinished deletion");
  }
  const notices = () =>
    f.db.pendingNotices().filter((n) => n.subject === "main");
  const message = (n: Notice) =>
    f.db.snapshot().entries.find((e) => e.id === n.id)!.text;
  // The local interface over a real connection.
  async function http(path: string, body?: object | string) {
    const server = httpServer(application(f.dispatcher, true));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/v1/${path}`, {
        method: body === undefined ? "GET" : "POST",
        body: typeof body === "object" ? JSON.stringify(body) : body,
      });
      return { status: response.status, body: (await response.json()) as any };
    } finally {
      server.close();
      server.closeAllConnections();
    }
  }
  async function preview(s: Pick<Subject, "id">) {
    const { status, body } = await http(`subjects/${s.id}/deletion`);
    assert.equal(status, 200, body.error);
    return body as DeletionPreview;
  }
  const remove = (s: Pick<Subject, "id">, body: object) =>
    http(`subjects/${s.id}/delete`, { requestId: uuid(), ...body });
  // The user confirms in the console.
  async function confirm(s: Subject) {
    const x = await f.ask("Delete " + s.title);
    assert.equal(x.kind, "confirm", x.answer);
    const q = notices().find((n) => n.source === x.id)!;
    const { exchangeId } = f.answer(q, { decision: "approve" });
    return f.done(exchangeId!);
  }
  return {
    f,
    catalog,
    native,
    profile,
    newProject,
    create,
    job,
    seed,
    recorded,
    stored,
    clock,
    settle,
    unfinished,
    notices,
    message,
    confirm,
    http,
    preview,
    remove,
    rows,
  };
}
