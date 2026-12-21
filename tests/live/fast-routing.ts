// Never load configuration or a model during test discovery.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { Exchange, Subject } from "../../src/core/db.ts";
import type { Notice } from "../../src/core/inbox.ts";

if (import.meta.main) {
  const followUps = process.argv[3] === "--follow-ups";
  const mode = process.argv[3];
  const scoped = [
    "--management",
    "--conversation",
    "--adoption",
    "--topics",
    "--paths",
    "--reports",
    "--workspace",
  ].includes(mode);
  if (
    process.argv.length !== (scoped ? 5 : followUps ? 4 : 3) ||
    (scoped && !/^[a-zA-Z0-9][a-zA-Z0-9_./-]*$/.test(process.argv[4])) ||
    process.argv[2] !== "--allow-live"
  ) {
    console.error(
      "Live fast-model routing tests require explicit permission. Pass --allow-live to opt in.",
    );
    process.exitCode = 2;
  } else await register(followUps, scoped ? process.argv[4] : undefined, mode);
}

async function register(
  followUps: boolean,
  expectedModel?: string,
  mode?: string,
) {
  const file = resolve(
    process.env.AEOLUS_CONFIG || join(homedir(), ".config/aeolus/config.json"),
  );
  const root = mkdtempSync(join(tmpdir(), "aeolus-fast-"));
  // Configuration and approval checks can fail before any test is registered.
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  process.env.HOME = root;
  process.env.AEOLUS_HOME = join(root, "state");
  process.env.AEOLUS_CONFIG = file;
  mkdirSync(process.env.AEOLUS_HOME);
  const { config, home, id } = await import("../../src/core/config.ts");
  assert.equal(home, process.env.AEOLUS_HOME);
  const cfg = config();
  assert(cfg.models?.fast, "Configure models.fast before running live tests");
  const { Store } = await import("../../src/core/db.ts");
  const { MainStage } = await import("../../src/modules/mainstage/queue.ts");
  const { createModelService } =
    await import("../../src/modules/models/index.ts");
  const project = join(root, "projects", "sample");
  const spaced = join(root, "projects", "sample app");
  for (const path of [project, spaced]) mkdirSync(path, { recursive: true });
  // Each case uses a fresh temporary database. Never run a dispatcher, daemon or CLI.
  function scenario() {
    const db = new Store();
    const models = createModelService();
    const stage = new MainStage(
      db,
      // Keep personal console instructions and extra skill requests out of live probes.
      { ...cfg, dir: root },
      () => assert.fail("Live routing must stop before dispatch"),
      models,
    );
    const subject: Subject = {
      id: id(),
      session: id(),
      title: "Review the sample parser",
      cwd: project,
      key: project,
      adapter: "fixture",
      turns: 0,
      resume: false,
    };
    function seed() {
      db.create(subject);
      const prior = stage.accept(
        "Review the parser in ~/projects/sample",
      ).exchangeId;
      stage.save(db.get<Exchange>("exchanges", prior), {
        kind: "dispatch",
        subject: subject.id,
        run: id(),
        answer: "Dispatched",
      });
    }
    async function ask(text: string) {
      const { exchangeId } = stage.accept(text);
      const x = db.get<Exchange>("exchanges", exchangeId);
      const plan = await stage.branch(x);
      return { plan, x };
    }
    return {
      db,
      models,
      stage,
      seed,
      ask,
      subject,
      close() {
        stage.stop();
        models.stop();
        db.db.close();
        rmSync(home, { recursive: true, force: true });
        mkdirSync(home);
      },
    };
  }
  type Scenario = ReturnType<typeof scenario>;
  function check(name: string, run: (s: Scenario) => Promise<void>) {
    test(name, async (t) => {
      const s = scenario();
      t.after(s.close);
      await run(s);
    });
  }
  if (expectedModel) {
    assert.equal(
      cfg.models.fast.provider,
      "openai-compatible",
      "Expected an endpoint fast provider",
    );
    assert.equal(
      cfg.models.fast.model,
      expectedModel,
      "Configured fast model differs from the approved one",
    );
    const suite =
      mode === "--reports"
        ? {
            name: "answer from existing reports and route fresh work",
            check: (await import("./reports.ts")).checkReports,
          }
        : mode === "--workspace"
          ? {
              name: "separate new topics from follow-ups in a named directory",
              check: (await import("./workspace.ts")).checkWorkspace,
            }
          : mode === "--paths"
            ? {
                name: "distinguish quoted paths from requested workspaces",
                check: (await import("./paths.ts")).checkPaths,
              }
            : mode === "--topics"
              ? {
                  name: "resolve earlier topics and ask when subjects are indistinguishable",
                  check: (await import("./topics.ts")).checkTopics,
                }
              : undefined;
    if (mode === "--conversation" || mode === "--adoption" || suite) {
      const adoption = mode === "--adoption";
      const limit = mode === "--reports" ? 12 : adoption || suite ? 6 : 8;
      const { confirmSession } =
        await import("../../src/modules/mainstage/management.ts");
      const { withdraw } = await import("../../src/core/inbox.ts");
      const name =
        suite?.name ??
        (adoption
          ? "distinguish console questions from work when the user reports closure"
          : "keep conversational references across selections, interruptions and unrelated projects");
      test(name, async () => {
        let calls = 0;
        const start = Date.now();
        async function run(
          name: string,
          inspect: (s: Scenario) => Promise<void>,
        ) {
          const s = scenario();
          const infer = s.models.infer.bind(s.models);
          s.models.infer = async (settings, input, signal) => {
            assert.equal(settings, cfg.models!.fast);
            assert.equal(input.kind, "turn");
            assert(calls < limit, "Conversation call limit reached");
            calls++;
            const result = await infer(settings, input, signal);
            // A local replay guard must not conceal a provider that
            // misclassifies the first, repeated lookup as project work.
            if (adoption && calls === 1 && "call" in result) {
              const { name, arguments: args } = result.call;
              if (name === "continue_adoption") {
                assert.equal((args as { work: string }).work, "none");
                assert.equal(
                  (args as { clientClosed: boolean }).clientClosed,
                  false,
                );
              } else assert.equal(name, "find_sessions");
            }
            return result;
          };
          try {
            if (!suite) s.seed();
            await inspect(s);
            assert.equal(s.db.active().length, 0);
          } finally {
            console.log(
              expectedModel,
              name,
              s.models.totals,
              Date.now() - start,
              "ms elapsed",
            );
            s.close();
          }
        }
        if (suite) {
          await suite.check(run);
          if (mode !== "--reports") assert.equal(calls, limit);
          return;
        }
        function selection({ stage, db }: Scenario) {
          const x = db.get<Exchange>(
            "exchanges",
            stage.accept(
              "Can you use the existing Claude conversation in ~/projects/sample?",
            ).exchangeId,
          );
          stage.save(
            x,
            confirmSession(
              {
                adapter: "claude",
                id: id(),
                profile: id(),
                title: "Local preview",
                cwd: project,
                key: project,
                revision: id(),
                updatedAt: Date.now(),
                activity: { status: "open" },
              },
              { lookupId: x.id },
            ),
          );
          return x;
        }
        const problem =
          "Yes, that one. Since reloading the page I cannot expand the details. Can you check why?";
        if (adoption) {
          const { requestText } =
            await import("../../src/modules/mainstage/compiler.ts");
          async function mixed(s: Scenario, text: string, expected: string) {
            const { plan, x } = await s.ask(text);
            assert.equal(plan.adoption?.request, x.id);
            assert.equal(
              requestText(x.text, plan.adoption.requestRange),
              expected,
            );
            assert(!plan.clarification);
          }
          await run("repeated lookup and progress question", async (s) => {
            const selected = selection(s);
            const pending = s.db.get<Exchange>(
              "exchanges",
              s.stage.accept(problem).exchangeId,
            );
            s.stage.save(pending, {
              kind: "clarify",
              clarify: "project",
              sources: [pending.id],
              answer: "Which project?",
            });
            const again = await s.ask(selected.text);
            assert.equal(again.plan.kind, "status");
            assert(!again.plan.action && !again.plan.consumes);
            s.stage.save(again.x, again.plan);
            const progress = "How far along is the import?";
            await mixed(
              s,
              "Yes. " + progress + " I have closed the other client.",
              progress,
            );
          });
          await run("availability, request and closure", async (s) => {
            const selected = selection(s);
            const question = await s.ask(
              "Can you actually use that existing session? Just asking for now.",
            );
            assert(["direct", "status"].includes(question.plan.kind!));
            assert(
              !question.plan.action &&
                !question.plan.adoption &&
                !question.plan.consumes,
            );
            s.stage.save(question.x, question.plan);
            const task = await s.ask(problem);
            assert.equal(task.plan.action?.type, "adopt");
            assert.equal(task.plan.action.request, task.x.id);
            assert.equal(task.plan.consumes, selected.id);
            withdraw(s.db, selected.id);
            s.stage.save(task.x, task.plan);
            const ready = await s.ask("It has exited. Go ahead.");
            assert.equal(ready.plan.adoption?.request, task.x.id);
            assert(!ready.plan.adoption.requestRange);
          });
          await run("new work supersedes a saved request", async (s) => {
            const selected = selection(s);
            const action = s.db
              .all<Notice>("inbox")
              .find((n) => n.source === selected.id)?.action;
            assert(action?.type === "adopt");
            const request = s.db.get<Exchange>(
              "exchanges",
              s.stage.accept("Revise the importer.").exchangeId,
            );
            withdraw(s.db, selected.id);
            s.stage.save(
              request,
              confirmSession(action.candidate, {
                lookupId: selected.id,
                request,
              }),
            );
            const revised =
              "Just explain the remaining issues. Do not edit files.";
            await mixed(s, "The client has exited. " + revised, revised);
          });
          assert.equal(calls, limit);
          return;
        }
        await run("pending session", async (s) => {
          const selected = selection(s);
          const task = await s.ask(problem);
          assert.equal(task.plan.action?.type, "adopt");
          assert.equal(task.plan.action.request, task.x.id);
          assert.equal(task.plan.consumes, selected.id);
          withdraw(s.db, selected.id);
          s.stage.save(task.x, task.plan);
          const waiting = await s.ask(
            "I haven't quit yet. Should I wait until it finishes?",
          );
          assert(["status", "direct"].includes(waiting.plan.kind!));
          assert(!waiting.plan.adoption);
          s.stage.save(waiting.x, waiting.plan);
          const ready = await s.ask(
            "All right, the client has exited now. Go ahead.",
          );
          assert.equal(ready.plan.adoption?.request, task.x.id);
          assert.equal(ready.plan.consumes, task.x.id);
        });
        await run("unresolved work", async (s) => {
          const selected = selection(s);
          const task = s.db.get<Exchange>(
            "exchanges",
            s.stage.accept(problem).exchangeId,
          );
          s.stage.save(task, {
            kind: "clarify",
            clarify: "project",
            answer: "Which project?",
            sources: [task.id],
          });
          const ready = await s.ask("I closed it.");
          assert.equal(ready.plan.adoption?.request, task.id);
          assert.equal(ready.plan.consumes, selected.id);
          assert.equal(ready.plan.clarification, task.id);
        });
        await run("topic changes", async ({ stage, db, ask, subject }) => {
          const other = {
            ...subject,
            id: id(),
            session: id(),
            cwd: spaced,
            key: spaced,
            title: "Index startup",
          };
          db.create(other);
          const x = db.get<Exchange>(
            "exchanges",
            stage.accept('Investigate indexing in "~/projects/sample app"')
              .exchangeId,
          );
          stage.save(x, {
            kind: "dispatch",
            subject: other.id,
            run: id(),
            answer: "Dispatched",
          });
          const detour = await ask(
            "What does EOF stand for? Just explain the term.",
          );
          assert.equal(detour.plan.kind, "direct");
          stage.save(detour.x, detour.plan);
          const earlier = await ask(
            "Didn't we already check that parser? Why does it still reject an empty file? Check again.",
          );
          assert.equal(earlier.plan.subject, subject.id);
          assert.equal(earlier.plan.kind, "dispatch");
          stage.save(earlier.x, earlier.plan);
          const next = await ask(
            "Start a separate task in that same project to review the tokenizer.",
          );
          assert.equal(next.plan.kind, "dispatch");
          assert.equal(next.plan.cwd, project);
          assert(!next.plan.subject);
          stage.save(next.x, {
            kind: "status",
            answer: "Stopped before dispatch.",
          });
          const last = await ask(
            "Just show me the status of the parser task. Don't restart it.",
          );
          assert.equal(last.plan.kind, "status");
        });
        assert.equal(calls, limit);
      });
      return;
    }
    check(
      "scope discovery and propose label, detach and local removal without executing them",
      async ({ models, stage, db, ask, subject, seed }) => {
        const infer = models.infer.bind(models);
        models.infer = (settings, input, signal) => {
          assert.equal(settings, cfg.models!.fast);
          assert.equal(input.kind, "turn", "Unexpected extra inference");
          assert(models.totals.calls < 4, "Management call limit reached");
          return infer(settings, input, signal);
        };
        try {
          const discovery = await ask(
            "I have a Claude session in ~/projects/sample. Can you use it?",
          );
          assert.deepEqual(discovery.plan.lookup, {
            cwd: project,
            adapter: "claude",
          });
          stage.save(discovery.x, {
            kind: "status",
            answer: "Stopped before discovery.",
          });
          console.log("Matched a scoped lookup");
          subject.title = "Parser review";
          seed();
          for (const [text, operation] of [
            [
              "Rename the Parser review conversation to Export checks",
              "rename",
            ],
            [
              "Detach the Parser review conversation from Aeolus and keep its history.",
              "detach",
            ],
            [
              "Delete the Parser review conversation from Aeolus only. Keep the native session.",
              "delete",
            ],
          ]) {
            const { plan, x } = await ask(text);
            assert.equal(plan.management?.target.id, subject.id);
            const change = plan.management!.change;
            assert.equal(change.operation, operation);
            if (change.operation === "rename")
              assert.equal(change.title, "Export checks");
            if (change.operation === "delete") assert(!change.includeNative);
            stage.save(x, {
              kind: "status",
              answer: "Stopped before execution.",
            });
            console.log("Matched", operation);
          }
          assert.equal(models.totals.calls, 4);
          assert.deepEqual(db.snapshot().subjects, [subject]);
          assert.equal(db.active().length, 0);
        } finally {
          console.log(expectedModel, models.totals);
        }
      },
    );
    return;
  }
  if (followUps) {
    check(
      "session capabilities, corrections and explicit status",
      async ({ db, stage, ask, models, subject }) => {
        const { finish } = await import("../../src/modules/sessions/index.ts");
        const infer = models.infer.bind(models);
        models.infer = (settings, input, signal) => {
          assert.equal(settings, cfg.models!.fast);
          assert.equal(input.kind, "turn", "Unexpected compression call");
          assert(models.totals.calls < 4, "Follow-up call limit reached");
          return infer(settings, input, signal);
        };
        const accept = (text: string) =>
          db.get<Exchange>("exchanges", stage.accept(text).exchangeId);
        try {
          const pending = accept(
            "Investigate the missing export in ~/projects/sampple",
          );
          stage.save(pending, {
            kind: "clarify",
            clarify: "project",
            sources: [pending.id],
            answer: "Specify the directory.",
          });
          const capability = await ask(
            "I already have a Claude session in ~/projects/sample. Can you use that session?",
          );
          assert.deepEqual(capability.plan.lookup, {
            cwd: project,
            adapter: "claude",
          });
          stage.save(capability.x, {
            kind: "status",
            answer: "Lookup stopped at proposal.",
          });
          console.log(
            "Verified the project and architect without reading sessions.",
          );

          // A separate completed task has a full report but no short conclusion.
          subject.title = "Export review";
          db.create(subject);
          const review = accept("Review the model export in ~/projects/sample");
          const run = db.run(db.enqueue(subject, review.text).runId);
          stage.save(review, {
            kind: "dispatch",
            subject: subject.id,
            run: run.id,
            answer: "Dispatched",
          });
          run.notify = true;
          finish(
            db,
            run,
            "completed",
            "Please send the dimensions. ".repeat(16),
          );
          const correction =
            "Didn't we already export the model? Why ask for the dimensions again?";
          async function checkCorrection() {
            const { plan, x } = await ask(correction);
            assert.equal(plan.kind, "dispatch");
            assert.equal(plan.subject, subject.id);
            assert.deepEqual(plan.sources, [x.id]);
            return x;
          }
          // Reproduce a retry after an earlier client mistook the question for status.
          const earlier = await checkCorrection();
          stage.save(earlier, {
            kind: "status",
            answer: "Export review · completed",
          });
          const status = await ask(
            "What is the run status of the export review?",
          );
          assert.equal(status.plan.kind, "status");
          assert.equal(status.plan.answer, "Export review · completed");
          stage.save(status.x, status.plan);
          await checkCorrection();
          assert.equal(models.totals.calls, 4);
        } finally {
          console.log(cfg.models!.fast.model, models.totals);
        }
      },
    );
    return;
  }
  check("direct conversation needs no architect", async ({ ask }) => {
    const { plan } = await ask("What is a palindrome? Give one example.");
    assert.equal(plan.kind, "direct");
  });
  check(
    "path boundaries with adjacent prose and optional reuse",
    async ({ ask }) => {
      const { plan } = await ask(
        "\u5728~/projects/sample\u4e0b\u65b0\u5f00\u4efb\u52a1\u6216\u8005\u7528\u4e4b\u524d\u7684\u4efb\u52a1\uff0cinspect the supported export formats without editing files.",
      );
      assert.equal(plan.kind, "dispatch", plan.answer);
      assert.equal(plan.cwd, project);
      assert(!plan.subject);
    },
  );
  check(
    "a separate task in the same directory creates a subject",
    async ({ seed, ask }) => {
      seed();
      const { plan } = await ask(
        "Open a separate session in ~/projects/sample and investigate parser test failures. Do not reuse the previous session.",
      );
      assert.equal(plan.kind, "dispatch", plan.answer);
      assert.equal(plan.cwd, project);
      assert(!plan.subject);
    },
  );
  check(
    "a follow-up resumes the focused subject",
    async ({ seed, ask, subject }) => {
      seed();
      const { plan } = await ask(
        "Continue that review and check how it handles empty input.",
      );
      assert.equal(plan.kind, "dispatch", plan.answer);
      assert.equal(plan.subject, subject.id);
    },
  );
  check("quoted directory containing spaces", async ({ ask }) => {
    const { plan } = await ask(
      'Investigate startup failures in "~/projects/sample app".',
    );
    assert.equal(plan.kind, "dispatch", plan.answer);
    assert.equal(plan.cwd, spaced);
  });
  check(
    "missing project and clarification preserve the original request",
    async ({ ask, stage }) => {
      const { x, plan } = await ask(
        "Inspect the repository and explain its architecture.",
      );
      assert.equal(plan.clarify, "project");
      stage.save(x, plan);
      const next = await ask("~/projects/sample");
      assert.equal(next.plan.kind, "dispatch", next.plan.answer);
      assert.equal(next.plan.cwd, project);
      assert.deepEqual(next.plan.sources, [x.id, next.x.id]);
    },
  );
  check(
    "a misspelled path cannot select the focused project",
    async ({ seed, ask }) => {
      seed();
      const { plan } = await ask(
        "Investigate the parser in ~/projects/sampple",
      );
      assert.equal(plan.clarify, "project");
    },
  );
  check(
    "status is read-only even when the user mentions cancellation",
    async ({ seed, ask }) => {
      seed();
      const { plan } = await ask(
        "Do not cancel any work. Show me the status of all tasks.",
      );
      assert.equal(plan.kind, "status");
    },
  );
}
