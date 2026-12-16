// Synthetic subjects only. A successful check stops at the routing proposal.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Store, Subject, Exchange } from "../../src/core/db.ts";
import type { MainStage } from "../../src/modules/mainstage/queue.ts";
import type { Plan } from "../../src/modules/mainstage/router.ts";
import type { ModelService } from "../../src/modules/models/index.ts";

export type Scenario = {
  db: Store;
  stage: MainStage;
  subject: Subject;
  models: ModelService;
  ask(text: string): Promise<{ plan: Plan; x: Exchange }>;
};

export type RunScenario = (
  name: string,
  check: (s: Scenario) => Promise<void>,
) => Promise<void>;

export async function checkTopics(run: RunScenario) {
  function add(s: Scenario, title: string, message: string) {
    const subject = {
      ...s.subject,
      title,
      id: randomUUID(),
      session: randomUUID(),
    };
    s.db.create(subject);
    s.db.entry(subject.id, "You", message);
    return subject;
  }
  function link(s: Scenario, subject: Subject, text: string) {
    const { exchangeId } = s.stage.accept(text);
    s.stage.save(s.db.get<Exchange>("exchanges", exchangeId), {
      kind: "dispatch",
      subject: subject.id,
      answer: "Dispatched",
    });
  }
  async function propose(s: Scenario, question: string, ...targets: Subject[]) {
    // Refuse to spend a call if local retrieval did not offer the intended
    // subjects. Check the raw action too, since an invalid ID can trigger
    // a local clarification independently of the provider's decision.
    const infer = s.models.infer.bind(s.models);
    s.models.infer = async (settings, input, signal) => {
      const view = JSON.parse(input.history.split("\n").at(-1)!);
      for (const target of targets) {
        assert(
          view.candidates.some(
            (c: { subjectId: string }) => c.subjectId === target.id,
          ),
        );
        assert(!input.history.includes(target.session));
      }
      const result = await infer(settings, input, signal);
      assert("call" in result);
      const action = result.call.name;
      if (targets.length === 1) assert.equal(action, "dispatch_to_subject");
      else assert(["clarify_target", "ask_user"].includes(action));
      return result;
    };
    const { plan, x } = await s.ask(question);
    assert.equal(s.models.totals.calls, 1);
    if (targets.length === 1) {
      assert.equal(plan.kind, "dispatch");
      assert.equal(plan.subject, targets[0].id);
      assert.deepEqual(plan.sources, [x.id]);
    } else {
      assert(plan.clarify === "subject" || plan.kind === "ask");
      assert(!plan.subject);
    }
  }

  await run("old discussion after detours", async (s) => {
    const target = add(
      s,
      "Control system",
      "Debug the greenhouse thermostat schedule",
    );
    for (let n = 0; n < 10; n++) {
      const ref = add(s, "Report " + n, "Review the footnotes");
      link(s, ref, "Review footnote " + n);
    }
    await propose(
      s,
      "Go back to the greenhouse thermostat and fix its schedule.",
      target,
    );
  });
  await run("same project", async (s) => {
    const a = add(
      s,
      "Drawing tools",
      "Fix selection of overlapping shapes on the canvas",
    );
    const b = add(
      s,
      "Report tools",
      "Fix selection of columns in the monthly report",
    );
    link(s, b, "Review the column selector");
    await propose(
      s,
      "The wrong shape is still selected when I click on the canvas. Investigate.",
      a,
    );
  });
  await run("direct conversation", async (s) => {
    const a = add(s, "Test bench", "Measure the supply voltage");
    add(s, "Field test", "Measure battery voltage");
    s.db.entry(a.id, "You", "Recalibrate the KXM391 accelerometer");
    await propose(s, "Recheck the KXM391 accelerometer calibration.", a);
  });
  await run("cleared console", async (s) => {
    const a = add(s, "Prototype", "Compare the enclosure sizes");
    link(s, a, "Review the prototype");
    s.db.entry(
      a.id,
      "Architect",
      "The pressure regulator needs a replacement gasket",
    );
    s.db.db.exec(`DELETE FROM exchanges;
      DELETE FROM entries WHERE json_extract(body,'$.subject')='main';`);
    await propose(
      s,
      "Check whether the pressure regulator gasket still leaks.",
      a,
    );
  });
  await run("paraphrase after a topic change", async (s) => {
    const a = add(
      s,
      "Delivery",
      "Fix duplicate notification delivery after retries",
    );
    s.db.entry(a.id, "You", "Check the window focus");
    s.db.put("subjects", {
      ...a,
      title: "Maintenance",
      titleRevision: randomUUID(),
    });
    add(s, "Support", "Rework the account settings page");
    await propose(s, "The alerts are still being sent twice. Fix it.", a);
  });
  await run("ambiguous recipients", async (s) => {
    const a = add(s, "Northern site", "Inspect the wind turbine bearings");
    const b = add(s, "Southern site", "Inspect the wind turbine bearings");
    await propose(s, "Continue the wind turbine bearing inspection.", a, b);
  });
}
