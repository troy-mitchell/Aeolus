import { strict as assert } from "node:assert";
import { test, type TestContext } from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { consoleFixture, call, project } from "./console-fixture.ts";
import { infer } from "../src/modules/mainstage/inference.ts";
import { ModelService } from "../src/modules/models/index.ts";
import { consoleProfile } from "../src/modules/profiles/index.ts";
import { loadModels } from "../src/core/models.ts";

function profile(t: TestContext) {
  const dir = mkdtempSync("/tmp/aeolus-console-skills-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const role of ["console", "work"]) {
    mkdirSync(join(dir, role));
    writeFileSync(join(dir, role, "AGENTS.md"), role + " preferences");
  }
  function add(name: string, body: string, role = "console") {
    const path = join(dir, role, "skills", name);
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, "SKILL.md"),
      "---\nname: " +
        name +
        "\ndescription: Instructions for " +
        name +
        "\n---\n" +
        body,
    );
    return path;
  }
  const first = add("brief", "Summarize tradeoffs.");
  add("review", "Review the schedule.");
  add("compiler", "Build the project.", "work");
  return { dir, first };
}
const select = (exchangeId: string, skill = "brief") =>
  call("load_console_skill", { exchangeId, skill });

test("a console skill loads for its own fork only and merges one original exchange", async (t) => {
  const { dir, first } = profile(t);
  const waiting = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const f = consoleFixture(
    t,
    async (req, id) => {
      if (
        req.text === "explain" &&
        req.tools.some((t) => t.name === "load_console_skill")
      ) {
        started.resolve();
        await waiting.promise;
        return select(id);
      }
      return { text: "Reply to " + req.text };
    },
    { dir },
  );
  const a = f.ask("explain");
  await started.promise;
  assert.equal((await f.ask("hello")).answer, "Reply to hello");
  waiting.resolve();
  assert.equal((await a).answer, "Reply to explain");
  assert.equal(f.requests.length, 3);
  const [initial, parallel, last] = f.requests;
  for (const request of [initial, parallel]) {
    assert.match(request.system, /Instructions for brief/);
    assert.match(request.system, /Instructions for review/);
    assert.doesNotMatch(
      request.system,
      /Summarize tradeoffs|Review the schedule/,
    );
  }
  for (const request of f.requests) {
    assert.match(request.system, /console preferences/);
    assert.doesNotMatch(
      JSON.stringify(request),
      /work preferences|Build the project|compiler/,
    );
  }
  assert.equal(last.history, initial.history);
  assert.equal(last.text, initial.text);
  assert.match(last.system, /Summarize tradeoffs/);
  assert.doesNotMatch(last.system, /Review the schedule/);
  assert(!last.tools.some((t) => t.name === "load_console_skill"));
  assert.equal(
    f.db.db.prepare("SELECT count(*) AS n FROM exchanges").get()!.n,
    2,
  );
  rmSync(first, { recursive: true });
  f.restart();
  await f.ask("later");
  const next = f.requests.at(-1)!;
  assert.doesNotMatch(next.system, /Instructions for brief/);
  assert.doesNotMatch(
    next.history,
    /Summarize tradeoffs|load_console_skill|console preferences/,
  );
});

test("replacing a skill body during selection affects only the next exchange", async (t) => {
  const { dir, first } = profile(t);
  const selected = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const f = consoleFixture(
    t,
    async (request, id) => {
      if (request.text === "waiting") {
        selected.resolve();
        await resume.promise;
        return select(id);
      }
      if (request.tools.some((tool) => tool.name === "load_console_skill"))
        return select(id);
      assert.match(request.system, /Revised instructions/);
      return { text: "Updated" };
    },
    { dir },
  );
  const waiting = f.ask("waiting");
  await selected.promise;
  const replacement = join(first, "replacement");
  writeFileSync(
    replacement,
    "---\nname: brief\ndescription: Instructions for brief\n---\nRevised instructions.",
  );
  renameSync(replacement, join(first, "SKILL.md"));
  try {
    assert.equal((await f.ask("continue")).answer, "Updated");
  } finally {
    resume.resolve();
  }
  assert.match((await waiting).answer!, /skill changed/);
  assert.equal(f.requests.filter((r) => r.text === "waiting").length, 1);
  assert.equal(f.requests.length, 3);
});

test("skill selection cannot replace the user's task or issue a second dispatch", async (t) => {
  const { dir } = profile(t);
  const f = consoleFixture(
    t,
    (req, id) =>
      req.kind === "title"
        ? { text: "Inspect changes" }
        : req.tools.some((t) => t.name === "load_console_skill")
          ? select(id)
          : call("dispatch_to_subject", {
              exchangeId: id,
              newTopic: { title: "Inspect changes", cwd: project },
            }),
    { dir },
  );
  const text = "Inspect changes in " + project;
  const result = await f.ask(text);
  assert(result.run, result.answer);
  assert.equal(f.db.run(result.run).text, text);
  assert.equal(f.requests.filter((r) => r.kind === "turn").length, 2);
  assert.equal(f.db.db.prepare("SELECT count(*) AS n FROM runs").get()!.n, 1);
  f.stage.tick();
  for (const r of f.requests.filter((r) => r.kind !== "turn"))
    assert.doesNotMatch(r.system, /console preferences|tradeoffs/);
});

test("a skill proposal must identify one known name on the active exchange", async (t) => {
  const { dir } = profile(t);
  const f = consoleFixture(
    t,
    (r, id) => {
      if (r.text === "wrong") return select("stale");
      if (r.text === "path") return select(id, "../work");
      if (r.text === "extra")
        return call("load_console_skill", {
          exchangeId: id,
          skill: "brief",
          action: "dispatch",
        });
      return select(id);
    },
    { dir },
  );
  for (const text of ["wrong", "path", "extra", "recursive"])
    assert.equal((await f.ask(text)).kind, "failed");
  assert.equal(f.requests.length, 5);
  assert.equal(f.db.db.prepare("SELECT count(*) AS n FROM runs").get()!.n, 0);
});

test("console context checks include both the skill catalog and selected instructions", async (t) => {
  const { dir, first } = profile(t);
  writeFileSync(
    join(first, "SKILL.md"),
    "---\nname: brief\ndescription: Long\n---\n" + "x".repeat(60000),
  );
  const f = consoleFixture(t, (_, id) => select(id), { dir });
  assert.match((await f.ask("first")).answer!, /skill exceeds/);
  assert.equal(f.requests.length, 1);
  writeFileSync(join(dir, "console/AGENTS.md"), "x".repeat(60000));
  assert.match((await f.ask("second")).answer!, /context/);
  assert.equal(f.requests.length, 1);
});

test("summaries stay tool-free and cancellation prevents a second inference", async (t) => {
  const { dir } = profile(t);
  const profileData = consoleProfile(dir);
  const controller = new AbortController();
  const settings = loadModels(dir, {
    fast: { model: "fixture", baseUrl: "https://example.invalid" },
  }).fast;
  const service = new ModelService(
    new Map([
      [
        "openai-compatible",
        async () => ({
          async infer({ model }, req) {
            if (req.kind === "summary") {
              assert.deepEqual(req.tools, []);
              assert.doesNotMatch(req.system, /preferences|brief/);
              return { model, output: { text: "Compact summary" } };
            }
            controller.abort();
            return { model, output: select("request") };
          },
        }),
      ],
    ]),
  );
  assert.equal(
    (
      await infer(
        service,
        settings,
        "summarize",
        undefined,
        "",
        false,
        profileData,
      )
    ).name,
    "direct",
  );
  await assert.rejects(
    infer(
      service,
      settings,
      "test",
      "request",
      "",
      false,
      profileData,
      controller.signal,
    ),
    /cancelled/,
  );
  assert.equal(service.totals.calls, 2);
});
