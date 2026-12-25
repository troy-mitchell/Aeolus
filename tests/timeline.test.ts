import { test } from "node:test";
import assert from "node:assert/strict";
import type { Entry } from "../src/core/db.ts";
import {
  addressEntries,
  projectCommands,
  timeline,
} from "../src/server/timeline.ts";
import { setup } from "./fixture.ts";

const root = { subject: "one", id: "r1", attempt: "a" };
const other = { subject: "two", id: "r2" };
const dispatch = {
  id: "x",
  subject: "one",
  kind: "dispatch" as const,
  run: "r1",
};
const input = { id: "n", subject: "one", run: "r1", at: 3 };
const row = (at: number, role = "You", fields: Partial<Entry> = {}): Entry => ({
  text: "identical",
  role,
  subject: "one",
  run: "r1",
  id: "e" + at,
  at,
  ...fields,
});
const consoleRow = (at: number, role = "You", run = "x") =>
  row(at, role, { subject: "main", run });

test("late project replies and parallel jobs do not move older requests past new dispatches", () => {
  const data = {
    exchanges: [dispatch],
    inputs: [],
    runs: [root, other, { subject: "two", id: "child", parent: "r2" }],
    entries: [
      row(1, "You", { subject: "two", run: "r2" }),
      consoleRow(2),
      row(3),
      consoleRow(4, "Console"),
      row(5, "Delegated task", {
        subject: "two",
        run: "child",
        kind: "assignment",
      }),
      row(6, "Architect"),
      row(7, "You", { subject: "main", id: "e6" }),
      row(8, "Architect", { subject: "two", run: "r2" }),
      row(9, "Architect", { subject: "two", run: "r1" }),
      row(10, "Architect", { run: undefined }),
      consoleRow(11, "Waiting", "child"),
    ],
  };
  const before = structuredClone(data);
  assert.deepEqual(timeline(data), [
    { target: 0, entries: [0, 7, 10], run: 1 },
    { exchange: 0, target: 2, entries: [3, 6], run: 0 },
  ]);
  assert.deepEqual(data, before);
});

test("input IDs anchor the original and follow-up replies even in reverse completion order", () => {
  const turns = timeline({
    exchanges: [{ ...dispatch, inputId: "n" }],
    runs: [root],
    inputs: [{ ...input, status: "completed" }],
    entries: [
      row(1),
      consoleRow(2),
      row(3, "You", { inputId: "n" }),
      consoleRow(4, "Console"),
      row(5, "Architect", { inputId: "n", commandIds: ["n"] }),
      row(6, "Architect", { commandIds: ["a"] }),
    ],
  });
  assert.deepEqual(turns, [
    { target: 0, entries: [0, 5] },
    { exchange: 0, target: 2, entries: [4], run: 0 },
  ]);
});

test("a background return stays in its project unless it is the report", () => {
  const turn = (fields: Partial<Entry>, mirrored = false) =>
    timeline({
      exchanges: [],
      runs: [root],
      inputs: [],
      entries: [
        row(1),
        row(2, "Architect", { architect: "claude", ...fields }),
        ...(mirrored ? [row(3, "one", { subject: "main", id: "e2" })] : []),
      ],
    });
  assert.deepEqual(turn({ commandIds: [] }), [
    { target: 0, entries: [0], run: 0 },
  ]);
  for (const commandIds of [undefined, ["a"]])
    assert.deepEqual(turn({ commandIds }), [
      { target: 0, entries: [0, 1], run: 0 },
    ]);
  // Daemons before live replies mirrored each return. That history stays.
  assert.deepEqual(turn({ commandIds: [] }, true), [
    { target: 0, entries: [0, 2], run: 0 },
  ]);
});

test("a confirmed background correction takes the live card after a daemon upgrade", () => {
  const initial = {
    ...root,
    started: 1,
    interimReply: {
      attempt: "a",
      at: 2,
      id: "a:0",
      text: "earlier",
      truncated: false,
    },
  };
  const command = {
    ...input,
    mode: "interrupt" as const,
    attempt: "a",
    status: "started" as const,
  };
  const data = {
    exchanges: [],
    entries: [row(1), row(3, "You", { inputId: "n" })],
    runs: [structuredClone(initial)],
    inputs: [command],
  };
  projectCommands(data);
  projectCommands(data);
  assert.deepEqual(data.runs[0].interimReply, undefined);
  assert.deepEqual(timeline(data), [
    { target: 0, entries: [0], previous: { run: 0, segment: 0 } },
    { target: 1, entries: [1], run: 0 },
  ]);
  for (const change of [
    { mode: "step" as const },
    { mode: "queue" as const },
    { at: 0 },
    { attempt: "old" },
    { subject: "other" },
    { run: "other" },
    ...(
      [
        "unknown",
        "sending",
        "queued",
        "held",
        "rejected",
        "interrupted",
      ] as const
    ).map((status) => ({ status })),
  ]) {
    const run = structuredClone(initial);
    projectCommands({ runs: [run], inputs: [{ ...command, ...change }] });
    assert.deepEqual(run, initial);
  }
});

test("consecutive corrections each keep the old card with its own prompt and reply", () => {
  const run = {
    ...root,
    started: 1,
    interruptTimeline: {
      attempt: "a",
      segments: [
        { id: "n", started: 5 },
        { id: "n2", started: 9 },
      ],
    },
  };
  const data = {
    inputs: [
      {
        ...input,
        mode: "interrupt" as const,
        attempt: "a",
        status: "interrupted" as const,
      },
      {
        ...input,
        mode: "interrupt" as const,
        attempt: "a",
        id: "n2",
        at: 7,
        status: "completed" as const,
      },
    ],
    entries: [
      row(1),
      row(3, "You", { inputId: "n" }),
      row(7, "You", { inputId: "n2" }),
      row(10, "Architect", { commandIds: ["n"] }),
    ],
    runs: [run],
    exchanges: [],
  };
  const copy = structuredClone(run);
  projectCommands(data);
  assert.deepEqual(run, copy);
  assert.deepEqual(timeline(data), [
    { target: 0, entries: [0], previous: { run: 0, segment: 0 } },
    { target: 1, entries: [1, 3], previous: { run: 0, segment: 1 } },
    { target: 2, entries: [2], run: 0 },
  ]);
});

test("held turns keep their position through promotion and do not steal live progress", () => {
  const exchanges = [{ ...dispatch, inputId: "n" }];
  for (const released of [false, true]) {
    const run = released ? "new" : "r1";
    const turns = timeline({
      exchanges,
      runs: [root, other, { ...root, id: "new" }],
      inputs: [{ ...input, run, status: released ? "released" : "held" }],
      entries: [
        row(1),
        consoleRow(2),
        row(4, "You", { subject: "two", run: "r2" }),
        row(8, "You", { run, inputId: "n", id: "n" }),
      ],
    });
    assert.deepEqual(turns, [
      { target: 0, entries: [0], run: 0 },
      { exchange: 0, target: 3, entries: [], ...(released ? { run: 2 } : {}) },
      { target: 2, entries: [2], run: 1 },
    ]);
  }
});

test("a failed native receipt is visible once and does not steal the running card", () => {
  for (const status of ["unknown", "rejected"] as const) {
    assert.deepEqual(
      timeline({
        exchanges: [],
        runs: [root],
        inputs: [{ ...input, status }],
        entries: [
          row(1),
          row(3, "You", { inputId: "n" }),
          row(4, status === "unknown" ? "Needs review" : "Not delivered", {
            inputId: "n",
          }),
          row(5, "You", { subject: "main", inputId: "n" }),
        ],
      }),
      [
        { target: 0, entries: [0], run: 0 },
        { target: 1, entries: [1] },
      ],
    );
  }
});

test("an addressed reply keeps its identity when pending, final or unlinked in older data", () => {
  for (const pendingAnswer of [true, undefined] as const) {
    const entries = [
      row(1),
      row(2, "Architect"),
      row(4, "You", { answerTo: "e2", pendingAnswer }),
      consoleRow(3),
      consoleRow(5, "Console"),
      row(6, "Architect"),
    ];
    const data = { runs: [root], inputs: [], entries };
    assert.deepEqual(
      timeline({
        ...data,
        exchanges: [{ ...dispatch, kind: "answer", inputId: "e4" }],
      }),
      [
        { target: 0, entries: [0, 1] },
        { exchange: 0, target: 2, entries: [4, 5], run: 0 },
      ],
    );
    assert.deepEqual(
      timeline({ ...data, exchanges: [{ ...dispatch, kind: "answer" }] }),
      [
        { target: 0, entries: [0, 1, 2, 5], run: 0 },
        { exchange: 0, entries: [4] },
      ],
    );
  }
});

test("old standalone console notices survive and a missing request cannot create a floating card", () => {
  assert.deepEqual(
    timeline({
      exchanges: [{ id: "old" }],
      runs: [root],
      inputs: [],
      entries: [consoleRow(1, "Console", "old"), consoleRow(2, "Status", "r1")],
    }),
    [{ exchange: 0, entries: [0] }, { entries: [1] }],
  );
});

test("imported messages stay in their own subject and never borrow the first managed progress card", () => {
  const imported = (at: number, role: string, subject = "one") =>
    row(at, role, { subject, run: undefined });
  const entries = [
    imported(1, "Architect"),
    imported(2, "You"),
    imported(3, "Architect"),
    imported(4, "Architect"),
    imported(5, "Architect", "two"),
    imported(6, "You", "two"),
    imported(7, "Architect", "two"),
    row(8),
    row(9, "Architect"),
    imported(10, "Architect"),
    row(11, "Delegation", { run: undefined, kind: "status" }),
  ];
  assert.deepEqual(
    timeline({ runs: [root], entries, inputs: [], exchanges: [] }),
    [
      { target: 0, entries: [0] },
      { target: 1, entries: [1, 2, 3] },
      { target: 4, entries: [4] },
      { target: 5, entries: [5, 6] },
      { target: 7, entries: [7, 8], run: 0 },
    ],
  );
});

test("view addresses for pre-ID entries survive unrelated removal and cannot collide with a command", () => {
  const early = row(1, "You", { id: undefined });
  const reply = row(1, "Architect", { id: undefined });
  const known = row(2, "You");
  const entries = [early, reply, known];
  const original = structuredClone(entries);
  const visible = addressEntries(entries);
  assert.equal(visible[2].id, known.id);
  assert.match(visible[0].id!, /^legacy:/);
  assert.notEqual(visible[0].id, visible[1].id);
  assert.deepEqual(
    addressEntries([{ ...early, subject: "two" }, ...entries]).slice(1),
    visible,
  );
  assert.deepEqual(entries, original);
});

test("direct subject messages survive restart without creating another exchange or inbox copy", async (t) => {
  const f = await setup();
  t.after(f.close);
  await f.follow("hello");
  const view = await f.until((s) => s.runs[0]?.status === "completed");
  assert.deepEqual(view.timeline, [{ target: 0, entries: [0, 1], run: 0 }]);
  assert.equal(view.exchanges.length, 0);
  assert.equal(view.entries.length, 2);
  assert.deepEqual(
    view.inbox.map((i: any) => i.id),
    [view.entries[1].id],
  );
  await f.restart();
  const next = await f.api();
  assert.deepEqual(next.timeline, view.timeline);
  assert.deepEqual(next.inbox, view.inbox);
});
