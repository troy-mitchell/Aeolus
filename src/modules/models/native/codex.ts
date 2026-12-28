import type { ModelProvider, ModelResult, NativeSettings } from "../../../contracts/model.ts";
import { thinkingParts } from "../thinking.ts";
import { progress, run } from "./sandbox.ts";
import { decode, parse, prompt, schema } from "./protocol.ts";
const flags = [
  "features.goals=false",
  "skills.include_instructions=false",
  "agents.enabled=false",
  "features.code_mode_host=false",
  "features.sleep_tool=false",
  "features.image_generation=false",
  "features.view_image=false",
  "features.shell_tool=false",
  "features.shell_snapshot=false",
  "features.plugins=false",
  "features.hooks=false",
  "features.apps=false",
  "features.memories=false",
  "tools.update_plan.enabled=false",
  'web_search="disabled"',
  "include_environment_context=false",
  "include_permissions_instructions=false",
  "include_collaboration_mode_instructions=false",
  "project_doc_max_bytes=0",
  'forced_login_method="chatgpt"',
  'model_provider="openai"',
].flatMap((k) => ["-c", k]);
const frame = (id: number, method: string, params: object) =>
  JSON.stringify({ id, method, params }) + "\n";
// A server sends summaries, the reasoning itself or both. Both tell the same.
const reasoning = /^item\/reasoning\/(?:summaryTextDelta|textDelta)$/;
export const codex: ModelProvider<NativeSettings> = {
  async infer(settings, request) {
    let model = settings.model;
    const listed = new Set<string>();
    const { system, input } = prompt(request);
    let phase = 1,
      thread = "",
      turn = "",
      message: string | undefined,
      usage: ModelResult["usage"],
      source: string | undefined;
    const think = thinkingParts(request);
    const fail = () =>
      Error(
        "Invalid Codex routing response. Check CLI version, model and subscription.",
      );
    return run<ModelResult>(
      "codex",
      ["app-server", "--stdio", ...flags],
      request.signal,
      {
        start: frame(1, "initialize", {
          clientInfo: { name: "aeolus", version: "1" },
          capabilities: { experimentalApi: true },
        }),
        receive(line, send) {
          const { id, method, error, result, params: p } = parse(line);
          if (error || method === "model/rerouted" || method === "error")
            throw fail();
          if (id !== undefined) {
            if (method || id !== phase++ || !result) throw fail();
            switch (id) {
              case 1:
                send(
                  '{"method":"initialized"}\n' +
                    frame(2, "account/read", { refreshToken: false }),
                );
                break;
              case 2:
                if (result.account?.type !== "chatgpt")
                  throw Error("Sign in to Codex with ChatGPT");
                send(frame(3, "model/list", { limit: 200 }));
                break;
              case 3:
                if (!Array.isArray(result.data)) throw fail();
                for (const entry of result.data)
                  if (typeof entry?.model === "string" && entry.model) listed.add(entry.model);
                if (model !== undefined && !listed.has(model))
                  throw Error(
                    "Model unavailable. Check the native Codex model list.",
                  );
                send(
                  frame(4, "thread/start", {
                    model,
                    modelProvider: "openai",
                    ephemeral: true,
                    allowProviderModelFallback: false,
                    sandbox: "read-only",
                    approvalPolicy: "never",
                    environments: [],
                    dynamicTools: [],
                    selectedCapabilityRoots: [],
                    useSearchMcp: false,
                    baseInstructions: system,
                  }),
                );
                break;
              case 4:
                if (
                  !listed.has(result.model) ||
                  (model !== undefined && result.model !== model) ||
                  result.modelProvider !== "openai" ||
                  result.thread?.ephemeral !== true ||
                  result.sandbox?.type !== "readOnly" ||
                  result.approvalPolicy !== "never" ||
                  result.instructionSources?.length ||
                  !result.thread.id
                )
                  throw Error(
                    "Codex did not confirm an isolated temporary thread",
                  );
                model = result.model;
                thread = result.thread.id;
                send(
                  frame(5, "turn/start", {
                    threadId: thread,
                    environments: [],
                    outputSchema: schema,
                    // The client asks for no summary on its own.
                    ...(think && { summary: "auto" }),
                    input: [{ type: "text", text: input }],
                  }),
                );
                break;
              case 5:
                if (!result.turn?.id) throw fail();
                turn = result.turn.id;
                break;
              default:
                throw fail();
            }
            return;
          }
          if (!thread || p?.threadId !== thread) return;
          if (reasoning.test(method)) {
            if (turn && p.turnId === turn && (source ??= method) === method)
              think?.(`${p.itemId} ${p.summaryIndex ?? p.contentIndex}`, p.delta);
            return progress;
          }
          if (method === "turn/completed") {
            if (
              !model ||
              !turn ||
              p.turn?.id !== turn ||
              p.turn.status !== "completed" ||
              !message
            )
              throw fail();
            return { model, output: decode(request, message), usage };
          }
          if (method === "item/started" || method === "item/completed") {
            if (
              !["userMessage", "reasoning", "agentMessage"].includes(
                p.item?.type,
              )
            )
              throw Error(
                "Codex attempted an unexpected action during routing",
              );
            if (method === "item/completed" && p.item.type === "agentMessage") {
              if (
                !turn ||
                p.turnId !== turn ||
                message !== undefined ||
                typeof p.item.text !== "string"
              )
                throw fail();
              message = p.item.text;
            }
          }
          if (method === "thread/tokenUsage/updated" && p.tokenUsage?.total) {
            const { inputTokens, outputTokens } = p.tokenUsage.total;
            if (outputTokens > settings.maxTokens)
              throw Error("Console output exceeds configured limit");
            usage = { input: inputTokens, output: outputTokens };
          }
        },
      },
      settings.home,
    );
  },
};
