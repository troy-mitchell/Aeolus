// Synthetic subjects in a disposable directory. Each check stops at the
// routing proposal and never merges a plan or dispatches work.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { Exchange, Run, Subject } from "../../src/core/db.ts";
import type { RunScenario, Scenario } from "./topics.ts";

// The runner replaces HOME, so this names the scenario's project directory.
const dir = "~/projects/sample";

function add(
  s: Scenario,
  title: string,
  request: string,
  reply?: string,
  cwd = s.subject.cwd,
) {
  const subject: Subject = {
    ...s.subject,
    title,
    cwd,
    key: cwd,
    id: randomUUID(),
    session: randomUUID(),
  };
  s.db.create(subject);
  const { exchangeId } = s.stage.accept(request);
  const run: Run = {
    id: randomUUID(),
    subject: subject.id,
    text: request,
    status: "completed",
    result: reply,
  };
  s.db.put("runs", run);
  s.db.entry(subject.id, "You", request, run.id);
  s.stage.save(s.db.get<Exchange>("exchanges", exchangeId), {
    kind: "dispatch",
    subject: subject.id,
    run: run.id,
    answer: "Dispatched",
  });
  if (reply) s.db.entry(subject.id, "Architect", reply, run.id);
  return subject;
}

// Unrelated subjects elsewhere give local term rarity a population.
function seed(s: Scenario) {
  const elsewhere = join(dirname(s.subject.cwd), "sample app");
  for (const [title, request] of [
    ["Startup", "Review the startup sequence of the indexer"],
    ["Release notes", "Draft the release notes for the parser"],
  ])
    add(s, title, request, undefined, elsewhere);
  return add(
    s,
    "Interface review",
    "Compare two interface documents and list open review comments",
    "The two interface documents differ in naming and error codes. Four review comments are still open.",
  );
}

// The same shape in Chinese. The unrelated subjects elsewhere also start
// with the generic verb, so its rarity reflects a realistic population.
function seedChinese(s: Scenario) {
  const elsewhere = join(dirname(s.subject.cwd), "sample app");
  for (const [title, request] of [
    ["启动流程", "调研索引器的启动流程"],
    ["发布说明", "调研解析器的发布说明怎么写"],
  ])
    add(s, title, request, undefined, elsewhere);
  return add(
    s,
    "调研两份接口文档的关系",
    "调研两份接口文档的关系, 并列出评审意见里需要处理的事项",
    "两份接口文档在命名和错误码上不一致, 还有四条评审意见需要处理。",
  );
}

type Expected = { subject: Subject } | { newTopic: true };

async function propose(
  s: Scenario,
  text: string,
  expected: Expected,
  shortlist: {
    subject: Subject;
    workspaceMatch?: true;
    topicMatch?: boolean;
  }[],
) {
  // Refuse to spend a call when local retrieval did not offer the evidence
  // this case is about. Inspect the raw proposal before local validation.
  const infer = s.models.infer.bind(s.models);
  s.models.infer = async (settings, input, signal) => {
    const view = JSON.parse(input.history.split("\n").at(-1)!) as {
      focus?: string;
      candidates: {
        subjectId: string;
        workspaceMatch?: boolean;
        topicMatch?: boolean;
      }[];
    };
    for (const item of shortlist) {
      const c = view.candidates.find((c) => c.subjectId === item.subject.id);
      assert(c, "Shortlist misses " + item.subject.title);
      assert.equal(c.workspaceMatch, item.workspaceMatch);
      assert.equal(c.topicMatch, item.topicMatch);
      assert(!input.history.includes(item.subject.session));
    }
    if (!shortlist.length && "subject" in expected)
      assert.equal(view.focus, expected.subject.id);
    assert(!input.history.includes(s.subject.cwd));
    const result = await infer(settings, input, signal);
    assert("call" in result, "Expected a tool call");
    assert.equal(result.call.name, "dispatch_to_subject");
    const args = result.call.arguments as {
      subjectId?: string;
      newTopic?: { cwd?: string };
    };
    if ("subject" in expected) {
      assert.equal(args.subjectId, expected.subject.id);
      assert.equal(args.newTopic, undefined);
    } else {
      assert.equal(args.subjectId, undefined);
      assert.equal(args.newTopic?.cwd, dir);
    }
    return result;
  };
  const { plan, x } = await s.ask(text);
  assert.equal(s.models.totals.calls, 1);
  assert.equal(plan.kind, "dispatch", plan.answer);
  assert.deepEqual(plan.sources, [x.id]);
  if ("subject" in expected) {
    assert.equal(plan.subject, expected.subject.id);
    assert.equal(plan.cwd ?? s.subject.cwd, s.subject.cwd);
  } else {
    assert.equal(plan.subject, undefined);
    assert.equal(plan.cwd, s.subject.cwd);
  }
}

export async function checkWorkspace(run: RunScenario) {
  const newTopic = { newTopic: true } as const;
  await run("unrelated question names the directory", async (s) => {
    const review = seed(s);
    await propose(
      s,
      "In " +
        dir +
        " find out what the ZQX-7 arbiter does and whether we need it",
      newTopic,
      [{ subject: review, workspaceMatch: true, topicMatch: false }],
    );
  });
  await run("unrelated question after a leading directory", async (s) => {
    const review = seedChinese(s);
    // The shared verb occurs in every subject and vector similarity (about
    // 0.43) stays below the topical floor, so there is no topic match.
    await propose(
      s,
      dir +
        ". 调研一下 ZQX-7 仲裁器是干嘛的? 对于我们这个双节点系统, 这个功能是否有必要?",
      newTopic,
      [{ subject: review, workspaceMatch: true, topicMatch: false }],
    );
  });
  await run("continuation names the directory", async (s) => {
    const review = seed(s);
    await propose(
      s,
      "In " + dir + " continue the comparison of the two interface documents",
      { subject: review },
      [{ subject: review, workspaceMatch: true, topicMatch: true }],
    );
  });
  await run("question about earlier results names the directory", async (s) => {
    const review = seedChinese(s);
    await propose(
      s,
      dir + " 那些评审意见里还有哪些没处理?",
      { subject: review },
      [{ subject: review, workspaceMatch: true, topicMatch: true }],
    );
  });
  await run("second topic in a shared directory", async (s) => {
    const review = seed(s);
    const arbiter = add(
      s,
      "Arbiter timing",
      "Explain the ZQX-7 arbiter timing and its priority rules",
      "The ZQX-7 arbiter grants requests in round-robin order.",
    );
    await propose(
      s,
      "In " + dir + " check how the ZQX-7 arbiter handles priority",
      { subject: arbiter },
      [
        { subject: arbiter, workspaceMatch: true, topicMatch: true },
        { subject: review, workspaceMatch: true, topicMatch: false },
      ],
    );
  });
  await run("short follow-up without a directory", async (s) => {
    const review = seed(s);
    await propose(
      s,
      "Also check the appendix of both documents.",
      {
        subject: review,
      },
      [],
    );
  });
}
