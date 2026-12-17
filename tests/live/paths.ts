// Each case uses isolated synthetic state and stops before merge.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { Exchange, Run } from "../../src/core/db.ts";
import { compile } from "../../src/modules/mainstage/compiler.ts";
import type { RunScenario, Scenario } from "./topics.ts";

const report = [
  "| Port | Location |",
  "| --- | --- |",
  "| 7101 | `~/previews/.../site-v1` |",
  "| 7102 | `/tmp/catalog-preview` |",
  "| 7103 | Prototype demo |",
].join("\n");

function seed({ db, stage, subject }: Scenario) {
  subject.title = "Preview services";
  db.create(subject);
  const text =
    "Find the local preview services and list the ones still running.";
  const { exchangeId } = stage.accept(text);
  const run: Run = {
    id: randomUUID(),
    subject: subject.id,
    text,
    status: "completed",
    result: report,
  };
  db.put("runs", run);
  db.entry(subject.id, "You", text, run.id);
  stage.save(db.get<Exchange>("exchanges", exchangeId), {
    kind: "dispatch",
    subject: subject.id,
    run: run.id,
    answer: "Dispatched",
  });
  db.entry(subject.id, "Architect", report, run.id);
  db.entry("main", "Result", report, run.id, undefined, undefined, {
    status: "completed",
    summary: "Found three preview services.",
  });
}

async function propose(
  s: Scenario,
  text: string,
  target: "empty" | "switch" | "continue" = "continue",
) {
  if (target !== "empty") seed(s);
  const cwd = target === "switch" ? "~/projects/sample app" : s.subject.cwd;
  const infer = s.models.infer.bind(s.models);
  s.models.infer = async (settings, input, signal) => {
    const view = JSON.parse(input.history.split("\n").at(-1)!);
    assert.equal(view.focus, target === "empty" ? undefined : s.subject.id);
    assert(!input.history.includes(s.subject.session));
    assert(!input.history.includes("catalog-preview"));
    const result = await infer(settings, input, signal);
    assert("call" in result);
    assert.equal(result.call.name, "dispatch_to_subject");
    const args = result.call.arguments as {
      subjectId?: string;
      newTopic?: { cwd?: string };
    };
    if (target === "continue") assert.equal(args.subjectId, s.subject.id);
    else assert.equal(args.newTopic?.cwd, cwd);
    return result;
  };
  const { plan, x } = await s.ask(text);
  assert.equal(s.models.totals.calls, 1);
  assert.equal(plan.kind, "dispatch");
  if (target !== "continue") {
    assert.equal(plan.subject, undefined);
    assert.equal(
      plan.cwd,
      target === "switch" ? join(dirname(s.subject.cwd), "sample app") : cwd,
    );
  } else {
    assert.equal(plan.subject, s.subject.id);
    assert.equal(plan.cwd ?? s.subject.cwd, s.subject.cwd);
  }
  assert.deepEqual(plan.sources, [x.id]);
  assert.equal(compile(s.db, plan.sources, plan.prior, plan.refs), text);
  assert.equal(s.db.all("runs").length, target === "empty" ? 0 : 1);
}

export async function checkPaths(run: RunScenario) {
  await run("new project with a review link and no subjects", (s) =>
    propose(
      s,
      s.subject.cwd +
        " contains commits from our previous review. Rebase them onto the integration branch, resolve conflicts and address the feedback at http://review.example:8080/c/library/+/431/2. Summarize the changes.",
      "empty",
    ),
  );
  await run("rendered table and follow-up", (s) =>
    propose(
      s,
      [
        "7101 │ ~/previews/.../site-v1",
        "7102 │ /tmp/catalog-preview",
        "7103 │ Prototype demo   Stop those three. Why did you skip the relay?",
      ].join("\n"),
    ),
  );
  await run("repeated stack frames", (s) =>
    propose(
      s,
      "The preview still fails. Check why.\n  at /work/preview.ts:19:8\n  at ./src/main.ts:4:5\n  at /work/preview.ts:28:1",
    ),
  );
  await run("relative log and quoted file with spaces", (s) =>
    propose(
      s,
      'Continue the preview investigation. Compare ../logs/server.log with "~/Downloads/preview errors.txt". Leave /tmp/preview.log alone.',
    ),
  );
  await run("named project next to a log", (s) =>
    propose(
      s,
      "Continue our previous session in ~/projects/sample. Check the previews using /tmp/service.log and https://docs.example/#/preview.",
    ),
  );
  await run("different project with a log", (s) =>
    propose(
      s,
      'Investigate the export failure in "~/projects/sample app". See /tmp/export.log and https://tracker.example/issue?path=/export/preview.',
      "switch",
    ),
  );
}
