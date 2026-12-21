// Synthetic ACP process. The terminal step only becomes visible after EOF.
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { createInterface } = require("node:readline");
const home = process.env.HOME;
const sessionId = crypto.randomUUID();
const native = home + "/.gemini/antigravity-cli/conversations";
const track = (kind) => fs.appendFileSync(home + "/client.log", kind + "\n");
if (process.argv[2] === "usage") {
  const denied = fs.existsSync(home + "/denied");
  track(denied ? "denied" : "available");
  console.log(
    fs.readFileSync(home + (denied ? "/limited" : "/initial"), "utf8"),
  );
  process.exit(0);
}
if (process.argv[2] !== "acp") process.exit(1);
const send = (e) => console.log(JSON.stringify({ jsonrpc: "2.0", ...e }));
const update = (update) =>
  send({ method: "session/update", params: { sessionId, update } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { method, id, params } = JSON.parse(line);
  const reply = (result) => send({ id, result });
  if (method === "initialize")
    return reply({
      protocolVersion: 1,
      agentCapabilities: {
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
    });
  if (method === "session/new")
    return reply({
      sessionId,
      models: { availableModels: [{ modelId: "gemini-4-hydrogen-low" }] },
    });
  if (method === "session/set_model") return reply({ modelId: params.modelId });
  if (method !== "session/prompt" || params.sessionId !== sessionId)
    process.exit(2);
  track("prompt");
  update({ sessionUpdate: "tool_call", toolCallId: "one", kind: "read" });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "one",
    kind: "read",
    status: "completed",
  });
  update({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text: "⚠ private generation diagnostic" },
  });
  process.stdin.once("end", () => {
    fs.mkdirSync(native, { recursive: true });
    const db = new DatabaseSync(native + "/" + sessionId + ".db");
    db.exec(
      "CREATE TABLE trajectory_meta(cascade_id TEXT); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER); INSERT INTO steps VALUES(0,14,3),(1,132,3),(2,17,3)",
    );
    db.prepare("INSERT INTO trajectory_meta VALUES(?)").run(sessionId);
    db.close();
    fs.writeFileSync(home + "/denied", "");
    track("commit");
  });
  reply({
    stopReason: "end_turn",
    usage: { inputTokens: 50, outputTokens: 8 },
  });
});
