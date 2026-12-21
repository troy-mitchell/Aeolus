import assert from "node:assert/strict";
import { test } from "node:test";
import { append, describe, type Memory } from "../src/modules/topics/memory.ts";
import { TopicSearch, shortlist } from "../src/modules/topics/search.ts";

const signal = new AbortController().signal;
function thread(
  id: string,
  text: string,
  title = "General",
  project = "studio",
) {
  return append(describe(id, title, "/private/" + project), [
    { role: "request", text },
  ]);
}

test("a semantic paraphrase can recover an old subject among hundreds of newer discussions", async (t) => {
  const index = new TopicSearch();
  t.after(() => index.close());
  const original = thread(
    "old",
    "Fix duplicate notification delivery after retries",
  );
  const older = append(original, [
    { role: "request", text: "Check the window focus instead" },
  ]);
  const subjects = Array.from({ length: 500 }, (_, n) =>
    thread(
      String(n),
      "Inspect the motor controller, bearing " + n,
      "Calibration " + n,
    ),
  );
  const all = [...subjects, older];
  const result = await index.find(
    "The alerts are still being sent twice",
    all,
    signal,
  );
  assert.equal(result[0].subjectId, older.id);
  assert(result[0].terms.includes("notification"));
  assert(result.length <= shortlist);
  assert.equal(
    (await index.find("Inspect the motor controller", all, signal)).length,
    shortlist,
  );
  assert.deepEqual(await index.find("...", all, signal), []);
  assert.deepEqual(await index.find("Nothing", [], signal), []);
});

test("one busy subject cannot monopolize candidates or disclose a private passage", async (t) => {
  const index = new TopicSearch();
  t.after(() => index.close());
  const subject = thread("a", "Install pressure transducer");
  const all = [
    append(
      subject,
      Array.from({ length: 50 }, () => ({
        role: "reply",
        text: "Need to calibrate the pressure transducer /private/workspace user@host.test api_key=privateonly",
      })),
    ),
    thread("b", "Replace the pressure transducer battery"),
    thread("c", "Publish music to streaming services"),
  ];
  const matches = await index.find(
    "Recalibrate the pressure transducer",
    all,
    signal,
  );
  assert.deepEqual(
    new Set(matches.map((m) => m.subjectId)),
    new Set(["a", "b"]),
  );
  assert.equal(matches.length, 2);
  assert(matches.every((m) => m.terms.length <= 5));
  assert.doesNotMatch(
    JSON.stringify(matches),
    /Need to|private|workspace|host|api_key/,
  );
});

test("lexical fallback retrieves identifiers, project labels and historical topics with no vector file", async () => {
  let encoded: string[] = [];
  const index = new TopicSearch({
    embed(text) {
      encoded.push(text);
      return null;
    },
    close() {},
  });
  const first = thread("a", "Check detector QX391", "Equipment", "weather");
  const second = thread(
    "b",
    "Fix the purchase receipts",
    "Accounting",
    "ledger",
  );
  const docs = [first, second];
  const hits = async (query: string, subjects: Memory[] = docs) =>
    (await index.find(query, subjects, signal)).map((m) => m.subjectId);
  assert.deepEqual(await hits("inspect QX391"), ["a"]);
  assert.deepEqual(await hits("Weather"), ["a"]);
  assert.deepEqual(await hits("Receipts"), ["b"]);
  assert.deepEqual(await hits("Accounting"), ["b"]);
  assert.deepEqual(await hits("Continue"), []);
  assert.equal(encoded.filter((s) => s === "Equipment").length, 1);
  const mark = String.fromCodePoint(0x3400, 0x3401);
  const symbol = thread("mark", "Engrave " + mark, "...");
  assert.deepEqual(await hits(mark, [symbol, second]), ["mark"]);
  assert(!encoded.includes("..."));
  encoded = [];
  const next = append(first, [{ role: "reply", text: "Calibrated altimeter" }]);
  assert.deepEqual(await hits("Altimeter", [next, second]), ["a"]);
  assert.deepEqual(encoded, ["Altimeter", "Calibrated altimeter"]);
  assert.deepEqual(await hits("QX391", [next, second]), ["a"]);
});

test("aborting a cold index never returns partial matches", async (t) => {
  const controller = new AbortController();
  const index = new TopicSearch({
    embed() {
      controller.abort();
      return null;
    },
    close() {},
  });
  const docs = [thread("sample", "A shared task")];
  await assert.rejects(index.find("shared", docs, controller.signal), {
    name: "AbortError",
  });
  await assert.rejects(index.find("shared", docs, controller.signal), {
    name: "AbortError",
  });
  t.after(() => index.close());
});

test("similar reports keep the two strongest choices without crowding out other explanations", async (t) => {
  const index = new TopicSearch();
  t.after(() => index.close());
  const chart = thread("chart", "Rotate chart labels to stop text collisions");
  const repeated = Array.from({ length: 30 }, (_, i) =>
    thread("display" + i, "lighting fix a screen bug"),
  );
  const found = await index.find(
    "Fix overlapping captions on the graph",
    [...repeated, chart],
    signal,
  );
  assert.equal(found.length, shortlist);
  assert.deepEqual(
    found.slice(0, 2).map((m) => m.subjectId),
    ["display0", "display1"],
  );
  assert(found.some((m) => m.subjectId === "chart"));
});

test("identical reports cannot fill every slot while a different topic qualifies", async (t) => {
  const index = new TopicSearch({
    embed(text) {
      if (text === "General") return null;
      return text.includes("gasket")
        ? Float32Array.of(0.4, Math.sqrt(0.84))
        : Float32Array.of(1, 0);
    },
    close() {},
  });
  t.after(() => index.close());
  const repeated = Array.from({ length: 24 }, (_, i) =>
    thread("example" + i, "The indicator light is on"),
  );
  const other = thread("other", "Replace the gasket");
  const matches = await index.find(
    "Investigate this warning",
    [...repeated, other],
    signal,
  );
  assert.deepEqual(
    matches.map((m) => m.subjectId),
    ["example0", "example1", "other", "example2", "example3", "example4"],
  );
  assert(!JSON.stringify(matches).includes("The indicator"));
});

test("a literal project label helps distinguish the same task without losing its terms", async (t) => {
  const index = new TopicSearch();
  t.after(() => index.close());
  const task = "Calibrate the wind tunnel";
  const found = await index.find(
    "Check the wind tunnel in West-Lab",
    [
      thread("elsewhere", task, "Tests", "east-lab"),
      thread("other", "Inspect a motor", "Tests", "west-lab"),
      thread("wanted", task, "Tests", "west-lab"),
    ],
    signal,
  );
  assert.equal(found[0].subjectId, "wanted");
  assert(found[0].terms.includes("tunnel"));
  assert.equal(found[0].project, "west-lab");
  assert(!found.find((m) => m.subjectId === "elsewhere")?.project);
  assert.doesNotMatch(JSON.stringify(found), /private|east-lab/);
});

test("a topic split between the goal and the latest reply is found as one summary", async (t) => {
  const inputs: string[] = [];
  const query = "Revisit the backup schedule";
  const index = new TopicSearch({
    embed(text) {
      inputs.push(text);
      const related =
        text === query ||
        (text.includes("Archive") && text.includes("overnight"));
      return Float32Array.from(related ? [1, 0] : [0, 1]);
    },
    close() {},
  });
  t.after(() => index.close());
  const goal = thread("one", "Archive logs");
  const other = thread("two", "Inspect the voltage");
  const target = append(goal, [
    { role: "request", text: "Change the frequency" },
    { role: "reply", text: "The process runs overnight" },
  ]);
  const find = (m: Memory) => index.find(query, [other, m], signal);
  const first = await find(target);
  assert.deepEqual(
    first.map((m) => m.subjectId),
    [target.id],
  );
  assert(first[0].terms.includes("archive"));
  assert(first[0].terms.includes("overnight"));
  assert.deepEqual(await find(target), first);
  assert.equal(
    inputs.filter((s) => s.includes("Archive") && s.includes("overnight"))
      .length,
    1,
  );
  const revised = append(target, [{ role: "reply", text: "Now at noon" }]);
  assert.deepEqual(await find(revised), []);
  assert.equal(inputs.filter((s) => s === "Archive logs").length, 1);
});

test("a shared ideograph can break a tie but cannot establish a topic by itself", async (t) => {
  // A single Unicode identifier, with no language-specific routing rules.
  const mark = String.fromCodePoint(0x20000);
  const index = new TopicSearch({
    embed(text) {
      if (text === mark) return null;
      return Float32Array.of(1);
    },
    close() {},
  });
  t.after(() => index.close());
  const docs = [
    thread("other", "Adjust the rotor"),
    thread("selected", "Measure the shaft " + mark),
  ];
  const matches = await index.find("Verify component " + mark, docs, signal);
  assert.deepEqual(
    matches.map((m) => m.subjectId),
    ["selected", "other"],
  );
  assert(!JSON.stringify(matches).includes(mark));
  assert.deepEqual(await index.find(mark, docs, signal), []);
});

test("model numbers remain distinct when a shared message would fill the labels", async (t) => {
  const index = new TopicSearch({
    embed() {
      return null;
    },
    close() {},
  });
  t.after(() => index.close());
  const candidates = ["QXZ-910", "QXZ-911", "QXZ-912"].map((number, i) =>
    thread(
      number,
      "Maintenance recommendations documentation photographs administration " +
        [
          "casing panels clearance hinge",
          "wiring relay splice cable",
          "joint bearing shaft seal",
        ][i] +
        " " +
        number,
    ),
  );
  const result = await index.find("QXZ-911", candidates, signal);
  assert.deepEqual(
    result.map((m) => m.subjectId),
    ["QXZ-911"],
  );
  assert.deepEqual(result[0].terms, [
    "cable",
    "qxz-911",
    "relay",
    "splice",
    "wiring",
  ]);
});

test("a wider population measures rarity without widening the results", async (t) => {
  const index = new TopicSearch({
    embed() {
      return null;
    },
    close() {},
  });
  t.after(() => index.close());
  const sole = thread("sole", "Review the interface documents");
  const others = [
    "door hinges",
    "workshop manual",
    "hydraulic pump",
    "fan belt",
    "radiator cap",
    "brake pads",
  ].map((item, i) =>
    thread("other" + i, "Review the " + item, "General", "east"),
  );
  const query = "Review the telemetry schema";
  const alone = await index.find(query, [sole], signal);
  assert.deepEqual(
    alone.map((m) => [m.subjectId, m.topical]),
    [["sole", false]],
  );
  assert.deepEqual(await index.find(query, [sole], signal, others), []);
  const specific = await index.find(
    "Revise the interface documents",
    [sole],
    signal,
    [sole, ...others],
  );
  assert.deepEqual(
    specific.map((m) => [m.subjectId, m.topical]),
    [["sole", true]],
  );
  assert(specific[0].terms.includes("interface"));
});

test("lexical topic hints need distinct evidence even in a sparse or unrelated index", async (t) => {
  const index = new TopicSearch({ embed: () => null, close() {} });
  t.after(() => index.close());
  const others = [
    thread("other", "Draft release notes", "General", "east"),
    thread("next", "Check the startup", "General", "east"),
  ];
  for (const [request, unrelated, related] of [
    [
      "Inspect the interface documents",
      "Inspect the fan belt",
      "Compare interface documents",
    ],
    ["调研两份接口文档的关系", "调研一下冷却器", "对比接口文档"],
  ]) {
    const sole = thread("sole", request);
    for (const population of [[], others]) {
      const [weak] = await index.find(unrelated, [sole], signal, population);
      assert.equal(weak.subjectId, sole.id);
      assert.equal(weak.topical, false, unrelated);
      const [match] = await index.find(related, [sole], signal, population);
      assert.equal(match.topical, true, related);
    }
  }
  const [repeated] = await index.find(
    "Inspect Inspect",
    [thread("only", "Inspect Inspect Inspect")],
    signal,
  );
  assert.equal(repeated.topical, false);
  for (const id of ["ZQX-7", "QX391", "A1"]) {
    const [hit] = await index.find(
      "Measure " + id,
      [thread("id", "Replace " + id)],
      signal,
    );
    assert.equal(hit.topical, true, id);
  }
});

test("strong semantic evidence can identify a topic without lexical overlap", async (t) => {
  const index = new TopicSearch({
    embed: () => Float32Array.of(1),
    close() {},
  });
  t.after(() => index.close());
  const [hit] = await index.find(
    "Duplicate alerts",
    [thread("id", "Messages arrive twice")],
    signal,
  );
  assert.equal(hit.topical, true);
});

test("a project label alone is not topical evidence", async (t) => {
  const index = new TopicSearch({
    embed() {
      return null;
    },
    close() {},
  });
  t.after(() => index.close());
  const found = await index.find(
    "Draft a telemetry schema for west-lab",
    [thread("a", "Calibrate the wind tunnel", "Tests", "west-lab")],
    signal,
  );
  assert.deepEqual(found, [
    { subjectId: "a", project: "west-lab", topical: false, terms: [] },
  ]);
});

test("short shared fragments rank a passage without making it topical", async (t) => {
  const index = new TopicSearch({
    embed() {
      return null;
    },
    close() {},
  });
  t.after(() => index.close());
  const sole = thread("sole", "Errors in naming and codes");
  const others = [
    thread("a", "Draft release notes", "General", "east"),
    thread("b", "Check the startup", "General", "east"),
  ];
  const found = await index.find(
    "Explain what it is in detail and why",
    [sole],
    signal,
    [sole, ...others],
  );
  assert.deepEqual(
    found.map((m) => [m.subjectId, m.topical]),
    [["sole", false]],
  );
});
