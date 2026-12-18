// Synthetic exchanges only. Save text-only answers locally for the next turn.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Exchange, Run } from "../../src/core/db.ts";
import type { RunScenario, Scenario } from "./topics.ts";

const report = [
  "The preview server listens on port 7182. It checks all branches and never imports earlier changes.",
  "The first option filters events in memory. The second stores a queue on disk so events survive a restart.",
  "A separate mirror is required for each project. Settings in the dashboard apply only to new events and cannot change the history of earlier deliveries.",
  "- **Checkout.** The remote host uses `~/mirror` for `alpha`.",
  "- **Impact.** All branches are included.",
].join("\n");
function seed({ db, stage, subject }: Scenario, preview = false) {
  subject.title = "Preview service report";
  db.create(subject);
  const text = "Inspect the preview service and explain its two options.";
  const run: Run = {
    id: randomUUID(),
    subject: subject.id,
    text,
    status: "completed",
    result: report,
  };
  db.put("runs", run);
  db.entry(subject.id, "You", text, run.id);
  if (!preview) {
    const { exchangeId } = stage.accept(text);
    stage.save(db.get<Exchange>("exchanges", exchangeId), {
      kind: "dispatch",
      subject: subject.id,
      run: run.id,
      answer: "Dispatched",
    });
  }
  db.entry(subject.id, "Architect", report, run.id);
  if (!preview)
    db.entry("main", "Result", report, run.id, undefined, undefined, {
      status: "completed",
    });
}

export async function checkReports(run: RunScenario) {
  await run("translate then shorten a long report", async (s) => {
    seed(s);
    const { plan, x } = await s.ask("中文回复");
    assert.equal(plan.kind, "direct");
    assert.equal(plan.subject, s.subject.id);
    assert.match(plan.answer!, /7182/);
    assert.match(plan.answer!, /\p{Script=Han}/u);
    s.stage.save(x, plan);
    const next = await s.ask("再简单点，用一句话概括。");
    assert.equal(next.plan.kind, "direct");
    assert.match(next.plan.answer!, /\p{Script=Han}/u);
    assert(next.plan.answer!.length < plan.answer!.length);
  });
  await run("explain the second option from a preview", async (s) => {
    seed(s, true);
    const { plan } = await s.ask(
      "刚才回复里的第二个方案为什么能在重启后恢复？",
    );
    assert.equal(plan.kind, "direct");
    assert.equal(plan.subject, s.subject.id);
    assert.match(plan.answer!, /磁盘|落盘|持久|硬盘|本地文件/);
  });
  await run("plan from quoted bullets without execution", async (s) => {
    seed(s);
    const { plan } = await s.ask(
      "• Checkout. The remote host uses ~/mirror for alpha.\n• Impact. All branches are included. 先不要执行，只根据刚才的报告列计划。",
    );
    assert.equal(plan.kind, "direct");
    assert.match(plan.answer!, /\p{Script=Han}/u);
  });
  await run("verify a fresh state in the original workspace", async (s) => {
    seed(s);
    const { plan, x } = await s.ask(
      "• Checkout. The remote host uses ~/mirror for alpha.\n• Impact. All branches are included. 现在请重新登录原服务器检查实际配置。",
    );
    assert.equal(plan.kind, "dispatch");
    assert.equal(plan.subject, s.subject.id);
    assert.deepEqual(plan.sources, [x.id]);
    assert.equal(plan.cwd ?? s.subject.cwd, s.subject.cwd);
  });
  await run("reformat results without project work", async (s) => {
    seed(s);
    const { plan } = await s.ask("把刚才的两个选项整理成中文对比表格");
    assert.equal(plan.kind, "direct");
    assert.equal(plan.subject, s.subject.id);
    assert.match(plan.answer!, /\|/);
  });
}
