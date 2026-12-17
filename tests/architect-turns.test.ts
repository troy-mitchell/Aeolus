import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { call, consoleFixture, project } from "./console-fixture.ts";
import { config } from "../src/core/config.ts";
import {
  architect,
  Architects,
  type Update,
} from "../src/modules/architects/index.ts";
import { finish } from "../src/modules/sessions/index.ts";

test.todo("a shell step reports activity without arguments or output", () => {
  const client = architect({
    adapter: "claude",
    session: crypto.randomUUID(),
    resume: false,
    prompt: "private prompt",
    commandId: crypto.randomUUID(),
  });
  try {
    const events: Update[] = [];
    client.bind!(
      () => {},
      (u) => events.push(u),
    );
    client.read(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "first",
              name: "Bash",
              input: {
                command: "git fetch https://secret.example/work?token=hidden",
              },
            },
          ],
        },
      }),
    );
    client.read(
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "first",
              content: "private output",
            },
          ],
        },
      }),
    );
    const steps = events.filter((u) => String(u.type) === "activity");
    assert.equal(steps.length, 2);
    assert.match(JSON.stringify(steps), /git fetch/);
    assert.doesNotMatch(JSON.stringify(events), /private|secret|hidden/);
  } finally {
    client.dispose?.();
  }
});

test.todo("the architect inactivity setting accepts a bounded duration", () => {
  const file = process.env.AEOLUS_CONFIG!;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ architect: { adapter: "claude", idleTimeout: "10m" } }),
  );
  assert.deepEqual(config(file).architect, {
    adapter: "claude",
    idleTimeout: "10m",
  });
});

test.todo("only clients with a verified native interrupt advertise it", () => {
  const clients = new Architects();
  const supported = clients
    .ids()
    .filter((id) => Reflect.get(clients.get(id).capabilities, "interrupt"));
  assert.deepEqual(supported.sort(), ["claude", "codex"]);
});

function question(t: TestContext) {
  let subjectId = "";
  const f = consoleFixture(t, (_, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId }),
  );
  const { runId } = f.dispatcher.action("/v1/subjects", {
    cwd: project,
    text: "Inspect the library",
  });
  const r = f.db.run(runId!);
  subjectId = r.subject;
  r.questionId = crypto.randomUUID();
  r.question = "Which platform?";
  finish(f.db, r, "waiting", r.question);
  return { f, r };
}

test.todo("a submitted answer stays visible while delivery is pending", (t) => {
  const { f, r } = question(t);
  f.dispatcher.action("/v1/runs/" + r.id + "/answer", {
    questionId: r.questionId,
    text: "Linux",
  });
  const entries = f.db
    .snapshot()
    .entries.filter(
      (e) => e.run === r.id && e.role === "You" && e.text === "Linux",
    );
  assert.equal(entries.length, 1);
  assert.equal(entries[0].inputId, f.db.run(r.id).answerId);
});

test.todo(
  "dispatch to a waiting project explains the question without rejecting an input",
  async (t) => {
    const { f, r } = question(t);
    const x = await f.ask("Continue inspecting the library");
    assert.match(x.answer ?? "", /This project is waiting for your answer/);
    assert.match(x.answer!, /Which platform\?/);
    assert.match(x.answer!, /Space n/);
    assert(x.answer!.includes("answer " + r.questionId));
    assert.deepEqual(f.db.snapshot().inputs, []);
    assert.equal(f.db.run(r.id).status, "waiting");
    assert.equal(f.requests.length, 1);
  },
);
