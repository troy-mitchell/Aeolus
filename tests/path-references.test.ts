import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { Exchange, Subject } from "../src/core/db.ts";
import { pathEvidence, workspaceHint } from "../src/modules/mainstage/paths.ts";
import { call, consoleFixture, project } from "./console-fixture.ts";

type Fixture = ReturnType<typeof consoleFixture>;

test("a missing workspace cannot match a path or stop scanning other candidates", () => {
  assert.equal(workspaceHint("Inspect /tmp/site", ""), undefined);
  assert.equal(workspaceHint("Inspect /tmp/site", "/tmp/site"), "/tmp/site");
});

function focus(f: Fixture, cwd = project) {
  const s: Subject = {
    id: randomUUID(),
    session: randomUUID(),
    cwd,
    key: cwd,
    adapter: "claude",
    title: "Preview services",
    turns: 1,
    resume: true,
  };
  f.db.create(s);
  const { exchangeId } = f.stage.accept("List the preview services.");
  f.stage.save(f.db.get<Exchange>("exchanges", exchangeId), {
    kind: "dispatch",
    subject: s.id,
  });
  return s;
}

test("an explicit directory and a review link create one new subject without a directory prompt", async (t) => {
  const url = "http://review.example:8080/c/library/+/431/2";
  const text =
    project +
    " contains our earlier commits. Rebase them and address the review at " +
    url +
    ". Report the changes.";
  const f = consoleFixture(t, (req, exchangeId) => {
    assert.equal(req.text, text);
    return call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Address review feedback", cwd: project },
      refs: [url],
    });
  });
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.subject(x.subject!).cwd, project);
  assert.equal(f.db.all("subjects").length, 1);
  assert.equal(f.db.run(x.run!).text, text);
  assert.equal(f.db.all("runs").length, 1);
  assert.equal(f.db.pendingNotices().length, 0);
  assert.equal(f.requests.length, 1);
});

test("web paths, queries and fragments cannot select or obscure a local project", () => {
  const cwd = "/tmp/work";
  for (const url of [
    "http://code.example:8080/c/project/+/32/4",
    "https://code.example/group/-/merge_requests/8",
    "https://docs.example/#/guide/a",
    "https://code.example/search?file=/tmp/work&from=../ref",
    "HTTPS://code.example/review?ref=~/project",
    "https://code.example" + cwd,
    "https://host.example/?next=https://docs.example/#/path",
    "http://[::1]:8080/#/path?workspace=/tmp/work",
  ]) {
    assert(pathEvidence("See " + url), url);
    assert(!pathEvidence("See " + url, cwd), url);
    assert.equal(workspaceHint("See " + url, cwd), undefined);
    assert(pathEvidence("Use " + cwd + " and see <" + url + ">", cwd), url);
    assert(pathEvidence("[details](" + url + ") in " + cwd, cwd), url);
    for (const suffix of [
      " /other",
      ",/other",
      "\n~/other",
      ") /other",
      " ./trace",
    ]) {
      assert(
        !pathEvidence("Use " + cwd + " and see " + url + suffix, cwd),
        url + suffix,
      );
    }
  }
  assert(!pathEvidence("Use /tmp/work and http://host:bad/+/ref", cwd));
});

test("only a complete, literal web link can be ignored in path metadata", async (t) => {
  const url = "https://review.example/check?dir=/tmp/sample";
  let reference = url;
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Inspect review", cwd: project },
      pathReferences: [reference, "/tmp/trace.log"],
    }),
  );
  const text =
    "Use " + project + " to compare /tmp/trace.log with " + url + ".";
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.run(x.run!).text, text);
  for (reference of [url + "/missing", "/tmp/sample", url.split("?")[0]]) {
    assert.equal((await f.ask(text)).clarify, "project");
  }
  assert.equal(f.db.all("runs").length, 1);
});

test("a linked follow-up keeps the selected subject and verifies local references separately", async (t) => {
  const url = "https://review.example/changes/+/23?file=/var";
  const f = consoleFixture(t, (req, exchangeId) => {
    const hints = JSON.parse(req.history.split("\n").at(-1)!);
    assert.equal(hints.focus, s.id);
    return call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      pathReferences: ["/tmp/trace.log"],
    });
  });
  focus(f, "/var");
  const s = focus(f);
  const text =
    "Follow up on " + url + " and compare /tmp/trace.log with the result.";
  const x = await f.ask(text);
  assert.equal(x.subject, s.id, x.answer);
  assert.equal(f.db.run(x.run!).text, text);
  assert.equal(f.db.all("subjects").length, 2);
});

test("a URL cannot supply a missing directory or resolve conflicting local paths", async (t) => {
  const url = "https://review.example/changes?dir=" + project;
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Review project", cwd: project },
    }),
  );
  for (const text of [
    "Review " + url,
    "Review " + project + " at " + url + " and /var",
    "Review " + project + " and /var using " + url,
  ]) {
    assert.equal((await f.ask(text)).clarify, "project", text);
  }
  assert.equal(f.db.all("subjects").length, 0);
  assert.equal(f.db.all("runs").length, 0);
});

test("quoted report paths stay in a follow-up without changing the workspace or adding context", async (t) => {
  const paths = ["~/previews/.../build-7", "/tmp/manual-preview"];
  const table = [
    "Port | Location",
    "8101 | " + paths[0],
    "8102 | " + paths[1],
    "8103 | Public site",
  ].join("\n");
  const f = consoleFixture(t, (req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: JSON.parse(req.history.split("\n").at(-1)!).focus,
      pathReferences: paths,
    }),
  );
  const s = focus(f);
  f.db.entry(s.id, "Architect", table);
  f.restart();
  const text =
    "  " + table + "\nStop those three. Why did you skip the relay?  ";
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(x.subject, s.id);
  assert.equal(f.db.run(x.run!).text, text);
  assert.equal(f.db.subject(s.id).cwd, project);
  assert.equal(f.db.subject(s.id).session, s.session);
  assert.equal(f.requests.length, 1);
  assert.equal(f.db.active().length, 1);
  assert.equal(f.db.pendingNotices().length, 0);
});

test("paths in stack traces and quoted files may repeat while a project remains explicit", async (t) => {
  const refs = [
    "/cache/build.rs",
    "./src/lib.rs",
    "../old.log",
    "~/sample log",
    "/tmp/second log",
    "/cache/build.rs",
  ];
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      cwd: project,
      pathReferences: refs,
    }),
  );
  const s = focus(f);
  const text = [
    "Investigate in " + project,
    "at /cache/build.rs:24:7 and /cache/build.rs:30:2",
    "from (./src/lib.rs:17) and ../old.log.",
    'Compare with "~/sample log".',
    "Then check “/tmp/second log”.",
  ].join("\n");
  const x = await f.ask(text);
  assert.equal(x.subject, s.id, x.answer);
  assert.equal(f.db.run(x.run!).text, text);
});

test("a new project needs its own verified directory even when all other paths are references", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: {
        title: "Read logs",
        cwd: req.text.includes(project) ? project : undefined,
      },
      pathReferences: ["/var/log/build.log"],
    }),
  );
  const text = "Investigate /var/log/build.log";
  assert.equal((await f.ask(text)).clarify, "project");
  assert.equal(f.db.active().length, 0);
  const x = await f.ask(text + " in " + project);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.subject(x.subject!).cwd, project);
  assert.equal(f.db.run(x.run!).text, x.text);
});

test("the bound directory stays visible when a model labels every path as a reference", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      pathReferences: [project, "/tmp/service.log"],
    }),
  );
  const s = focus(f);
  const text =
    "Continue the preview investigation in " +
    project +
    " using /tmp/service.log.";
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(x.subject, s.id);
  assert.equal(f.db.run(x.run!).text, text);
  for (const invalid of [
    "Use /tmp/service.log.",
    text + " Switch to /var.",
    text.replace(project, project + "-sibling"),
  ]) {
    const next = await f.ask(invalid);
    assert.equal(next.clarify, "project");
    assert(!next.run);
  }
  assert.equal(f.db.active().length, 1);
});

test("repeating a new workspace in reference metadata cannot erase it or provide absent evidence", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      newTopic: { title: "Preview audit", cwd: project },
      pathReferences: [project, "/tmp/preview.log"],
    }),
  );
  const log = "Inspect /tmp/preview.log";
  for (const invalid of [
    log,
    log + " in " + project + "-other",
    log + " in " + project + " and /var",
  ]) {
    assert.equal((await f.ask(invalid)).clarify, "project");
    assert.equal(f.db.active().length, 0);
  }
  const text = log + " in " + project;
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.subject(x.subject!).cwd, project);
  assert.equal(f.db.run(x.run!).text, text);
});

test("unverified references cannot cover a workspace conflict, a second path or a missing project", async (t) => {
  let pathReferences: string[] = [];
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      pathReferences,
    }),
  );
  const other = focus(f, "/var");
  const s = focus(f);
  const cases: [string, string[]][] = [
    ["Inspect this report", ["/invented"]],
    ["Review /tmp/sample-old", ["/tmp/sample"]],
    ["Review /tmp/sample.rs", ["/tmp/sample"]],
    ["Review /data/tmp/sample", ["/tmp/sample"]],
    ["Review https://example.test/tmp/sample", ["/tmp/sample"]],
    ['Review "/tmp/sample log"', ["/tmp/sample"]],
    ["Review /tmp/sample log", ["/tmp/sample log"]],
    ["Review /tmp/sample and /other", ["/tmp/sample and /other"]],
    ["Review /tmp/sample and /other", ["/tmp/sample"]],
    ["Review /tmp/sample and /other", ["/tmp/sample", "/invented"]],
    ["Review /tmp/sample", ["sample"]],
    ["Review /tmp/sample", ["/"]],
    ["Review /tmp/sample", ["tmp/sample"]],
    ['Review "/tmp/sample" and "/var"', ['/tmp/sample" and "/var']],
    ["Review /tmp/sample,/var", ["/tmp/sample,/var"]],
    ["Review /tmp/sample\n/var", ["/tmp/sample\n/var"]],
    ["Inspect " + other.cwd, [other.cwd]],
    ["Inspect /var, then summarize.", ["/var,"]],
    ["Inspect /tmp/../var.", ["/tmp/../var."]],
    ["Inspect /tmp/../var/", ["/tmp/../var/"]],
    ["Inspect /tmp/sample", ["/tmp/sample", "/tmp"]],
    ["/tmp/sample", ["/tmp/sample"]],
    ['"/tmp/sample"', ["/tmp/sample"]],
    ["Review /tmp/one:2", ["/tmp/one", "/tmp/one:2"]],
  ];
  for (const [text, refs] of cases) {
    pathReferences = refs;
    const x = await f.ask(text);
    assert.equal(x.kind, "clarify", text + " " + x.answer);
    assert(!x.run);
  }
  assert.equal(f.db.active().length, 0);
});

test("the model cannot use a path reference to release a saved task or change the recipient", async (t) => {
  let replyTo: string | undefined;
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      replyTo,
      cwd: project,
      pathReferences: replyTo ? ["/log"] : undefined,
    }),
  );
  const s = focus(f);
  const original = await f.ask("Inspect /var");
  assert.equal(original.clarify, "project");
  replyTo = original.id;
  const invalid = await f.ask("Read /log in " + project);
  assert.equal(invalid.clarify, "project");
  assert.deepEqual(invalid.sources, [original.id]);
  assert.equal(f.db.active().length, 0);
});

test("concurrent follow-ups reject a sibling's exchange ID even when the subject and path match", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) => {
    assert(req.system.endsWith("exchangeId=" + exchangeId));
    return call("dispatch_to_subject", {
      exchangeId: req.text.startsWith("First") ? second : exchangeId,
      subjectId: s.id,
      pathReferences: ["/tmp/trace.log"],
    });
  });
  const s = focus(f);
  const first = f.stage.accept("First check /tmp/trace.log").exchangeId;
  const second = f.stage.accept("Second check /tmp/trace.log").exchangeId;
  const a = await f.done(first);
  const b = await f.done(second);
  assert.equal(a.kind, "failed");
  assert.match(a.answer!, /Mismatched console exchange/);
  assert.equal(b.kind, "dispatch", b.answer);
  assert.equal(f.db.run(b.run!).text, b.text);
  assert.equal(f.db.active().length, 1);
  assert.equal(f.requests.length, 2);
});

test("model references cannot duplicate a URL or add a note to the worker request", async (t) => {
  const url = "https://example.test/docs/reference";
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      refs: [url, "/tmp/task.txt", "Another instruction"],
      pathReferences: ["/tmp/task.txt"],
    }),
  );
  const s = focus(f);
  const text = "Check /tmp/task.txt against " + url;
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.run(x.run!).text, text);
});

test("reference metadata is bounded and unavailable on session management proposals", async (t) => {
  const cases = [
    call("dispatch_to_subject", {
      subjectId: "x",
      pathReferences: ["/" + "x".repeat(1024)],
    }),
    call("dispatch_to_subject", {
      subjectId: "x",
      pathReferences: Array(33).fill("/log"),
    }),
    call("find_sessions", { cwd: project, pathReferences: ["/log"] }),
    call("manage_subject", { operation: "delete", pathReferences: ["/log"] }),
    call("continue_adoption", {
      clientClosed: true,
      work: "current",
      pathReferences: ["/log"],
    }),
  ];
  const f = consoleFixture(t, (_req, exchangeId) => {
    const next = cases.shift()!;
    assert("call" in next);
    return call(next.call.name, {
      exchangeId,
      ...(next.call.arguments as object),
    });
  });
  const s = focus(f);
  while (cases.length) {
    const x = await f.ask("Read /log");
    assert.equal(x.kind, "failed");
    assert.match(
      x.answer!,
      /Invalid console proposal|Unexpected console action/,
    );
  }
  assert.equal(f.db.subject(s.id).session, s.session);
  assert.equal(f.db.active().length, 0);
});

test("the largest allowed set of reference spans stays entirely in the original message", async (t) => {
  const refs = Array.from({ length: 31 }, (_, i) => "/logs/frame-" + i);
  refs.push("/" + "x".repeat(1023));
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      pathReferences: refs,
    }),
  );
  const s = focus(f);
  const text = "Review the trace without opening files.\n" + refs.join("\n");
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(f.db.run(x.run!).text, text);
  assert.equal(f.requests.length, 1);
});

test("a literal subject ID and a second known workspace survive reference classification", async (t) => {
  let selection: object;
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, ...selection }),
  );
  const a = focus(f);
  const b = focus(f, "/var");
  selection = { subjectId: b.id, pathReferences: ["/tmp/notes"] };
  const different = await f.ask(a.id + " inspect /tmp/notes");
  assert.equal(different.clarify, "subject");
  assert.deepEqual(different.candidates, [a.id]);
  selection = { subjectId: a.id, pathReferences: ["/tmp/notes", "/var"] };
  const conflict = await f.ask(a.id + " inspect /tmp/notes in /var");
  assert.equal(conflict.clarify, "project");
  selection = {
    newTopic: { title: "Check", sameProjectAs: b.id },
    pathReferences: ["/tmp/log"],
  };
  assert.equal(
    (await f.ask("Start elsewhere with /tmp/log")).clarify,
    "project",
  );
  selection = {
    newTopic: { title: "Check", cwd: project },
    pathReferences: ["/tmp/log"],
  };
  assert.equal((await f.ask("Read /tmp/log")).clarify, "project");
  assert.equal(f.db.active().length, 0);
  assert.equal(f.db.all("subjects").length, 2);
});

test("an unresolved path offers the bound workspace once without restating the path or replaying work", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) =>
    req.text === "Check the queue"
      ? call("subject_list", {})
      : call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const s = focus(f);
  const text = "Compare the outstanding results with /tmp/unclassified";
  const q = await f.ask(text);
  assert.equal(q.clarify, "project");
  assert(q.answer!.includes(s.title));
  assert.match(q.answer!, /references/i);
  assert.equal(f.db.active().length, 0);
  const item = f.db.pendingNotices().find((n) => n.source === q.id)!;
  assert.deepEqual(item.form?.choices, [s.cwd]);
  f.restart();
  focus(f, "/var");
  const x = await f.done(f.answer(item, { choices: [0] }).exchangeId!);
  assert.equal(x.subject, s.id, x.answer);
  assert.equal(x.kind, "dispatch");
  assert.equal(f.db.run(x.run!).text, text);
  assert.throws(() => f.answer(item, { choices: [0] }));
  assert.equal(f.db.active().length, 1);
  assert.equal(f.requests.length, 1);
  await f.ask("Check the queue");
  assert(!f.requests.at(-1)!.history.includes(s.cwd));
});

test("a declined workspace suggestion never authorizes the earlier request", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const s = focus(f);
  const q = await f.ask("Follow this trace /cache/failure");
  const item = f.db.pendingNotices().find((n) => n.source === q.id)!;
  assert(item.form?.choices.length);
  f.answer(item, { decision: "decline" });
  assert.throws(() => f.answer(item, { choices: [0] }));
  const x = await f.ask("Explain the earlier discussion");
  assert.equal(f.db.run(x.run!).text, x.text);
  assert.equal(f.db.active().length, 1);
});

test("a workspace choice queued just before detachment fails without disclosing the directory", async (t) => {
  const f = consoleFixture(t, (req, exchangeId) =>
    req.text === "Check the queue"
      ? call("subject_list", {})
      : call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const s = focus(f);
  await f.ask("Explain the error in /tmp/trace.log");
  const item = f.db.pendingNotices()[0];
  const id = f.answer(item, { choices: [0] }).exchangeId!;
  f.db.put("subjects", { ...s, detached: true });
  const outcome = await f.done(id);
  assert.equal(outcome.kind, "failed");
  assert.match(outcome.answer!, /no longer available/);
  assert.equal(f.requests.length, 1);
  assert.equal(f.db.active().length, 0);
  await f.ask("Check the queue");
  assert(!f.requests.at(-1)!.history.includes(s.cwd));
});

test("selecting a topic and confirming an unresolved path sends only the original question", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("clarify_target", { exchangeId, field: "subject" }),
  );
  const a = focus(f);
  focus(f);
  const text = "Please investigate the failure in /tmp/trace.log";
  const question = await f.ask(text);
  const topic = f.db.pendingNotices().find((n) => n.source === question.id)!;
  assert.equal(question.clarify, "subject");
  const index = question.candidates!.indexOf(a.id);
  const next = await f.done(f.answer(topic, { choices: [index] }).exchangeId!);
  assert.equal(next.clarify, "project");
  assert.deepEqual(next.sources, [question.id]);
  const choice = f.db.pendingNotices().find((n) => n.source === next.id)!;
  assert.deepEqual(choice.form?.choices, [a.cwd]);
  assert.equal(f.db.active().length, 0);
  f.restart();
  const resumed = await f.done(f.answer(choice, { choices: [0] }).exchangeId!);
  assert.equal(resumed.subject, a.id, resumed.answer);
  assert.equal(f.db.run(resumed.run!).text, text);
  assert.equal(f.db.active().length, 1);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.db.pendingNotices(), []);
});

test("a copied passage from the selected subject accounts for an omitted reference", async (t) => {
  let refs: string[] | undefined;
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", {
      exchangeId,
      subjectId: s.id,
      pathReferences: refs,
    }),
  );
  const s = focus(f);
  const result = [
    "| Slot | Location |",
    "| --- | --- |",
    "| 12 | `~/artifacts/.../nightly` |",
    "| 14 | `/tmp/daylight` |",
    "| 37 | External preview |",
    "Private reply details.",
  ].join("\n");
  f.db.entry(s.id, "Architect", result);
  f.restart();
  const text =
    "  12 │ ~/artifacts/.../nightly     \n  14 │ /tmp/daylight    \n  37 │ External preview   Check these again.";
  for (refs of [["/tmp/daylight"], undefined]) {
    const x = await f.ask(text);
    assert.equal(x.kind, "dispatch", x.answer);
    assert.equal(x.subject, s.id);
    assert.equal(f.db.run(x.run!).text, text);
    assert(!f.requests.at(-1)!.history.includes("Private reply details."));
  }
  assert.equal(f.requests.length, 2);
});

test("pasted lines cannot hide a new path, a conflicting project or a quote from another subject", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const other = focus(f, "/var");
  const s = focus(f);
  const quote = "Option A /work/day\nOption B /work/night";
  const request = quote + "\nCheck these options";
  f.db.entry(other.id, "Architect", quote);
  f.db.entry(s.id, "You", quote);
  f.db.entry(s.id, "Execution result", quote);
  const child = f.db.enqueue(s, "Inspect privately");
  f.db.put("runs", {
    ...f.db.run(child.runId),
    status: "completed",
    parent: randomUUID(),
  });
  f.db.entry(s.id, "Architect", quote, child.runId);
  assert.equal((await f.ask(request)).clarify, "project");
  f.db.entry(s.id, "Architect", quote + "\nOption C /var\n/tmp/source");
  for (const text of [
    request.replace("day", "daily"),
    request.replace("day\n", "day\n\n"),
    request + " in /other",
    quote,
    "Option B /work/night\nOption C /var\nReview",
    "Option A /work/day\nCheck it",
    "/tmp/source\nCheck it",
  ]) {
    assert.equal((await f.ask(text)).kind, "clarify", text);
  }
  assert.equal(f.db.active().length, 0);
});

test("a report received during inference cannot turn a conflicting path into evidence", async (t) => {
  const quote = "First /reports/one\nSecond /reports/two";
  const f = consoleFixture(t, (_req, exchangeId) => {
    f.db.entry(s.id, "Architect", quote);
    return call("dispatch_to_subject", { exchangeId, subjectId: s.id });
  });
  const s = focus(f);
  const x = await f.ask(quote + "\nWhich should we use?");
  assert.equal(x.clarify, "project");
  assert.equal(f.db.active().length, 0);
});

test("an unquoted bound workspace with spaces stays local after restart", async (t) => {
  const cwd = join(project, "project A");
  mkdirSync(cwd, { recursive: true });
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const s = focus(f, cwd);
  const text = "Inspect /tmp/trace.log";
  const question = await f.ask(text);
  const [item] = f.db.pendingNotices();
  assert.equal(item.source, question.id);
  assert.deepEqual(item.form?.choices, [cwd]);
  f.restart();
  const result = await f.done(f.answer(item, { choices: [0] }).exchangeId!);
  assert.equal(result.kind, "dispatch", result.answer);
  assert.equal(result.subject, s.id);
  assert.equal(f.db.run(result.run!).text, text);
  assert.equal(f.requests.length, 1);
  assert.equal(f.db.active().length, 1);
  assert.throws(() => f.answer(item, { choices: [0] }));
});

test("rendered list excerpts can end with a request but cannot conceal a new workspace", async (t) => {
  const f = consoleFixture(t, (_req, exchangeId) =>
    call("dispatch_to_subject", { exchangeId, subjectId: s.id }),
  );
  const s = focus(f);
  f.db.entry(
    s.id,
    "Architect",
    "- **Remote checkout.** Use `~/mirror` for `alpha`.\n- **Impact.** All branches are included。",
  );
  const excerpt =
    "• Remote checkout. Use ~/mirror for alpha.\n• Impact. All branches are included。";
  for (const suffix of ["", "Switch to /elsewhere", "改到~/other 做"]) {
    assert.equal((await f.ask(excerpt + suffix)).kind, "clarify");
  }
  const text = excerpt + "只列计划，不要执行。";
  const x = await f.ask(text);
  assert.equal(x.kind, "dispatch", x.answer);
  assert.equal(x.subject, s.id);
  assert.equal(f.db.run(x.run!).text, text);
});

for (const outcome of ["correct", "redirect", "invalid", "timeout"]) {
  test(
    "a grounded path correction stays within one subject: " + outcome,
    async (t) => {
      const f = consoleFixture(t, (req, exchangeId) => {
        if (f.requests.length === 1)
          return call("dispatch_to_subject", {
            exchangeId,
            subjectId: s.id,
            cwd: "~/mirror",
          });
        assert.match(req.system, /workspace check failed/);
        assert.deepEqual(
          req.tools.map((t) => t.name),
          ["dispatch_to_subject", "clarify_target"],
        );
        assert(!req.history.includes("private detail"));
        if (outcome === "timeout") throw Error("provider unavailable");
        return call("dispatch_to_subject", {
          exchangeId,
          subjectId: outcome === "redirect" ? other.id : s.id,
          ...(outcome === "invalid" ? { cwd: "~/mirror" } : {}),
        });
      });
      const other = focus(f, "/var");
      const s = focus(f);
      const excerpt = "Remote checkout ~/mirror\nAll repositories are indexed";
      f.db.entry(s.id, "Architect", excerpt + "\nprivate detail");
      const text = excerpt + "\nVerify again";
      const x = await f.ask(text);
      assert.equal(f.requests.length, 2);
      if (outcome === "correct") {
        assert.equal(x.kind, "dispatch");
        assert.equal(x.subject, s.id);
        assert.equal(f.db.run(x.run!).text, text);
        assert.equal(f.db.all("runs").length, 1);
      } else {
        assert.equal(x.clarify, "project");
        assert.equal(f.db.all("runs").length, 0);
      }
    },
  );
}
