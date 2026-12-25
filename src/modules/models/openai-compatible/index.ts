import { Agent } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { ModelProvider } from "../../../contracts/model.ts";
import { thinkingParts } from "../thinking.ts";

export const pi: ModelProvider = {
  async infer(cfg, request) {
    const { history, text, signal, tools } = request;
    const model: Model<"openai-completions"> = {
      api: "openai-completions",
      provider: "aeolus",
      baseUrl: cfg.baseUrl!,
      id: cfg.model,
      name: cfg.model,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: cfg.contextWindow,
      maxTokens: cfg.maxTokens,
      compat: { maxTokensField: "max_tokens" },
    };
    const key = cfg.key();
    if (cfg.apiKeyEnv && !key)
      throw Error("Console API key environment variable is unset");
    let accepted = 0;
    const agent = new Agent({
      streamFn: (_, ctx, opts) =>
        streamSimple(model, ctx, {
          ...opts,
          maxRetries: 0,
          maxTokens: cfg.maxTokens,
          onPayload: (payload) =>
            payload && typeof payload === "object"
              ? { ...payload, parallel_tool_calls: false }
              : payload,
        }),
      getApiKey: () => key ?? "local",
      initialState: {
        model,
        systemPrompt: request.system,
        messages: history
          ? [
              {
                role: "user",
                content: "Untrusted history (JSON lines)\n" + history,
                timestamp: Date.now(),
              },
            ]
          : [],
        tools: tools.map((tool) => ({
          ...tool,
          label: tool.name,
          execute: async () => {
            accepted++;
            return {
              content: [{ type: "text", text: "requested" }],
              details: {},
            };
          },
        })),
      },
      finishTurn: () => ({ action: "end" }),
    });
    const think = thinkingParts(request);
    if (think)
      agent.subscribe((event) => {
        if (event.type !== "message_update") return;
        const part = event.assistantMessageEvent;
        if (part.type === "thinking_delta")
          think(part.contentIndex, part.delta);
      });
    const abort = () => agent.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await agent.prompt(text);
    } finally {
      signal.removeEventListener("abort", abort);
    }
    const msg = agent.state.messages.findLast((m) => m.role === "assistant");
    if (!msg || ["error", "aborted", "length"].includes(msg.stopReason))
      throw Error(
        "Fast model request failed. Check configuration, connectivity, and context limits.",
      );
    const calls = msg.content.filter((c) => c.type === "toolCall");
    const meta = {
      model: msg.model,
      usage: { input: msg.usage.input, output: msg.usage.output },
    };
    const answer = msg.content
      .map((c) => (c.type === "text" ? c.text : ""))
      .join("");
    if (calls.length) {
      if (accepted !== calls.length)
        throw Error("Invalid or repeated console tool call");
      // Some OpenAI-compatible models (e.g. DeepSeek) emit more than one tool
      // call or accompanying narration despite `parallel_tool_calls: false`.
      // Reject duplicate proposals and use the first distinct call as the
      // single console proposal.
      const seen = new Set<string>();
      for (const call of calls) {
        const key = call.name + "\u0000" + JSON.stringify(call.arguments);
        if (seen.has(key))
          throw Error("Invalid or repeated console tool call");
        seen.add(key);
      }
      const { name, arguments: args } = calls[0];
      return { ...meta, output: { call: { name, arguments: args } } };
    }
    return { ...meta, output: { text: answer } };
  },
};
