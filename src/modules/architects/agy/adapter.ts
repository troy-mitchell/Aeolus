import { nativeId } from "../history.ts";
import type {
  ArchitectAdapter,
  Outcome,
  Receipt,
  Update,
} from "../../../contracts/architect.ts";
import { decode } from "../protocol.ts";
import { instructions, launch, sessionParams } from "./profile.ts";
import { output } from "./events.ts";
import { diagnostic, observeTurn } from "./terminal.ts";

const frame = (data: object) =>
  JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n";
const request = (id: string, method: string, params: object) =>
  frame({ id, method, params });
const record = (v: any) =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const option = (res: any, id: string) =>
  Array.isArray(res?.configOptions)
    ? res.configOptions.find((o: any) => o?.id === id)
    : undefined;

export const agy: ArchitectAdapter = {
  id: "agy",
  capabilities: {
    resume: true,
    liveAppend: true,
    interrupt: true,
    efforts: ["none", "low", "medium", "high", "xhigh", "max"],
  },
  instructions,
  open(spec) {
    if (spec.resume && !nativeId.test(spec.session))
      throw Error("Invalid Agy session ID");
    const variant = spec.model?.match(
      /-(none|low|medium|high|xhigh|max)$/,
    )?.[1];
    if (variant && spec.effort && variant !== spec.effort)
      throw Error("Agy effort conflicts with the pinned model variant");
    const params = sessionParams(spec);
    let phase:
      "init" | "session" | "model" | "family" | "effort" | "active" | "done" =
      "init";
    let write: (frame: string) => void, emit: (update: Update) => void;
    let sessionId = "";
    const stream = output(spec.previousAgentSlots);
    // Resuming the native client may open the store before the first prompt.
    let terminalStep = spec.resume
      ? observeTurn(spec.session, true)
      : undefined;
    let checkFailure = false;
    let truncated = false;
    const pending = new Map<string, string>();
    const inputs = new Map<string, number>();
    let seq = 0,
      primary = spec.commandId;
    let cancellation:
      | {
          key: string;
          id: string;
          text: string;
          timer: NodeJS.Timeout;
          expired: boolean;
        }
      | undefined;
    function settle(confirmed = false) {
      const current = cancellation;
      if (!current) return;
      cancellation = undefined;
      clearTimeout(current.timer);
      if (current.expired) return;
      if (confirmed) return current;
      receipt(current.id, "rejected");
    }
    const receipt = (id: string, state: Receipt) =>
      emit({ type: "receipt", id, state });

    function reject(error: string, missing = false): Update {
      phase = "done";
      receipt(primary, "rejected");
      return {
        type: "reply",
        commandIds: [],
        outcome: {
          result: "",
          error,
          ...(missing ? { resumeFailure: "missing" } : {}),
        },
      };
    }
    function prompt(id: string, text: string) {
      if (!pending.size) {
        if (seq > 0 || !terminalStep)
          terminalStep = observeTurn(sessionId, seq > 0);
        truncated = false;
      }
      const key = "prompt:" + seq++;
      pending.set(key, id);
      inputs.set(id, stream.offset());
      return request(key, "session/prompt", {
        sessionId,
        prompt: [{ type: "text", text }],
      });
    }
    function start() {
      phase = "active";
      emit({ type: "session", id: sessionId });
      write(prompt(spec.commandId, spec.prompt));
    }
    function set(id: string, value: string) {
      write(
        request(phase, "session/set_config_option", {
          sessionId,
          configId: id,
          value,
        }),
      );
    }
    function effort() {
      if (!spec.effort) return start();
      phase = "effort";
      set("thought_level", spec.effort);
    }
    function control(res: any, err: any) {
      if (err?.code === -32000)
        return reject("Agy authentication required. Sign in with agy.");
      if (err || !record(res))
        return reject(
          "Agy rejected " + phase + " setup",
          spec.resume && phase === "session" && err?.code === -32002,
        );
      if (
        sessionId &&
        res.sessionId !== undefined &&
        res.sessionId !== sessionId
      )
        return reject("Mismatched Agy session");
      if (phase === "init") {
        const caps = res.agentCapabilities;
        if (
          res.protocolVersion !== 1 ||
          caps?._meta?.antigravity?.systemPrompt?.append !== true ||
          (spec.resume && !record(caps.sessionCapabilities?.resume))
        )
          return reject("Incompatible Agy ACP server");
        phase = "session";
        write(
          request(
            phase,
            spec.resume ? "session/resume" : "session/new",
            params,
          ),
        );
      } else if (phase === "session") {
        sessionId = res.sessionId;
        if (
          typeof sessionId !== "string" ||
          !nativeId.test(sessionId) ||
          (spec.resume && sessionId !== spec.session)
        )
          return reject("Missing or mismatched Agy session");
        const model = spec.model;
        if (model) {
          const list = res.models?.availableModels;
          const choices = option(res, "model")?.options;
          if (Array.isArray(list) && list.some((m) => m?.modelId === model)) {
            phase = "model";
            write(
              request(phase, "session/set_model", {
                sessionId,
                modelId: model,
              }),
            );
          } else if (
            Array.isArray(choices) &&
            choices.some((m) => m?.value === model)
          ) {
            phase = "family";
            set("model", model);
          } else return reject("Unavailable Agy model. Check agy models.");
        } else effort();
      } else if (phase === "model" || phase === "family") {
        if (
          (phase === "family" &&
            option(res, "model")?.currentValue !== spec.model) ||
          (phase === "model" &&
            res.modelId !== undefined &&
            res.modelId !== spec.model)
        )
          return reject("Agy did not confirm the requested model");
        effort();
      } else if (phase === "effort") {
        if (option(res, "thought_level")?.currentValue !== spec.effort)
          return reject("Agy did not confirm the requested reasoning effort");
        start();
      }
    }
    function uncertain(): Update {
      phase = "done";
      for (const id of inputs.keys()) receipt(id, "unknown");
      return {
        type: "reply",
        commandIds: [],
        outcome: {
          result: "",
          error: "Unconfirmed Agy response",
          nativeSession: sessionId,
          unconfirmed: true,
        },
      };
    }
    function terminal(id: string, res: any, err: any): Update | undefined {
      const command = pending.get(id);
      if (!command) return;
      pending.delete(id);
      if (cancellation?.key === id) {
        const correction = settle(
          !err &&
            res?.stopReason === "cancelled" &&
            (res.sessionId === undefined || res.sessionId === sessionId),
        );
        if (correction) {
          stream.account(res.usage);
          stream.discard();
          inputs.clear();
          receipt(command, "interrupted");
          primary = correction.id;
          write(prompt(primary, correction.text));
          return;
        }
      }
      // A protocol rejection proves the request never started. A server
      // failure after dispatch does not, even when it includes a message.
      if (
        err &&
        res === undefined &&
        [-32601, -32602, -32000, -32002].includes(err.code)
      ) {
        if (command === primary)
          return inputs.size === 1
            ? reject("Agy refused the prompt")
            : uncertain();
        inputs.delete(command);
        receipt(command, "rejected");
      } else if (
        err ||
        !record(res) ||
        (res.sessionId !== undefined && res.sessionId !== sessionId) ||
        !["end_turn", "max_tokens"].includes(res.stopReason)
      ) {
        return uncertain();
      } else {
        if (res.stopReason === "max_tokens") truncated = true;
        stream.account(res.usage);
      }
      // Steers join the same turn. Each has a distinct RPC response, and
      // the visible answer must follow the last non-rejected input.
      if (pending.size) return;
      // ACP end_turn can precede the commit of the terminal native step.
      // Never publish a provisional finding, receipt or tool proposal.
      phase = "done";
      return { type: "drain", finish };
    }
    function finish(): Update {
      const { text, context, usage, publish } = stream.final(
        [...inputs.values()].at(-1)!,
      );
      const step = terminalStep?.();
      const code = diagnostic(text);
      const nativeError = step === "failed" || step === "before_work";
      const failed =
        nativeError || (step !== "answer" && !usage?.output_tokens && !!code);
      if (failed || truncated) {
        // Only a fresh native error step can establish this. Known access,
        // payment and rate-limit diagnostics can only suppress the check.
        checkFailure =
          failed &&
          !truncated &&
          seq === 1 &&
          !usage?.output_tokens &&
          !usage?.reasoning_output_tokens &&
          !["401", "402", "403", "429"].includes(code ?? "");
        const commandIds = [...inputs.keys()];
        for (const id of commandIds) receipt(id, "interrupted");
        return {
          type: "reply",
          commandIds,
          outcome: {
            result: "",
            issue: failed ? "generation_failed" : "output_limit",
            quotaCheckAt: nativeError && !truncated ? Date.now() : undefined,
            error: failed
              ? "Agy generation failed" +
                (code ? " (code " + code + ")" : "") +
                ". Check prior effects before continuing."
              : "Agy reached its response output limit. Check prior effects before continuing.",
            nativeSession: sessionId,
            usage,
            context,
          },
        };
      }
      if (!text.trim()) return uncertain();
      publish();
      const commandIds = [...inputs.keys()];
      for (const id of commandIds) receipt(id, "completed");
      const outcome: Outcome = {
        ...decode(text),
        nativeSession: sessionId,
        usage,
        context,
      };
      return { type: "reply", commandIds, outcome };
    }
    return {
      ...launch([
        "acp",
        "--disable-telemetry",
        "--include-default-customizations=false",
        "--dangerously-skip-permissions",
      ]),
      cancel: "SIGTERM",
      privateStderr: true,
      agentSlots: stream.agentSlots,
      failedBeforeWork() {
        return checkFailure && terminalStep?.() === "before_work";
      },
      dispose() {
        settle();
        if (phase !== "active" && phase !== "done")
          emit(
            reject(
              "Agy stopped before sending the prompt. Check agy, Bubblewrap and sign-in.",
            ),
          );
      },
      bind(send, notify) {
        write = send;
        emit = notify;
        stream.bind(notify);
      },
      input(id, text) {
        if (id === spec.commandId && phase === "init")
          return request("init", "initialize", {
            protocolVersion: 1,
            clientCapabilities: { subagents: {} },
            clientInfo: { name: "aeolus", version: "1" },
          });
        if (phase !== "active" || cancellation) {
          receipt(id, "rejected");
          return "";
        }
        return prompt(id, text);
      },
      interrupt(id, text) {
        if (
          phase !== "active" ||
          cancellation ||
          pending.size !== 1 ||
          inputs.size !== 1
        )
          return receipt(id, "rejected");
        const key = [...pending.keys()][0];
        const timer = setTimeout(() => {
          if (cancellation?.key !== key) return;
          cancellation.expired = true;
          cancellation.text = "";
          receipt(id, "rejected");
        }, 15000).unref();
        cancellation = { key, id, text, timer, expired: false };
        // ACP cancellation is a notification. Only the prompt response can confirm it.
        write(frame({ method: "session/cancel", params: { sessionId } }));
      },
      read(line) {
        if (phase === "done") return;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          return;
        }
        if (e?.jsonrpc !== "2.0") return;
        if (e.method) {
          if (e.id != null) {
            write(
              frame(
                e.method === "session/request_permission"
                  ? { id: e.id, result: { outcome: { outcome: "cancelled" } } }
                  : {
                      id: e.id,
                      error: {
                        code: -32601,
                        message: "Unsupported client request",
                      },
                    },
              ),
            );
          } else if (
            phase === "active" &&
            e.method === "session/update" &&
            typeof e.params?.sessionId === "string"
          ) {
            const text = stream.update(
              e.params.update,
              sessionId,
              e.params.sessionId,
            );
            if (text) return { type: "progress", text };
          }
          return;
        }
        if (phase === "active") return terminal(e.id, e.result, e.error);
        if (e.id === phase) return control(e.result, e.error);
      },
    };
  },
};
