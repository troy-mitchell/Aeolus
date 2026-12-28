import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import * as web from "../client/compose.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { language, translations } from "../client/text.js";

translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
after(() => language("en"));
const ENDING =
  "End this turn? The client's current and background work stops. Your message runs next.";

function project(run: object = {}, state: object = {}): any {
  return {
    mainstage: true,
    features: { send: ["queue", "interrupt"] },
    profiles: [{ adapter: "claude", effort: "medium" }],
    subjects: [{ id: "p", title: "Parser", cwd: "/work/p", adapter: "claude" }],
    runs: [
      {
        id: "r",
        subject: "p",
        attempt: "a",
        status: "running",
        canInterrupt: true,
        ...run,
      },
    ],
    inbox: [],
    inputs: [],
    entries: [],
    ...state,
  };
}
const closed = { inputClosed: true, canEndAndSend: true };
const question = {
  id: "n",
  subject: "p",
  kind: "question",
  questionId: "q",
  needs: true,
};
const draft = (state: any, text = "go", id = "p") =>
  web.edit(state, id, undefined, text);
const mode = (state: any, key: string) =>
  web.compose(state, "p", true).modes.find((m: any) => m.key === key);

test("the composer names the recipient and the settings its next turn uses", () => {
  const state = project();
  const view = web.compose(state, "p", true);
  assert.deepEqual(
    [view.placeholder, view.recipient, view.enabled, view.note],
    ["Message Parser…", "Claude · medium", true, undefined],
  );
  assert.deepEqual(
    view.modes.map((m: any) => m.label),
    ["Queue", "Interrupt"],
  );
  const [subject] = state.subjects;
  Object.assign(subject, {
    model: "Opus",
    workspacePeers: 2,
    effortPreference: { adapter: "claude", level: "high" },
  });
  const recipient = () => web.compose(state, "p", true).recipient;
  assert.equal(recipient(), "Claude · Opus · high · Other active sessions 2");
  // An effort belongs to the client it was chosen for.
  subject.effortPreference.adapter = "codex";
  subject.workspacePeers = 0;
  assert.equal(recipient(), "Claude · Opus · medium");
  Object.assign(subject, { adapter: "new", model: null });
  assert.equal(recipient(), "new");
  const main = web.compose(state, "main", false);
  assert.deepEqual(
    [main.placeholder, main.recipient, main.enabled, main.modes],
    ["Ask anything across your projects…", "Console", false, []],
  );
});

test("missing setup blocks the console, and a project only where the daemon says so", () => {
  const idle = project({ status: "completed" }, { mainstage: false });
  const blocked = (state: any, id: string) => {
    const { note, enabled } = web.compose(state, id, true);
    assert.equal(enabled, note !== "Setup required");
    return !enabled;
  };
  assert.equal(blocked(idle, "main"), true);
  assert.equal(blocked(idle, "p"), false);
  assert.equal(blocked({ ...idle, features: undefined }, "p"), false);
  idle.features.environment = ["requiresConsole"];
  assert.equal(blocked(idle, "p"), true);
  assert.equal(blocked({ ...idle, inbox: [question] }, "p"), false);
  assert.equal(blocked({ ...idle, runs: project().runs }, "p"), false);
  assert.equal(blocked({ ...idle, mainstage: true }, "main"), false);
});

test("a closed client explains what still delivers a message", () => {
  const notice = "This client no longer accepts input";
  const state = project(closed);
  const view = web.compose(state, "p", true);
  assert.equal(view.placeholder, notice + " · End turn and send · Queue");
  assert.equal(view.enabled, false);
  assert.deepEqual(
    view.modes.map((m: any) => m.confirm),
    [ENDING, undefined],
  );
  assert.deepEqual(web.prepare(state, "p", draft(state)), {
    note: "Draft kept. " + view.placeholder,
  });
  const silent = project({ inputClosed: true }, { features: undefined });
  assert.equal(web.compose(silent, "p", true).placeholder, notice);
  // A question still takes an answer from a client that closed its input.
  const asked = project(closed, { inbox: [question] });
  assert.equal(web.compose(asked, "p", true).enabled, true);
  assert.equal(web.compose(asked, "p", true).placeholder, "Message Parser…");
});

test("a draft stays bound to the question that was open when it was started", () => {
  const asked = project({}, { inbox: [question] });
  const first = draft(asked, "a");
  assert.equal(first.address, '["n","q"]');
  const next = project({}, { inbox: [{ ...question, questionId: "q2" }] });
  const edited = web.edit(next, "p", first, "answer");
  assert.deepEqual(edited, { text: "answer", address: '["n","q"]' });
  const changed = {
    note: "Pending question changed. Clear the draft and try again.",
  };
  for (const state of [next, project()]) {
    assert.deepEqual(web.prepare(state, "p", edited), changed);
    const queue = mode(state, "queue");
    assert.deepEqual(web.prepare(state, "p", edited, queue), changed);
  }
  // Emptying the draft frees it for the question that is open now.
  assert.equal(web.edit(next, "p", edited, ""), undefined);
  assert.equal(draft(next).address, '["n","q2"]');
  // A question that arrives later must not take over an earlier message.
  assert.deepEqual(web.prepare(asked, "p", draft(project())), changed);
  const muted = project({}, { inbox: [{ ...question, muted: true }] });
  assert.equal(draft(muted).address, "");
});

test("a question with an answer on its way asks for nothing more", () => {
  const state = project({ status: "waiting" }, { inbox: [question] });
  const answer = { path: `inbox/${question.id}/answer` };
  const next = web.answered(state, [answer]);
  assert.equal(web.compose(next, "p", true).question, undefined);
  assert.equal(draft(next).address, "");
  // Every other message leaves it open, and the state as it is.
  assert.equal(web.answered(state, [{ path: "subjects/p/send" }]), state);
  assert.equal(web.answered(state, undefined), state);
  assert.notEqual(web.draftKey("p"), web.draftKey("main"));
});

test("a plain message goes to the console, the project or its open question", () => {
  const state = project();
  const request = (state: any, id = "p") =>
    web.prepare(state, id, draft(state, " go ", id));
  assert.deepEqual(request(state), {
    request: { path: "subjects/p/send", body: { text: " go " } },
  });
  assert.equal(request(state, "main").request.path, "mainstage/send");
  for (const text of [undefined, null, { text: " \n", address: "" }])
    assert.deepEqual(web.prepare(state, "p", text), {});
  assert.deepEqual(request(project({ status: "uncertain" })), {
    note: "Needs review",
  });
  assert.deepEqual(
    request(project({ status: "uncertain", clientAlive: true })),
    { note: "Still running, connection lost" },
  );
  const ask = (change: object, subject = "p") => {
    const item = { ...question, subject, ...change };
    return [item, request(project({}, { inbox: [item] }), subject)];
  };
  const answer = {
    request: {
      path: "inbox/n/answer",
      body: { text: " go ", questionId: "q" },
    },
  };
  for (const form of [undefined, { choices: ["A"], custom: true }])
    assert.deepEqual(ask({ form })[1], answer);
  // Text cannot answer a fixed choice or approve anything.
  for (const change of [
    { form: { choices: ["A", "B"] } },
    { kind: "confirmation" },
    { kind: "review" },
  ]) {
    const [item, out] = ask(change);
    assert.deepEqual(out, { question: item });
  }
  // The console answers its own questions in the decision dialog only.
  assert.deepEqual(ask({ kind: "confirmation" }, "main")[1], {
    request: { path: "mainstage/send", body: { text: " go " } },
  });
});

test("a mode sends only to the run, attempt and job it was shown for", () => {
  const state = project();
  const queue = mode(state, "queue");
  assert.deepEqual(web.prepare(state, "p", draft(state), queue), {
    request: {
      path: "subjects/p/send",
      body: {
        text: "go",
        mode: "queue",
        expectedRun: "r",
        expectedAttempt: "a",
      },
      confirm: undefined,
    },
  });
  for (const change of [
    { attempt: "b" },
    { id: "r2" },
    { status: "completed" },
    { cancel: true },
  ])
    assert.deepEqual(
      web.prepare(project(change), "p", draft(state), queue),
      {},
    );
  assert.deepEqual(
    web.prepare(project({}, { features: {} }), "p", draft(state), queue),
    {},
  );
  // A mode reaches the turn even while a question waits for its answer.
  const asked = project({}, { inbox: [question] });
  assert.equal(
    web.prepare(asked, "p", draft(asked), queue).request.path,
    "subjects/p/send",
  );
  const end = project(closed);
  const { request } = web.prepare(
    end,
    "p",
    draft(end),
    mode(end, "endAndSend"),
  );
  assert.equal(request.confirm, ENDING);
  assert.equal(request.body.mode, "endAndSend");

  const delegated = (job: string) =>
    project({
      status: "delegated",
      canInterrupt: undefined,
      queueAfterReview: true,
      directionTarget: { job, attempt: "w" },
    });
  const direct = mode(delegated("j"), "interrupt");
  assert.deepEqual(
    web.prepare(delegated("j"), "p", draft(state), direct).request.body,
    {
      text: "go",
      mode: "redirect",
      expectedRun: "r",
      expectedAttempt: "a",
      expectedJob: "j",
      expectedJobAttempt: "w",
    },
  );
  assert.deepEqual(
    web.prepare(delegated("other"), "p", draft(state), direct),
    {},
  );
});

test("shortcuts prefer a stop, explain a closed client and otherwise stay out of the way", () => {
  const press = (state: any, key: string) => {
    const { mode, note } = web.shortcut(state, "p", key);
    return mode?.key ?? note;
  };
  assert.equal(press(project(), "x"), "interrupt");
  assert.equal(press(project(), "e"), "queue");
  assert.equal(press(project(closed), "x"), "endAndSend");
  assert.equal(
    press(project({ ...closed, canStopAndSend: true }), "x"),
    "stopAndSend",
  );
  assert.equal(
    press(project({ inputClosed: true }), "x"),
    "Draft kept. This client no longer accepts input · Queue",
  );
  assert.equal(press(project({ status: "completed" }), "x"), undefined);
  assert.equal(press(project({ canInterrupt: undefined }), "x"), undefined);
  assert.equal(press(project({}, { features: {} }), "e"), undefined);
});

test("each button knows the key that does the same", () => {
  const keys = (run: object, state = {}) =>
    web.compose(project(run, state), "p", true).keys;
  const [queue, stop] = ["queue", "interrupt"];
  assert.deepEqual(keys({}), { queue, interrupt: stop, stop });
  assert.deepEqual(keys(closed), { queue, endAndSend: stop, stop });
  assert.deepEqual(keys({ ...closed, canStopAndSend: true }), {
    queue,
    stopAndSend: stop,
    stop,
  });
  assert.deepEqual(keys({ canInterrupt: undefined }), { queue, stop });
  assert.deepEqual(keys({}, { features: {} }), { stop });
});

test("only the first held message can be released, and only for the attempt shown", () => {
  const held = (...ids: string[]) => ({
    inputs: ids.map((id) => ({ id, status: "held" })),
    entries: ids.map((id) => ({ id, inputId: id, subject: "p", run: "r" })),
  });
  const state = project(closed, held("one", "two"));
  const shown = web.release(state, "p", "one");
  assert.deepEqual(JSON.parse(JSON.stringify(shown)), {
    path: "subjects/p/send",
    body: { mode: "endAndSend", expectedRun: "r", expectedAttempt: "a" },
    confirm: ENDING,
  });
  assert.deepEqual(web.release(state, "p", "one", shown), shown);
  assert.equal(web.release(state, "p", "two"), undefined);
  assert.equal(web.release(state, "main", "one"), undefined);
  // Asked again after a slow confirmation.
  for (const [run, rest] of [
    [{ ...closed, attempt: "b" }, held("one", "two")],
    [closed, held("two")],
    [closed, held()],
    [{ ...closed, endingForInput: true }, held("one")],
  ])
    assert.equal(web.release(project(run, rest), "p", "one", shown), undefined);
});

test("the empty field names a project on a single line", () => {
  const named = (title: string) => {
    const state = project();
    state.subjects[0].title = title;
    return web.compose(state, "p", true).placeholder;
  };
  const name = "Flaky integration tests in the nightly pipeline";
  assert.equal(named(name), "Message Flaky integration tests…");
  assert.equal(
    named("Exactly twenty-four long"),
    "Message Exactly twenty-four long…",
  );
  assert.equal(
    named("Exactly twenty-four longs"),
    "Message Exactly twenty-four long…",
  );
  // A Chinese sign takes the room of two letters, and none is cut in half.
  assert.equal(
    named("慢速机器上夜间流水线里不稳定的集成测试"),
    "Message 慢速机器上夜间流水线里不…",
  );
  assert.equal(
    named("a慢速机器上夜间流水线里不稳定"),
    "Message a慢速机器上夜间流水线里…",
  );
  assert.equal(named("👩".repeat(20)), `Message ${"👩".repeat(12)}…`);
});

test("labels follow the interface language and names stay as they are", (t) => {
  t.after(() => language("en"));
  language("zh-CN");
  const view = web.compose(project(closed), "p", true);
  assert.equal(
    view.placeholder,
    "此客户端不再接收输入 · 结束本轮并发送 · 排队",
  );
  assert.match(web.compose(project(), "p", true).placeholder, / Parser…$/);
  assert.match(web.compose(project(), "main", true).placeholder, /项目/);
});

test("without a draft the button stops a turn that runs, and names it", () => {
  const stop = (run: object, id = "p", online = true) =>
    JSON.parse(
      JSON.stringify(
        web.compose(project(run), id, online).stop ?? "nothing to stop",
      ),
    );
  assert.deepEqual(stop({ text: "Fix\nthe parser" }), {
    label: "Stop task",
    danger: true,
    request: {
      path: "runs/r/cancel",
      body: { expectedAttempt: "a", expectedStatus: "running" },
      confirm: { title: "Stop task “Parser”?", text: "Fix the parser" },
    },
  });
  // A turn that waits, also for its executor, ends in the same way.
  for (const status of ["queued", "waiting", "waiting_quota", "delegated"])
    assert.deepEqual(stop({ status, attempt: null }).request.body, {
      expectedAttempt: null,
      expectedStatus: status,
    });
  for (const [run, id, online] of [
    [{ status: "done" }],
    // It stops already.
    [{ cancel: { at: 1 } }],
    // Nobody knows whether its processes still work.
    [{ status: "uncertain" }],
    [{}, "p", false],
    // The console has no such button.
    [{ subject: "main" }, "main"],
  ] as [object, string?, boolean?][])
    assert.equal(stop(run, id, online), "nothing to stop");
});

test("Ctrl+X without a draft runs a held message next and else stops the turn", () => {
  const held = {
    inputs: [{ id: "one", status: "held" }],
    entries: [{ id: "one", inputId: "one", subject: "p", run: "r" }],
  };
  const press = (state: any, id = "p") => web.bare(state, id);
  assert.equal(press(project()).request.path, "runs/r/cancel");
  const next = press(project(closed, held));
  assert.deepEqual(JSON.parse(JSON.stringify(next)), {
    label: "End turn and send now",
    danger: true,
    request: {
      path: "subjects/p/send",
      body: { mode: "endAndSend", expectedRun: "r", expectedAttempt: "a" },
      confirm: ENDING,
    },
  });
  // The button still stops the run then, like X in the terminal. So the key is
  // not that of the button.
  const { stop, keys } = web.compose(project(closed, held), "p", true);
  assert.equal(stop.label, "Stop task");
  assert.equal(keys.stop, undefined);
  // Nothing waits, or the client offers no end of the turn.
  for (const [run, state] of [
    [closed, {}],
    [{}, held],
  ])
    assert.equal(press(project(run, state)).label, "Stop task");
  assert.equal(press(project({ status: "uncertain" })), undefined);
  assert.equal(press(project({ subject: "main" }, held), "main"), undefined);
});
