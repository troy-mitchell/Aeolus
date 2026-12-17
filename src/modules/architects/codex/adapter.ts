import { observations } from "../observations.ts";
import { stdio } from "../../delegation/bridge.ts";
import { codexLaunch, threadConfig } from "./profile.ts";
import { codexQuota } from "./quota.ts";
import { createHash } from "node:crypto";
import type {
  ArchitectAdapter,
  Outcome,
  Update,
} from "../../../contracts/architect.ts";
import { compatibilityRules, decode, rules } from "../protocol.ts";
import { request, initialize, initialized, frame } from "./protocol.ts";
const threadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const text = (value: string) => [{ type: "text", text: value }];

export const codex: ArchitectAdapter = {
  id: "codex",
  instructions: rules,
  capabilities: {
    liveAppend: true,
    resume: true,
    efforts: [
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "persistent",
    ],
    inspection: "codex",
  },
  sessionKey(instructions, delegation) {
    return createHash("sha256")
      .update(compatibilityRules(instructions, delegation))
      .digest("hex");
  },
  open(spec) {
    if (spec.resume && !threadId.test(spec.session))
      throw Error("Invalid Codex thread ID");
    let write: (frame: string) => void, emit: (update: Update) => void;
    let phase:
      | "init"
      | "skills"
      | "thread"
      | "preferences"
      | "turn"
      | "active"
      | "done" = "init";
    let session = "",
      turn = "",
      message = "";
    let usage: Outcome["usage"], context: number | undefined;
    const work = observations();
    const totals = { ...spec.previousUsage };
    const consumed = new Set<string>(),
      awaiting = new Set<string>(),
      accepted = [spec.commandId];
    const receipt = (id: string, state: "completed" | "started" | "rejected") =>
      emit({ type: "receipt", id, state });
    function startTurn() {
      phase = "turn";
      write(
        request(phase, "turn/start", {
          threadId: session,
          effort: spec.effort,
          clientUserMessageId: spec.commandId,
          input: text(spec.prompt),
        }),
      );
    }
    function finish(outcome: Outcome, rejected = false): Update {
      phase = "done";
      for (const id of accepted) {
        if (!rejected && !consumed.has(id)) {
          outcome.unconfirmed = true;
          emit({ type: "receipt", id, state: "unknown" });
        } else receipt(id, rejected ? "rejected" : "completed");
      }
      // A completion racing an unacknowledged steer must not trigger a replay.
      if (awaiting.size) {
        outcome.unconfirmed = true;
        for (const id of awaiting)
          emit({ type: "receipt", id, state: "unknown" });
      }
      return {
        type: "reply",
        commandIds: rejected ? [] : accepted.filter((id) => consumed.has(id)),
        outcome,
      };
    }
    const args = ["app-server", "--listen", "stdio://"];
    const config = threadConfig(spec);
    const instructions = rules(spec.instructions, spec.delegation, spec.work);
    if (spec.tool && !config) {
      const server = stdio(spec.tool);
      args.push(
        "-c",
        "mcp_servers.aeolus.command=" + JSON.stringify(server.command),
        "-c",
        "mcp_servers.aeolus.args=" + JSON.stringify(server.args),
        "-c",
        "mcp_servers.aeolus.required=true",
      );
    }
    return {
      ...(spec.work ? codexLaunch(args) : { bin: "codex", args }),
      cancel: "SIGTERM",
      bind(send, notify) {
        write = send;
        emit = notify;
        work.bind(notify);
      },
      input(id, prompt) {
        if (id === spec.commandId) return initialize();
        if (phase !== "active") {
          receipt(id, "rejected");
          return "";
        }
        awaiting.add(id);
        return request(id, "turn/steer", {
          threadId: session,
          expectedTurnId: turn,
          clientUserMessageId: id,
          input: text(prompt),
        });
      },
      read(line) {
        if (phase === "done") return;
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          return;
        }
        if (!e) return;
        if (e.method && e.id != null) {
          write(
            frame({
              id: e.id,
              error: { code: -32601, message: "Unsupported server request" },
            }),
          );
          return;
        }
        if (e.method === "account/rateLimits/updated") {
          const bucket = e.params?.rateLimits;
          if (!bucket || (bucket.limitId && bucket.limitId !== "codex")) return;
          return { type: "quota", quota: codexQuota(e.params) };
        }
        if (e.id === phase && phase !== "active") {
          if (
            (phase === "skills" || phase === "preferences") &&
            (!e.result || e.error)
          )
            return finish(
              {
                result: "",
                error: "Codex rejected the work profile during " + phase,
              },
              true,
            );
          if (e.error)
            return finish(
              {
                result: "",
                error:
                  config && phase === "thread"
                    ? "Codex refused the configured thread"
                    : e.error.message || "Codex request failed",
                ...(phase === "thread" &&
                spec.resume &&
                e.error.code === -32600 &&
                e.error.message ===
                  "no rollout found for thread id " + spec.session
                  ? { resumeFailure: "missing" as const }
                  : {}),
              },
              true,
            );
          if (phase === "init" || phase === "skills") {
            const hello = phase === "init" ? initialized() : "";
            if (phase === "init" && spec.work?.skills) {
              phase = "skills";
              write(
                hello +
                  request(phase, "skills/extraRoots/set", {
                    extraRoots: [spec.work.skills],
                  }),
              );
              return;
            }
            phase = "thread";
            write(
              hello +
                request(phase, spec.resume ? "thread/resume" : "thread/start", {
                  threadId: spec.resume ? spec.session : undefined,
                  model: spec.model,
                  config,
                  cwd: process.cwd(),
                  approvalPolicy: "never",
                  sandbox: "danger-full-access",
                  developerInstructions: instructions,
                }),
            );
          } else if (phase === "thread") {
            session = e.result?.thread?.id;
            if (
              typeof session !== "string" ||
              !threadId.test(session) ||
              (spec.resume && session !== spec.session)
            )
              return finish(
                { result: "", error: "Missing or mismatched Codex thread" },
                true,
              );
            emit({ type: "session", id: session });
            // A resumed thread keeps its original developer message. An
            // explicit update is a separate, acknowledged context item.
            if (spec.resume && spec.refreshWork) {
              const preface = spec.work?.instructions
                ? "Replace previous Aeolus work preferences and protocol with the following."
                : "Clear previous Aeolus work preferences. Keep the following protocol.";
              phase = "preferences";
              write(
                request(phase, "thread/inject_items", {
                  threadId: session,
                  items: [
                    {
                      type: "message",
                      role: "developer",
                      content: [
                        {
                          type: "input_text",
                          text: preface + "\n" + instructions,
                        },
                      ],
                    },
                  ],
                }),
              );
            } else startTurn();
          } else if (phase === "preferences") {
            startTurn();
          } else {
            turn = e.result?.turn?.id;
            if (typeof turn !== "string" || !turn)
              return finish({
                result: "",
                error: "Missing Codex turn",
                unconfirmed: true,
              });
            phase = "active";
            receipt(spec.commandId, "started");
          }
          return;
        }
        if (awaiting.delete(e.id)) {
          if (e.error) receipt(e.id, "rejected");
          else if (e.result?.turnId === turn) {
            accepted.push(e.id);
            receipt(e.id, "started");
          } else
            return finish({
              result: "",
              error: "Mismatched Codex steer",
              unconfirmed: true,
            });
          return;
        }
        const p = e.params;
        if (phase !== "active" || p?.threadId !== session) return;
        if (e.method === "turn/completed" && p.turn?.id === turn) {
          const ok = p.turn.status === "completed";
          const outcome: Outcome =
            ok && message.trim()
              ? decode(message)
              : {
                  result: "",
                  error: p.turn.error?.message || "Missing Codex response",
                  unconfirmed: ok,
                  exhausted:
                    p.turn.status === "failed" &&
                    p.turn.error?.codexErrorInfo === "usageLimitExceeded",
                };
          return finish({
            ...outcome,
            nativeSession: session,
            totals,
            usage,
            context,
          });
        }
        if (p.turnId !== turn) return;
        const item = p.item;
        if (e.method === "turn/plan/updated" && Array.isArray(p.plan))
          work.statement(
            "plan",
            turn,
            p.plan
              .map((step: any) => step?.step)
              .filter((step: unknown) => typeof step === "string")
              .join("\n"),
          );
        if (
          e.method === "item/completed" &&
          ["agentMessage", "plan"].includes(item?.type)
        )
          work.statement(
            item.type === "plan" ? "plan" : "finding",
            item.id,
            item.text,
          );
        if (
          ["item/started", "item/completed"].includes(e.method) &&
          [
            "commandExecution",
            "fileChange",
            "mcpToolCall",
            "webSearch",
            "dynamicToolCall",
            "collabAgentToolCall",
          ].includes(item?.type)
        ) {
          const code = Number.isSafeInteger(item.exitCode)
            ? item.exitCode
            : undefined;
          const state =
            e.method === "item/started"
              ? "started"
              : ["failed", "declined", "cancelled"].includes(item.status) ||
                  (code !== undefined && code !== 0)
                ? "failed"
                : item.status === "completed" || code === 0
                  ? "succeeded"
                  : "unknown";
          const paths =
            item.type === "fileChange" && Array.isArray(item.changes)
              ? item.changes
                  .map((c: any) => c?.path)
                  .filter((path: unknown) => typeof path === "string")
                  .join(", ")
              : undefined;
          work.tool(
            item.id,
            state,
            item.type + (code === undefined ? "" : " exit " + code),
            paths,
            item.type !== "webSearch",
            {
              tool:
                item.type === "commandExecution"
                  ? "bash"
                  : item.type === "fileChange"
                    ? "edit"
                    : "tool",
              command: item.command,
            },
          );
        }
        if (e.method === "item/completed" && p.item?.type === "userMessage") {
          consumed.add(p.item.clientId);
          // Earlier instructions cannot authorize work after the user steers.
          message = "";
        }
        if (e.method === "item/started" && typeof p.item?.type === "string")
          return {
            type: "progress",
            text: [
              "commandExecution",
              "fileChange",
              "mcpToolCall",
              "webSearch",
              "dynamicToolCall",
              "collabAgentToolCall",
              "userMessage",
              "plan",
              "agentMessage",
              "reasoning",
            ].includes(p.item.type)
              ? p.item.type
              : "Tool",
          };
        if (
          e.method === "item/completed" &&
          p.item?.type === "agentMessage" &&
          (p.item.phase == null || p.item.phase === "final_answer") &&
          typeof p.item.text === "string"
        )
          message = p.item.text;
        if (e.method === "thread/tokenUsage/updated") {
          const counters: Record<string, number> = {};
          for (const key of [
            "inputTokens",
            "outputTokens",
            "cachedInputTokens",
            "cacheWriteInputTokens",
            "reasoningOutputTokens",
          ]) {
            const n = p.tokenUsage?.total?.[key];
            if (!Number.isSafeInteger(n) || n < 0) continue;
            const name = key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
            totals[name] = n;
            const before = spec.previousUsage?.[name] ?? 0;
            counters[name] = n >= before ? n - before : n;
          }
          usage = counters;
          const last = p.tokenUsage?.last?.totalTokens;
          if (Number.isSafeInteger(last) && last >= 0) context = last;
        }
      },
    };
  },
};
