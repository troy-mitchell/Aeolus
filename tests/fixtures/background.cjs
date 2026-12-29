#!/usr/bin/env node
// Synthetic stream-json peer. Every pause is released by an input frame.
const fs = require("node:fs");
const lines = require("node:readline").createInterface({
  input: process.stdin,
});
const record = (v) => fs.appendFileSync("frames", JSON.stringify(v) + "\n");
const send = (v) => console.log(JSON.stringify(v));
const lifecycle = (command_uuid, state) =>
  send({ type: "command_lifecycle", command_uuid, state });
function reply(id, result) {
  send({ type: "result", user_message_uuids: [id], result });
  lifecycle(id, "completed");
}
const task = (id) => ({
  type: "system",
  task_id: "task-" + id,
  tool_use_id: "agent-" + id,
  run_id: "run-" + id,
  task_type: "local_agent",
});
function start(id) {
  const { tool_use_id, task_id } = task(id);
  send({
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: tool_use_id, name: "Agent" }],
    },
  });
  send({ ...task(id), subtype: "task_started", is_backgrounded: true });
  send({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id }] },
    tool_use_result: { agentId: task_id, status: "async_launched" },
  });
}
function end(id, status) {
  send({ ...task(id), subtype: "task_updated", patch: { status } });
  send({ ...task(id), subtype: "task_notification", status });
}
function review(id, result) {
  send({
    type: "result",
    origin: { kind: "task-notification", runId: task(id).run_id },
    num_turns: 1,
    result,
  });
}
// Whether the process group of an earlier client is still running.
function survivors() {
  if (!fs.existsSync("group")) return false;
  try {
    process.kill(-Number(fs.readFileSync("group", "utf8")), 0);
    return true;
  } catch {
    return false;
  }
}
let initial, shell;
lines.on("line", (line) => {
  const { uuid, message, request_id, session_id, request } = JSON.parse(line);
  if (request) {
    const interrupt = request.subtype === "interrupt";
    if (interrupt) {
      record({ interrupt: request_id });
      if (shell)
        send({ ...shell, subtype: "task_notification", status: "stopped" });
      else end(2, "stopped");
    }
    send({
      type: "control_response",
      response: { request_id, subtype: "success" },
    });
    return;
  }
  const text = message.content;
  record({
    id: uuid,
    text,
    session_id,
    args: process.argv.slice(2),
    overlap: survivors(),
  });
  if (fs.existsSync("reject-resume") && process.argv.includes("--resume")) {
    return send({
      type: "result",
      session_id,
      is_error: true,
      subtype: "error_during_execution",
      num_turns: 0,
      errors: ["No conversation found with session ID: " + session_id],
    });
  }
  lifecycle(uuid, "started");
  if (fs.existsSync("hold") && text.includes("before final review")) {
    return send({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "inspect", name: "Read" }] },
    });
  }
  if (
    text.startsWith("exit ") ||
    (fs.existsSync("repeat") && text.includes("before final review"))
  ) {
    const mode = text.split(" ")[1];
    if (mode === "repeated") fs.writeFileSync("repeat", "");
    if (mode === "reject-resume" || mode === "hold") fs.writeFileSync(mode, "");
    start(1);
    start(2);
    end(1, "completed");
    if (mode !== "unconfirmed") reply(uuid, "One check still running");
    if (mode !== "lost") end(2, mode === "failed" ? "failed" : "stopped");
    if (mode === "reported") return review(2, "Observed and reconciled");
    if (mode === "crash") process.exitCode = 7;
    process.stdin.unref();
    return;
  }
  if (text.includes("Native background work ended before final review."))
    return reply(uuid, "Verified the remaining work");
  if (text === "drain after receipt") {
    setInterval(() => {}, 500);
    return reply(uuid, "Watching a background task");
  }
  if (text === "drain with helper" || text === "drain with stubborn helper") {
    // The helper shares the client's process group but none of its pipes.
    const ignore = text.includes("stubborn")
      ? "process.on('SIGTERM',()=>{});"
      : "";
    fs.writeFileSync("group", String(process.pid));
    require("node:child_process")
      .spawn(
        process.execPath,
        ["-e", ignore + "setInterval(()=>{},500);console.log('ready')"],
        { stdio: ["ignore", "pipe", "ignore"] },
      )
      .stdout.once("data", () => reply(uuid, "Watching a background task"));
    return;
  }
  if (text === "work after EOF") {
    setInterval(() => {}, 500);
    lines.once("close", () =>
      send({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "late", name: "Read" }] },
      }),
    );
    return reply(uuid, "Started one more check");
  }
  if (text === "drain question" || text === "question on stop") {
    const decision = JSON.stringify({
      question: "Which?",
      choices: ["A", "B"],
    });
    const hold = setInterval(() => {}, 500);
    if (text === "drain question") return reply(uuid, decision);
    // Deliver buffered output during signal handling, before process exit.
    process.once("SIGTERM", () => {
      review(1, decision);
      clearInterval(hold);
    });
    return reply(uuid, "Waiting for the final check");
  }
  if (text === "shell") {
    shell = {
      type: "system",
      session_id,
      run_id: "run-shell",
      task_id: "cmd",
      tool_use_id: "shell",
      task_type: "local_bash",
    };
    send({
      type: "assistant",
      session_id,
      message: { content: [{ type: "tool_use", id: "shell", name: "Bash" }] },
    });
    send({ ...shell, subtype: "task_started", is_backgrounded: true });
    send({
      type: "user",
      session_id,
      message: { content: [{ type: "tool_result", tool_use_id: "shell" }] },
    });
    reply(uuid, "Waiting on a command");
    return;
  }
  if (text === "watch") {
    initial = uuid;
    start(1);
    start(2);
    reply(uuid, "Two checks in progress");
    end(1, "completed");
    review(1, "First check finished");
    send({ ...task(2), subtype: "task_progress", usage: { total_tokens: 30 } });
    return;
  }
  if (initial && text === "next") {
    reply(uuid, "Received clarification");
    end(2, "completed");
    start(3);
    review(2, "Checking the last item");
    send({ ...task(3), subtype: "task_progress", usage: { total_tokens: 50 } });
    return;
  }
  if (initial && text === "choose") {
    reply(uuid, JSON.stringify({ question: "Choose", choices: ["A", "B"] }));
    end(2, "completed");
    return review(2, "Last check returned");
  }
  if (initial && text === "assign after correction") {
    start(3);
    const server = JSON.parse(
      process.argv[process.argv.indexOf("--mcp-config") + 1],
    ).mcpServers.aeolus;
    const submit = (task) =>
      JSON.parse(
        require("node:child_process").execFileSync(
          process.execPath,
          [
            __dirname + "/submit.ts",
            JSON.stringify(server),
            JSON.stringify({ category: "code", task }),
          ],
          { encoding: "utf8" },
        ),
      );
    if (!submit("code").isError || submit("Inspect the revised scope").isError)
      throw Error("Expected a rejected label followed by a staged proposal");
    reply(uuid, "Proposed");
    end(3, "completed");
    return review(3, "Last check returned");
  }
  if (text.startsWith("Review ") && text.includes("Inspect the revised scope"))
    return reply(uuid, "Verified the revised scope");
  if (initial && text === "finish") {
    reply(uuid, "Finishing checks");
    end(3, "completed");
    return review(3, "Verified all three");
  }
  // Questions asked while checks run. Each file in the working directory
  // releases one step, so the test decides what arrives and when.
  if (text === "ask") {
    asking = true;
    for (const id of [1, 2, 3]) start(id);
    reply(uuid, "Three checks in progress");
    const ask = (question) =>
      JSON.stringify({ question, choices: ["Yes", "No"] });
    gate("ask1", () => {
      finished(1);
      review(1, "One check passed.\n\n" + ask("Proceed?"));
    });
    gate("ask2", () => {
      finished(2);
      review(2, ask("Proceed now?"));
    });
    gate("ask3", () => {
      for (const id of [1, 2, 3]) finished(id);
      review(3, "All checks returned");
      for (const h of gates) clearInterval(h);
      process.stdin.unref();
    });
    return;
  }
  // The first reply asks while checks run.
  if (text === "ask first") {
    asking = true;
    start(1);
    start(2);
    reply(
      uuid,
      JSON.stringify({ question: "Start now?", choices: ["Yes", "No"] }),
    );
    gate("ask3", () => {
      finished(1);
      finished(2);
      review(2, "All checks returned");
      for (const h of gates) clearInterval(h);
      process.stdin.unref();
    });
    return;
  }
  // Sent before the question, answered after it.
  if (asking && text === "early") {
    finished(1);
    review(
      1,
      "One check passed.\n\n" +
        JSON.stringify({ question: "Proceed?", choices: ["Yes", "No"] }),
    );
    return reply(uuid, "Noted early");
  }
  // The answer and a background return follow each other at once.
  if (asking && text === "sure")
    return gate("answer", () => {
      reply(uuid, "Answer to sure");
      finished(2);
      review(2, "Check returned");
    });
  // A reply and a question follow each other at once.
  if (asking && text === "now")
    return gate("pair", () => {
      reply(uuid, "Working on it");
      finished(1);
      review(
        1,
        "One check passed.\n\n" +
          JSON.stringify({ question: "Proceed?", choices: ["Yes", "No"] }),
      );
    });
  if (text === "wonder")
    return reply(uuid, JSON.stringify({ question: "Which plan?" }));
  // A discussion attempt asks a new question during its own checks.
  if (text.includes("The user requests clarification.")) {
    start(1);
    start(2);
    reply(uuid, "Plan A is faster");
    finished(1);
    review(1, JSON.stringify({ question: "Should I compare both?" }));
    finished(2);
    review(2, "Comparison ready");
    process.stdin.unref();
    return;
  }
  reply(uuid, "Answer to " + text);
});
let asking = false;
const gates = [];
function gate(name, next) {
  const h = setInterval(() => {
    if (!fs.existsSync(name)) return;
    clearInterval(h);
    next();
  }, 20);
  gates.push(h);
}
const ended = new Set();
function finished(id) {
  if (ended.has(id)) return;
  ended.add(id);
  end(id, "completed");
}
