import type {
  ModelProvider,
  ModelRequest,
  ModelResult,
  NativeSettings,
} from "../../../contracts/model.ts";
import { thinkingParts } from "../thinking.ts";
import { progress, run, type Conversation } from "./sandbox.ts";
import { decode, parse, prompt } from "./protocol.ts";

const restrictions = [
  "--safe-mode",
  "--restricted",
  "--tools",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
];

// One print turn as a stream of JSON lines. The last line of the type `result`
// holds the answer. The lines before it can only tell what the model thinks.
export function printTurn(
  { model, maxTokens }: Pick<NativeSettings, "model" | "maxTokens">,
  request: ModelRequest,
): { flags: string[]; conversation: Conversation<ModelResult> } {
  const { system, input } = prompt(request);
  const report = request.kind === "turn" ? request.onThinking : undefined;
  const think = thinkingParts(request);
  let blocks = 0,
    tokens = 0,
    result: any;
  return {
    flags: [
      ...restrictions,
      "--no-session-persistence",
      ...(model === undefined ? [] : ["--model", model]),
      "--max-turns",
      "1",
      "--system-prompt-file",
      "/proc/self/fd/3",
      "--output-format",
      "stream-json",
      "--verbose",
      "-p",
    ],
    conversation: {
      files: [system],
      start: input,
      receive(line) {
        if (!line.trim()) return;
        const message = parse(line);
        if (message?.type === "result") result = message;
        // The estimate starts again with each block of thinking. The steps
        // add up to all of it.
        if (
          message?.type === "system" &&
          message.subtype === "thinking_tokens"
        ) {
          const step = message.estimated_tokens_delta;
          if (Number.isSafeInteger(step) && step > 0)
            report?.({ tokens: (tokens += step) });
          return progress;
        }
        if (message?.type === "assistant" && !message.parent_tool_use_id)
          for (const part of [message.message?.content].flat())
            if (part?.type === "thinking") think?.(blocks++, part.thinking);
      },
      finish() {
        const models = Object.keys(result?.modelUsage ?? {});
        if (
          result?.is_error !== false ||
          result.subtype !== "success" ||
          result.num_turns !== 1 ||
          models.length !== 1 ||
          !models[0]?.startsWith("claude-") ||
          (model !== undefined && models[0] !== model) ||
          typeof result.result !== "string"
        )
          throw Error(
            "Claude Code did not complete a single turn with the requested model. Check login, model and quota.",
          );
        const stats = result.usage;
        if (stats?.output_tokens > maxTokens)
          throw Error("Console output exceeds configured limit");
        return {
          model: models[0],
          output: decode(request, result.result),
          usage: stats && {
            input:
              stats.input_tokens +
              (stats.cache_read_input_tokens ?? 0) +
              (stats.cache_creation_input_tokens ?? 0),
            output: stats.output_tokens,
          },
        };
      },
    },
  };
}

export const claude: ModelProvider<NativeSettings> = {
  async infer(settings, request) {
    // This output is one JSON value and can span several lines.
    const status: string[] = [];
    await run(
      "claude",
      [...restrictions, "auth", "status", "--json"],
      request.signal,
      {
        start: "",
        receive(line) {
          status.push(line);
        },
        finish() {
          const auth = parse(status.join("\n"));
          if (
            auth?.loggedIn !== true ||
            auth.authMethod !== "claude.ai" ||
            auth.apiProvider !== "firstParty" ||
            !auth.subscriptionType
          )
            throw Error("Sign in to Claude Code with a subscription");
          return true;
        },
      },
    );
    const { flags, conversation } = printTurn(settings, request);
    return run("claude", flags, request.signal, conversation);
  },
};
