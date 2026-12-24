// Deterministic local Pi provider for daemon, CLI and terminal tests.
import { createServer } from "node:http";
import { once } from "node:events";
import assert from "node:assert/strict";
/**
 * @param beforeReply Awaited before the answer to a console turn. It can stream
 *   reasoning meanwhile.
 */
export async function router(
  beforeReply?: (text: string, think: (words: string) => void) => Promise<void>,
) {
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
    const send = (delta: object, finish_reason: string | null = null) => {
      if (!res.headersSent)
        res.writeHead(200, { "content-type": "text/event-stream" });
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
    };
    if (exchangeId && beforeReply)
      await beforeReply(text, (reasoning_content) =>
        send({ role: "assistant", reasoning_content }),
      );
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
        "Archive Compiler review",
        action("manage_subject", { operation: "archive" }),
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
    const direct = exchangeId && text.startsWith("Local reply ");
    const answer = direct
      ? { content: "Console response " + text.slice("Local reply ".length) }
      : exchangeId
        ? { tool_calls: [tool] }
        : { content: "Inspect project" };
    send({ role: "assistant", ...answer });
    send({}, exchangeId && !direct ? "tool_calls" : "stop");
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
  // Hold the answer to one request until a line arrives. With words, the
  // model streams them as reasoning meanwhile, each time with the next number.
  const [hold, words] = process.argv.slice(2);
  const service = await router(async (text, think) => {
    if (!hold || text !== hold) return;
    const line = once(process.stdin, "data");
    for (let i = 1; words; i++) {
      think(words.replace("#", String(i)));
      const next = new Promise((done) => setTimeout(done, 100));
      if (await Promise.race([line, next])) return;
    }
    await line;
  });
  console.log(JSON.stringify(service.models));
}
