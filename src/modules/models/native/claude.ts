import type { ModelProvider, ModelResult, NativeSettings } from "../../../contracts/model.ts";
import { run } from "./sandbox.ts";
import { decode, parse, prompt } from "./protocol.ts";

const restrictions = [
  "--safe-mode",
  "--restricted",
  "--tools",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
];
export const claude: ModelProvider<NativeSettings> = {
  async infer(settings, request) {
    const { model } = settings;
    await run(
      "claude",
      [...restrictions, "auth", "status", "--json"],
      request.signal,
      {
        start: "",
        receive(line) {
          const auth = parse(line);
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
    const { system, input } = prompt(request);
    return run<ModelResult>(
      "claude",
      [
        ...restrictions,
        "--no-session-persistence",
        ...(model === undefined ? [] : ["--model", model]),
        "--max-turns",
        "1",
        "--system-prompt-file",
        "/proc/self/fd/3",
        "--output-format",
        "json",
        "-p",
      ],
      request.signal,
      {
        files: [system],
        start: input,
        receive(line) {
          const result = parse(line);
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
          if (stats?.output_tokens > settings.maxTokens)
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
    );
  },
};
