// Deterministic local Pi provider for daemon, CLI and terminal tests.
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
export async function router(beforeReply?: (text: string) => Promise<void>) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    requests.push(data);
    const exchangeId = /exchangeId=([\w-]+)/.exec(
      data.messages[0].content,
    )?.[1];
    const text = data.messages.at(-1).content[0].text;
    if (exchangeId && beforeReply) await beforeReply(text);
    const cwd = text.split('"')[1] ?? text.split(" ").at(-1);
    // Script only the provider response. The daemon still validates the tool
    // arguments and owns all state changes, including the selected client ID.
    const action = (name: string, args: object): [string, object] => [
      name,
      { exchangeId, ...args },
    ];
    const replies = new Map<string, [string, object]>([
      [
        "Rename Inspect project to Compiler review",
        action("manage_subject", {
          operation: "rename",
          title: "Compiler review",
        }),
      ],
      [
        "Detach Compiler review",
        action("manage_subject", { operation: "detach" }),
      ],
      [
        "Restore Compiler review",
        action("manage_subject", { operation: "restore" }),
      ],
      [
        "Delete Compiler review",
        action("manage_subject", { operation: "delete" }),
      ],
      [
        "Yes, that one. Check why the details do not expand.",
        action("continue_adoption", { work: "current", clientClosed: false }),
      ],
      [
        "I have closed the other terminal.",
        action("continue_adoption", { work: "saved", clientClosed: true }),
      ],
      [
        "How far along is the import? The other client has closed.",
        action("continue_adoption", {
          work: "current",
          clientClosed: true,
          taskText: "How far along is the import?",
        }),
      ],
      [
        "Offer targets",
        action("ask_user", {
          question: "Which targets?",
          choices: ["Core", "Terminal"],
          multiple: true,
        }),
      ],
      ["Core\nTerminal", ["subject_list", {}]],
    ]);
    if (text === "Investigate the demo driver")
      replies.set(
        text,
        action("ask_user", {
          question: "Which directory?",
          choices: ["Select a directory", "Other"],
          custom: true,
        }),
      );
    if (text === "放到~/project里面") {
      const history = data.messages[1].content;
      const { consoleQuestion } = JSON.parse(
        (Array.isArray(history) ? history[0].text : history).split("\n").at(-1),
      );
      replies.set(
        text,
        action("dispatch_to_subject", {
          replyTo: consoleQuestion.questionId,
          directoryAnswer: true,
          newTopic: { title: "Driver", cwd: "~/project" },
        }),
      );
    }
    if (text === "Continue" || text === "Inspect /tmp/trace.log") {
      const history = data.messages[1].content;
      const last = (Array.isArray(history) ? history[0].text : history)
        .split("\n")
        .at(-1);
      const { focus } = JSON.parse(last);
      replies.set(text, action("dispatch_to_subject", { subjectId: focus }));
    }
    const [name, args] =
      replies.get(text) ??
      (text.startsWith("Find a Claude session in ")
        ? action("find_sessions", { cwd, adapter: "claude" })
        : action("dispatch_to_subject", {
            newTopic: { title: "Inspect project", cwd },
          }));
    const tool = {
      index: 0,
      id: "call",
      type: "function",
      function: {
        name,
        arguments: JSON.stringify(args),
      },
    };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const direct = exchangeId && text.startsWith("Local reply ");
    const answer = direct
      ? { content: "Console response " + text.slice("Local reply ".length) }
      : exchangeId
        ? { tool_calls: [tool] }
        : { content: "Inspect project" };
    for (const [delta, finish_reason] of [
      [{ role: "assistant", ...answer }, null],
      [{}, exchangeId && !direct ? "tool_calls" : "stop"],
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "m",
            object: "chat.completion.chunk",
            created: 1,
            model: data.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  return {
    requests,
    models: {
      fast: { model: "fast", baseUrl: "http://127.0.0.1:" + addr.port + "/v1" },
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
if (import.meta.main) {
  const hold = process.argv[2];
  const service = await router(async (text) => {
    if (hold && text === hold) await once(process.stdin, "data");
  });
  console.log(JSON.stringify(service.models));
}
