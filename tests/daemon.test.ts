import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { calls, setup } from "./fixture.ts";

test("the optional message marker survives restart independently of language", async (t) => {
  const { api, close, dir, restart } = await setup({
    ui: { messageMarkerColor: "#09ffE3" },
  });
  t.after(close);
  const view = await api();
  assert.equal(view.messageMarkerColor, "#09ffE3");
  assert.equal(view.language, "en");
  writeFileSync(dir + "/config/config.json", '{"ui":{"language":"zh-CN"}}');
  await restart();
  const restored = await api();
  assert.equal(restored.language, "zh-CN");
  assert(!("messageMarkerColor" in restored));
});

test("native input keeps one run across restart and defers rotation until idle", async (t) => {
  const { dir, follow, api, until, restart, close, cwd } = await setup();
  t.after(close);
  const a = await follow("hold");
  const path = "subjects/" + a.subjectId;
  const before = await until((s) => s.runs[0].progress === "read");
  const b = await api(path + "/send", { text: "another" });
  assert.equal(b.runId, a.runId);
  await until((s) => s.inputs[0].status === "completed");
  await api(path + "/rotate", {});
  await restart();
  writeFileSync(dir + "/release-hold", "");
  const done = await until(
    (s) =>
      s.runs[0].status === "completed" &&
      s.subjects[0].session !== before.subjects[0].session,
  );
  assert.equal(done.runs.length, 1);
  assert.deepEqual(
    done.inbox.map((i: any) => i.text),
    ["ok hold"],
  );
  assert.deepEqual(
    done.entries.find((e: any) => e.text === "ok another").commandIds,
    [b.inputId],
  );
  assert.deepEqual(
    done.entries.find((e: any) => e.text === "ok hold").commandIds,
    [done.runs[0].attempt],
  );
  assert.equal(calls(cwd).length, 2);
  assert.equal(new Set(calls(cwd).map((c) => c.session_id)).size, 1);
  assert(done.entries.some((e: any) => e.text === "ok another"));
  await api(path + "/send", { text: "next" });
  await until((s) => s.runs[1].status === "completed");
  assert.match(calls(cwd)[2].input, /Handoff.*|previous/);
  assert(calls(cwd)[2].input.includes("another"));
  await api(path + "/rotate", {});
  await api(path + "/send", { text: "third" });
  await until((s) => s.runs[2].status === "completed");
  const seed = calls(cwd)[3].input;
  const packet = JSON.parse(
    seed.split("]\n")[1].split("\nCurrent request:")[0],
  );
  assert(packet.records.some((e: any) => e.text === "ok another"));
  assert.deepEqual(
    packet.records
      .filter((e: any) => e.origin === "user")
      .map((e: any) => e.text),
    ["hold", "another", "next"],
  );
});
test("a stale stop cannot cancel a later attempt of the same run", async (t) => {
  const f = await setup();
  t.after(f.close);
  const { runId } = await f.follow("ask");
  const path = "runs/" + runId;
  const before = (await f.until((s) => s.runs[0].status === "waiting")).runs[0];
  await f.api(path + "/answer", {
    questionId: before.questionId,
    text: "block",
  });
  const current = (
    await f.until(
      (s) =>
        s.runs[0].status === "running" && s.runs[0].attempt !== before.attempt,
    )
  ).runs[0];
  assert.equal(current.id, before.id);
  for (const guard of [
    { expectedAttempt: before.attempt },
    { expectedAttempt: null },
    { expectedAttempt: current.attempt, expectedStatus: before.status },
    { expectedAttempt: before.attempt, expectedStatus: before.status },
  ]) {
    await assert.rejects(f.api(path + "/cancel", guard), /Run changed/);
    const still = (await f.api()).runs[0];
    assert.equal(still.attempt, current.attempt);
    assert.equal(still.status, "running");
    assert(!still.cancel);
  }
  const stop = {
    requestId: "stop-current",
    expectedAttempt: current.attempt,
    expectedStatus: current.status,
  };
  const receipt = await f.api(path + "/cancel", stop);
  await f.until((s) => s.runs[0].status === "cancelled");
  assert.deepEqual(await f.api(path + "/cancel", stop), receipt);
});

test("answers consume a single question, cancellation and manual rotation", async (t) => {
  const { follow, api, until, close, cwd } = await setup();
  t.after(close);
  const a = await follow("ask");
  const v = await until((s) => s.runs[0].status === "waiting");
  const path = "subjects/" + a.subjectId,
    answer = "runs/" + a.runId + "/answer";
  const questionId = v.runs[0].questionId;
  assert.equal(v.inbox.length, 1);
  assert.equal(v.inbox[0].questionId, questionId);
  await assert.rejects(api("inbox/" + v.inbox[0].id + "/read", {}), /response/);
  const r = await api(path + "/send", { text: "more" });
  assert.equal(r.delivery, "rejected");
  await assert.rejects(api(answer, { text: "first", questionId: "stale" }));
  await api(answer, { text: "reject-answer", questionId });
  const again = await until((s) => s.runs[0].status === "waiting");
  assert.equal(again.runs[0].questionId, questionId);
  assert.equal(again.inbox.length, 1);
  assert.equal(again.inbox[0].questionId, questionId);
  assert.notEqual(again.inbox[0].id, v.inbox[0].id);
  assert(
    again.events.some(
      (e: any) => e.topic === "run.answer_queued" && e.entity === a.runId,
    ),
  );
  assert.equal(again.runs[0].answer, undefined);
  assert(
    again.entries.some(
      (e: any) => e.role === "Not delivered" && e.text === "reject-answer",
    ),
  );
  await api(answer, { text: "ok", questionId });
  await assert.rejects(api(answer, { text: "twice", questionId }));
  await until((s) => s.runs[0].status === "completed");
  assert(calls(cwd)[1].args.includes("--resume"));
  await api(path + "/rotate", {});
  await api(path + "/send", { text: "after rotation" });
  await until((s) => s.runs[1].status === "completed");
  assert.doesNotMatch(calls(cwd).at(-1).input, /reject-answer/);
  assert.notEqual((await api()).subjects[0].session, v.subjects[0].session);
  const c = await follow("block");
  await until((s) => s.runs[2].progress);
  const d = await follow("block");
  const concurrent = await until((s) => s.runs[3].progress);
  assert.equal(concurrent.runs[2].status, "running");
  assert.equal(concurrent.runs[3].status, "running");
  assert.notEqual(concurrent.runs[2].attempt, concurrent.runs[3].attempt);
  assert(concurrent.runs[2].activityAt >= concurrent.runs[2].started);
  await api("runs/" + d.runId + "/cancel", {});
  await until((s) => s.runs[3].status === "cancelled");
  assert.equal((await api()).runs[2].status, "running");
  await api("runs/" + c.runId + "/cancel", {});
  await until((s) =>
    s.runs.slice(2).every((r: any) => r.status === "cancelled"),
  );
});
test("an unconfigured console rejects new work and overrides", async (t) => {
  const { api, close, cwd } = await setup({ models: undefined });
  t.after(close);
  await assert.rejects(api("subjects", { cwd, text: "work" }), /not found/);
  for (const body of [
    { cwd },
    { architectId: "codex" },
    { adapter: "claude" },
    { model: "abc" },
    { mode: "whatever" },
    { requestId: "ms:aaa" },
  ])
    await assert.rejects(api("mainstage/send", { text: "no", ...body }));
  await assert.rejects(
    api("mainstage/send", { text: "no", effort: "high" }),
    /cannot be overridden/,
  );
  await assert.rejects(api("mainstage/send", { text: "hey" }));
  await assert.rejects(api("subjects/absent/send", { text: "nothing" }));
  await assert.rejects(api("runs/bad"));
  await assert.rejects(api("architects"));
  assert.equal((await api()).subjects.length, 0);
  assert.equal((await api("health")).ok, true);
});

test("SSE replays by cursor and reports native receipt states after a real send", async (t) => {
  const { request } = await import("node:http");
  const { follow, api, until, dir, close, cwd } = await setup();
  t.after(close);
  const stream = (cursor?: number) =>
    new Promise<string>((resolve, reject) => {
      const q = request(
        {
          socketPath: dir + "/state/aeolusd.sock",
          path: "/v1/events/stream",
          headers:
            cursor === undefined ? {} : { "Last-Event-ID": String(cursor) },
        },
        (res) => {
          let raw = "";
          res.on("data", (chunk) => {
            raw += chunk;
            if (raw.includes("data: ") || res.statusCode === 400) {
              resolve(raw);
              res.destroy();
            }
          });
        },
      );
      q.on("error", reject);
      q.setTimeout(4000, () => q.destroy(Error("no event")));
      q.end();
    });
  assert.match(await stream(-1), /invalid cursor/);
  const first = await follow("hold");
  await until((s) => s.runs[0].progress === "read");
  assert.match(await stream(), /run.queued/);
  const message = { requestId: "append-once", text: "second" };
  const path = "subjects/" + first.subjectId + "/send";
  const r = await api(path, message);
  assert.deepEqual(await api(path, message), r);
  await assert.rejects(
    api(path, { ...message, text: "duplicate" }),
    /conflict/,
  );
  // The run may end only after the client took the second message.
  await until((s) => s.inputs[0]?.status === "completed");
  writeFileSync(dir + "/release-hold", "");
  await until((s) => s.runs[0].status === "completed");
  assert.equal(calls(cwd).length, 2);
  assert.equal((await api("runs/" + first.runId)).result, "ok hold");
  await assert.rejects(api("mainstage/send", { text: "x".repeat(129000) }));
});

test("preflight failures keep the original pending question and never launch an oversized reply", async (t) => {
  const { follow, api, until, cwd, close } = await setup({
    contextWindow: 400,
    models: {
      fast: {
        baseUrl: "http://localhost",
        model: "test",
        apiKeyEnv: "AEOLUS_TEST_SECRET",
      },
    },
  });
  t.after(close);
  await assert.rejects(
    api("mainstage/send", { text: "a".repeat(129000) }),
    /too large/,
  );
  const a = await follow("ask");
  const q = (await until((s) => s.runs[0].status === "waiting")).runs[0]
    .questionId;
  await api("runs/" + a.runId + "/answer", {
    questionId: q,
    text: "✓".repeat(400),
  });
  const v = await until((s) => s.runs[0].status === "waiting");
  assert.equal(v.runs[0].questionId, q);
  assert(
    v.entries.some((e: any) =>
      e.text.includes("exceeds the architect context"),
    ),
  );
  assert.equal(calls(cwd).length, 1);
  assert.equal(calls(cwd)[0].secret, false);
  assert.doesNotMatch(calls(cwd)[0].system, /No Aeolus assignments/);
  assert.match(calls(cwd)[0].system, /AGENTS.md/);
  await api("runs/" + a.runId + "/answer", { questionId: q, text: "yes" });
  await until((s) => s.runs[0].status === "completed");
});

test("unknown commands and missing request targets fail before dispatch", async () => {
  const { api } = await import("../src/server/http.ts");
  const server = api({} as import("../src/control/dispatcher.ts").Dispatcher);
  for (const url of [undefined, "/v1/subjects/id/replace"]) {
    const response = Promise.withResolvers<number>();
    server.emit(
      "request",
      { method: "POST", url },
      {
        writeHead: (status: number) => response.resolve(status),
        end: () => {},
      },
    );
    assert.equal(await response.promise, 404);
  }
});

test("Codex steers the active turn across daemon restart without launching a second writer", async (t) => {
  const { follow, dir, cwd, api, until, close, restart } = await setup({
    architect: { adapter: "codex" },
  });
  t.after(close);
  const { writeFileSync, readFileSync } = await import("node:fs");
  writeFileSync(
    dir + "/codex",
    "#!/usr/bin/env node\n" + readFileSync("tests/fixtures/codex.cjs", "utf8"),
    { mode: 0o700 },
  );
  const run = await follow("slow");
  await until((s) => s.runs[0].progress === "commandExecution");
  await restart();
  const more = await api("subjects/" + run.subjectId + "/send", {
    text: "also check this",
  });
  assert.equal(more.runId, run.runId);
  const done = await until((s) => s.runs[0].status === "completed");
  assert.equal(done.inputs[0].status, "completed");
  assert(
    done.entries.some((entry: any) => entry.commandIds?.includes(more.inputId)),
  );
  assert.equal(
    readFileSync(cwd + "/codex-calls", "utf8")
      .trim()
      .split("\n").length,
    1,
  );
});

test("a live worker keeps its model across restart and upgrades the next resume without losing context", async (t) => {
  const f = await setup({
    architect: {
      adapter: "claude",
      models: { claude: "claude-first" },
      efforts: { claude: "high" },
    },
  });
  t.after(f.close);
  const file = f.dir + "/config/config.json";
  const config = JSON.parse(readFileSync(file, "utf8"));
  const { subjectId } = await f.follow("native-wait");
  const path = "subjects/" + subjectId;
  const first = await f.until((s) => s.runs[0]?.nativeQuotaRetryAt > 0);
  const id = first.subjects[0].session;
  const generation = first.subjects[0].generation;
  assert.equal(first.subjects[0].model, "claude-first");
  config.architect.models.claude = "claude-next";
  config.architect.efforts.claude = "xhigh";
  writeFileSync(file, JSON.stringify(config));
  await f.restart();
  const live = await f.api();
  assert.equal(live.runs[0].attempt, first.runs[0].attempt);
  assert.equal(live.subjects[0].model, "claude-first");
  assert.equal(calls(f.cwd).length, 1);
  writeFileSync(f.cwd + "/available", "");
  const idle = await f.until((s) => s.runs[0]?.status === "completed");
  assert.equal(idle.subjects[0].model, "claude-next");
  const next = async (text: string) => {
    const { runId } = await f.api(path + "/send", { text });
    const result = await f.until(
      (s) => s.runs.find((r: any) => r.id === runId)?.status === "completed",
    );
    return result.subjects[0];
  };
  const resumed = await next("same thread");
  assert.equal(resumed.session, id);
  assert.equal(resumed.generation, generation);
  assert.equal(resumed.model, "claude-next");
  const [a, b] = calls(f.cwd);
  assert.equal(a.args[a.args.indexOf("--model") + 1], "claude-first");
  assert.equal(b.args[b.args.indexOf("--model") + 1], "claude-next");
  assert.equal(b.args[b.args.indexOf("--effort") + 1], "xhigh");
  assert.equal(b.args[b.args.indexOf("--resume") + 1], id);
  assert.equal(b.input, "same thread");
  await f.api(path + "/rotate", {});
  await f.until((s) => s.subjects[0].session !== id);
  const rotated = await next("after rotation");
  assert.notEqual(rotated.session, id);
  assert(calls(f.cwd)[2].args.includes("claude-next"));
  delete config.architect.models;
  writeFileSync(file, JSON.stringify(config));
  await f.restart();
  const unpinned = await next("use native selection");
  assert.equal(unpinned.model, null);
  assert.equal(unpinned.session, rotated.session);
  assert(!calls(f.cwd)[3].args.includes("--model"));
  assert.equal(calls(f.cwd).length, 4);
});

test("changing the default architect preserves identities and resolves every resumed model independently", async (t) => {
  const { router } = await import("./router-fixture.ts");
  const service = await router();
  t.after(service.close);
  const { dir, cwd, api, until, restart, close } = await setup({
    models: service.models,
    architect: { adapter: "claude", model: "original-model" },
  });
  t.after(close);
  writeFileSync(
    dir + "/codex",
    "#!/usr/bin/env node\n" + readFileSync("tests/fixtures/codex.cjs", "utf8"),
    { mode: 0o700 },
  );
  const create = async (n: number) => {
    const { exchangeId } = await api("mainstage/send", {
      text: "New task " + n + " in " + cwd,
    });
    const snapshot = await until((s) => s.runs[n]?.status === "completed");
    const subject = snapshot.subjects[n];
    assert.equal(
      snapshot.exchanges.find((x: any) => x.id === exchangeId).subject,
      subject.id,
    );
    return subject;
  };
  const first = await create(0);
  assert.equal(first.adapter, "claude");
  assert.equal(first.model, "original-model");
  writeFileSync(
    dir + "/config/config.json",
    JSON.stringify({
      models: service.models,
      architect: { adapter: "codex", model: "next-model" },
    }),
  );
  await restart();
  const second = await create(1);
  assert.equal(second.adapter, "codex");
  assert.equal(second.model, "next-model");
  await assert.rejects(
    api("subjects/" + first.id + "/send", {
      text: "switch",
      architectId: "codex",
    }),
    /overridden/,
  );
  writeFileSync(
    dir + "/config/config.json",
    JSON.stringify({
      models: service.models,
      architect: {
        adapter: "codex",
        models: { codex: "codex-upgrade", claude: "claude-upgrade" },
      },
    }),
  );
  await restart();
  for (const subject of [first, second]) {
    const { runId } = await api("subjects/" + subject.id + "/send", {
      text: "continue",
    });
    await until((s) =>
      s.runs.some((r: any) => r.id === runId && r.status === "completed"),
    );
  }
  const commands = readFileSync(cwd + "/codex-calls", "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(commands[0].model, "next-model");
  assert.equal(commands[1].method, "thread/resume");
  assert.equal(commands[1].threadId, commands[0].threadId);
  assert.equal(commands[1].model, "codex-upgrade");
  const [initial, resumed] = calls(cwd);
  assert(initial.args.includes("original-model"));
  assert(resumed.args.includes("claude-upgrade"));
  assert(resumed.args.includes("--resume"));
  assert.equal(resumed.session_id, initial.session_id);
});

test("a full project report survives restart while Pi receives only its conclusion", async (t) => {
  const { router } = await import("./router-fixture.ts");
  const service = await router();
  t.after(service.close);
  const { cwd, api, until, restart, close } = await setup({
    models: service.models,
  });
  t.after(close);
  await api("mainstage/send", { text: "Review long-report in " + cwd });
  await until((s) => s.runs[0]?.status === "completed");
  await restart();
  await api("mainstage/send", { text: "New task in " + cwd });
  const snapshot = await until((s) => s.runs[1]?.status === "completed");
  const report = "Full review " + "x".repeat(5000) + " end of review";
  for (const id of ["main", snapshot.subjects[0].id]) {
    assert(
      snapshot.entries.some((e: any) => e.subject === id && e.text === report),
    );
  }
  const routes = service.requests.filter((request) => request.tools?.length);
  assert.equal(routes.length, 2);
  for (const request of service.requests.filter((r) => !r.tools?.length)) {
    assert.match(request.messages[0].content, /conversation title/);
    assert.equal(request.messages.length, 2);
    assert(!JSON.stringify(request.messages).includes("end of review"));
  }
  const messages = JSON.stringify(routes[1].messages);
  assert.match(messages, /Two fixes recommended/);
  assert.doesNotMatch(messages, /Full review|xxxxx|end of review/);
});

test("a console directory answer reaches the architect once after daemon restart", async (t) => {
  const { router } = await import("./router-fixture.ts");
  const service = await router();
  t.after(service.close);
  const { cwd, api, until, restart, close } = await setup({
    models: service.models,
  });
  t.after(close);
  const text = "Investigate the demo driver";
  const { exchangeId } = await api("mainstage/send", { text });
  await until((s) => s.inbox.some((i: any) => i.questionId === exchangeId));
  await restart();
  const reply = "放到~/project里面";
  await api("mainstage/send", { text: reply });
  const s = await until((s) => s.runs[0]?.status === "completed");
  assert.equal(s.subjects.length, 1);
  assert.equal(s.subjects[0].cwd, cwd);
  assert(!s.inbox.some((i: any) => i.questionId === exchangeId));
  assert.equal(calls(cwd).length, 1);
  assert(calls(cwd)[0].input.includes(text + "\n" + reply));
});
