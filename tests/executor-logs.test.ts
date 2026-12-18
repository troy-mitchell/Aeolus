import test from "node:test";
import assert from "node:assert/strict";
import { logs, type LogHost } from "../src/modules/executors/pi/logs.ts";

test("large command context is projected while source, errors and private output remain retrievable", async () => {
  let project!: (input: any) => any;
  let read!: Parameters<NonNullable<LogHost["registerTool"]>>[0]["execute"];
  logs({
    on(name, handler) {
      assert.equal(name, "context");
      project = (input) => handler(input, {});
    },
    registerTool(tool) {
      read = tool.execute;
    },
  });
  const text =
    "begin\n" +
    "line\n".repeat(1500) +
    "fatal: broken\n" +
    "other\n".repeat(1500) +
    "tail";
  const command = {
    role: "toolResult",
    toolName: "bash",
    structuredContent: {output:text},
    isError: true,
    content: [{ type: "text", text }],
  };
  const others = [
    { ...command, toolName: "read" },
    { ...command, role: "user" },
    { ...command, content: [{ type: "text", text: "ok" }] },
    { ...command, content: [{ type: "image", text }] },
  ];
  const {
    messages: [short, ...rest],
  } = project({ messages: [command, ...others] });
  assert.deepEqual(rest, others);
  assert.equal(command.content[0].text, text);
  assert(short.isError);
  assert(!JSON.stringify(short).includes(text));
  const view = short.content[0].text;
  assert(
    view.length < 4200 &&
      view.includes("fatal: broken") &&
      view.endsWith("tail"),
  );
  const handle = /handle (\w+)/.exec(view)![1];
  const get = (offset: number) =>
    read("id", { handle, offset }, undefined, null, {});
  assert((await get(7000)).content[0].text.endsWith(text.slice(7000, 11096)));
  await assert.rejects(get(-1));
  project({ messages: [] });
  await assert.rejects(get(0));
});
