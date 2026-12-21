const fs = require("node:fs");
const log = (event) => console.log(JSON.stringify(event));
let threadId = crypto.randomUUID();
let turnId = "active";
function notify(method, params) {
  log({ method, params: { threadId, turnId, ...params } });
}
function finish() {
  notify("item/completed", {
    item: { type: "agentMessage", text: "**fixture-result**" },
  });
  notify("turn/completed", { turn: { id: turnId, status: "completed" } });
}
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = (result) => log({ id, result });
    if (method === "initialize") return reply({});
    if (method === "initialized") return;
    if (method === "account/rateLimits/read")
      return reply({
        ordinaryUsageAllowed: true,
        rateLimits: { primary: { usedPercent: 16, windowDurationMins: 300 } },
      });
    if (method.startsWith("thread/")) {
      threadId = params.threadId || threadId;
      fs.appendFileSync(
        "codex-calls",
        JSON.stringify({ method, threadId, model: params.model }) + "\n",
      );
      // Record the developer guidance each thread request carries.
      fs.appendFileSync(
        "codex-developer",
        JSON.stringify({
          method,
          instructions: params.developerInstructions,
          items: params.items?.map((item) => item.content?.[0]?.text),
        }) + "\n",
      );
      return reply({ thread: { id: threadId } });
    }
    if (method === "turn/start") {
      fs.appendFileSync(
        "codex-efforts",
        JSON.stringify(params.effort ?? null) + "\n",
      );
      reply({ turn: { id: turnId } });
    } else if (method === "turn/steer" && params.expectedTurnId === turnId)
      reply({ turnId });
    else throw Error(method);
    notify("item/completed", {
      item: { type: "userMessage", clientId: params.clientUserMessageId },
    });
    const prompt = params.input[0].text;
    fs.appendFileSync("codex-inputs", JSON.stringify(prompt) + "\n");
    if (
      prompt === "codex-limit" ||
      prompt.includes("double-limit") ||
      prompt === "transient"
    ) {
      return notify("turn/completed", {
        turn: {
          id: turnId,
          status: "failed",
          error: {
            message: "rate limited",
            codexErrorInfo:
              prompt === "transient"
                ? "rateLimitExceeded"
                : "usageLimitExceeded",
          },
        },
      });
    }
    if (params.input[0].text === "slow")
      notify("item/started", { item: { type: "commandExecution" } });
    else finish();
  });
