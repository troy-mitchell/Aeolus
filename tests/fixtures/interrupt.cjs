#!/usr/bin/env node
// Each "hold" step blocks on a protocol frame. There are no model calls.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const log = (event) => console.log(JSON.stringify(event));
const record = (event) =>
  fs.appendFileSync("frames", JSON.stringify(event) + "\n");
let resumed = false,
  threadId = crypto.randomUUID(),
  turnId,
  blocked;
const queued = [];
const lifecycle = (command_uuid, state) =>
  log({ type: "command_lifecycle", command_uuid, state });
const notify = (method, params) =>
  log({ method, params: { threadId, turnId, ...params } });
const complete = (status) =>
  notify("turn/completed", { turn: { id: turnId, status } });

function claude(frame) {
  const { request, request_id, uuid, session_id, message } = frame;
  if (request) {
    if (request.subtype !== "interrupt")
      return log({
        type: "control_response",
        response: { request_id, subtype: "success", response: {} },
      });
    assert(blocked);
    record({ interrupt: request_id });
    log({
      type: "control_response",
      response: { request_id, subtype: "success" },
    });
    log({
      type: "result",
      terminal_reason: "aborted_tools",
      is_error: true,
      user_message_uuids: [blocked],
    });
    lifecycle(blocked, "cancelled");
    blocked = undefined;
    return;
  }
  const text = message.content;
  record({ id: uuid, text, session: session_id });
  lifecycle(uuid, "queued");
  if (blocked) return queued.push(uuid);
  for (const id of queued) lifecycle(id, "started");
  lifecycle(uuid, "started");
  if (text.startsWith("hold ")) {
    blocked = uuid;
    return log({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: uuid,
            name: "Bash",
            input: { command: "git fetch" },
          },
        ],
      },
    });
  }
  if (text === "reply then drain") {
    const timer = setInterval(() => {
      if (fs.existsSync("allow-exit")) clearInterval(timer);
    }, 25);
  }
  const ids = [...queued.splice(0), uuid];
  log({ type: "result", result: "received", user_message_uuids: ids });
  for (const id of ids) lifecycle(id, "completed");
}

function codex({ method, id, params }) {
  const reply = (result) => log({ id, result });
  if (method === "initialize") return reply({});
  if (method === "initialized") return;
  if (method === "thread/start" || method === "thread/resume") {
    resumed = method === "thread/resume";
    threadId = params.threadId ?? threadId;
    return reply({ thread: { id: threadId } });
  }
  assert.equal(params.threadId, threadId);
  if (method === "thread/inject_items") {
    assert(resumed && !turnId);
    assert.equal(id, "preferences");
    assert.equal(params.items.length, 1);
    const [item] = params.items;
    assert.equal(item.type, "message");
    assert.equal(item.role, "developer");
    assert.equal(item.content.length, 1);
    assert.equal(item.content[0].type, "input_text");
    assert(item.content[0].text.trim());
    record({ preferences: threadId });
    resumed = false;
    return reply({});
  }
  if (method === "turn/interrupt") {
    assert(blocked);
    assert.equal(params.turnId, turnId);
    record({ interrupt: id });
    complete("interrupted");
    blocked = undefined;
    return reply({});
  }
  assert.equal(method, "turn/start");
  assert(!blocked);
  turnId = crypto.randomUUID();
  reply({ turn: { id: turnId } });
  const clientId = params.clientUserMessageId;
  const text = params.input[0].text;
  record({ id: clientId, text, session: threadId });
  notify("item/completed", { item: { type: "userMessage", clientId } });
  if (text.startsWith("hold ")) {
    blocked = clientId;
    return notify("item/started", {
      item: { type: "commandExecution", id: clientId, command: "git fetch" },
    });
  }
  notify("item/completed", {
    item: { type: "agentMessage", text: "received" },
  });
  complete("completed");
}

const read = process.argv.includes("app-server") ? codex : claude;
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => read(JSON.parse(line)));
