// Pi owns command execution, authorization and cancellation. Never spawn
// a second shell or parse shell output to infer the result of a job.
import {
  compare,
  evidenceSchema,
  recordCheck,
  type EvidenceHost,
} from "./evidence.ts";
import type { LogHost } from "./logs.ts";
import { performance } from "node:perf_hooks";

type Result = {
  exit?: number;
  content: { type: string; text?: string }[];
  isError?: boolean;
};
type Context = {
  cwd: string;
  executeTool(
    name: string,
    args: object,
    options: { signal: AbortSignal },
  ): Promise<{
    isError: boolean;
    result: Result & { structuredContent?: { exit_code?: number } };
  }>;
};
type Completion = { result: Result; elapsed: number };
type Job = {
  controller: AbortController;
  done: Promise<Completion>;
  ready?: Completion;
};
const response = (text: string, isError = false) => ({
  content: [{ type: "text", text }],
  isError,
  details: {},
});
export function checks(
  pi: LogHost & EvidenceHost,
  save: (text: string) => string,
) {
  if (!pi.registerTool) return;
  const jobs = new Map<number, Job>();
  let sequence = 0;
  let closed = false;
  function cancel() {
    closed = true;
    for (const job of jobs.values()) job.controller.abort();
    jobs.clear();
  }
  pi.on("session_shutdown", cancel);
  pi.on("agent_settled", (event) => {
    if (event.aborted) cancel();
  });

  function notice(id: number, completion: Completion) {
    const { result, elapsed } = completion;
    const text = result.content.map((b) => b.text ?? "").join("\n");
    const state =
      (result.isError ? "failed or interrupted" : "command succeeded") +
      (result.exit !== undefined ? " exit " + result.exit : "");
    return (
      "Check " +
      id +
      " " +
      state +
      " (" +
      elapsed +
      " ms)." +
      (text
        ? " Inspect output with aeolus_log handle " +
          save(text) +
          " at offset 0."
        : " No output.") +
      " Confirm test counts and skips before claiming coverage."
    );
  }
  // Deliver a completed job at the next natural tool boundary. If Pi
  // would settle first, drain the outstanding calls before one final turn.
  async function collect(event: any, all: boolean, signal?: AbortSignal) {
    if (closed || !jobs.size || !Array.isArray(event.entries)) return;
    if (signal?.aborted) {
      cancel();
      return;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const notes: string[] = [];
      for (const [id, job] of jobs) {
        const done = all ? await job.done : job.ready;
        if (done && !closed && jobs.delete(id)) notes.push(notice(id, done));
      }
      if (notes.length && !closed)
        return {
          entries: [
            ...event.entries,
            {
              type: "custom_message",
              customType: "aeolus-completion",
              display: false,
              content: notes.join("\n"),
            },
          ],
          ...(all ? { continue: true } : {}),
        };
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
  pi.on("turn_end", (event, ctx) => {
    if (["aborted", "error"].includes(event.message?.stopReason)) {
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
      return;
    }
    if (event.message?.stopReason === "toolUse")
      return collect(event, false, ctx.signal);
  });
  pi.on("agent_before_settle", (event, ctx) =>
    collect(event, true, ctx.signal),
  );
  pi.registerTool({
    name: "aeolus_check",
    label: "Run verification",
    description:
      "Run one foreground build, test or external wait command through native Bash. Return on completion. Set background only for independent work. Completion arrives automatically. Call without a command to wait for outstanding checks once. Never detach, poll or use this for edits. Include evidence with level, configuration and environment (no secrets). Set compareOnly with the same command and evidence to inspect prior results without execution.",
    reachesTools: () => "all",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        command: { type: "string", minLength: 1, maxLength: 8192 },
        timeout: { type: "integer", minimum: 1, maximum: 7200 },
        background: { type: "boolean" },
        evidence: evidenceSchema,
        compareOnly: { type: "boolean" },
      },
    },
    async execute(_id, input, signal, _update, ctx: Context) {
      if (closed || signal?.aborted) throw Error("Check cancelled");
      if (input.compareOnly) {
        if (!input.command || !input.evidence)
          throw Error("Comparison requires command and evidence");
        return response(compare(ctx, input.command, input.evidence));
      }
      if (!input.command) {
        const notices: string[] = [];
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          for (const [id, job] of jobs) {
            const done = await job.done;
            if (!closed && jobs.delete(id)) notices.push(notice(id, done));
          }
          if (closed) throw Error("Check cancelled");
          return response(notices.join("\n") || "No pending checks");
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
      }
      if (typeof ctx.executeTool !== "function")
        throw Error("Native nested Bash is unavailable");
      if (jobs.size >= 4) throw Error("Wait for pending checks first");
      const controller = new AbortController();
      const linked = signal
        ? AbortSignal.any([signal, controller.signal])
        : controller.signal;
      const record = input.evidence
        ? recordCheck(pi, ctx, input.command, input.evidence)
        : undefined;
      const start = performance.now();
      const done: Promise<Completion> = ctx
        .executeTool(
          "bash",
          { command: input.command, timeout: input.timeout ?? 900 },
          { signal: linked },
        )
        .then(({ result, isError }) => {
          const code = result.structuredContent?.exit_code;
          if (!Array.isArray(result.content)) throw Error("No native result");
          return {
            content: result.content,
            exit: Number.isSafeInteger(code) ? code : undefined,
            isError: isError !== false || (code !== undefined && code !== 0),
          };
        })
        .catch(() =>
          response(
            "Completion unknown. Inspect any surviving job before retrying.",
            true,
          ),
        )
        .then((result) => {
          const elapsed = Math.round(performance.now() - start);
          if (!closed && !linked.aborted && record) {
            try {
              record(
                elapsed,
                "exit" in result ? result.exit : undefined,
                !!result.isError,
              );
            } catch {
              /* A lost receipt must not retry or mask a completed command. */
            }
          }
          return { result, elapsed };
        });
      if (!input.background) {
        const { result, elapsed } = await done;
        if (linked.aborted) throw Error("Check cancelled");
        const text = result.content.map((b) => b.text ?? "").join("\n");
        return response(
          (result.isError
            ? "Command failed or interrupted"
            : "Command succeeded") +
            (result.exit !== undefined ? " exit " + result.exit : "") +
            " (" +
            elapsed +
            " ms)\n" +
            text,
          !!result.isError,
        );
      }
      const id = ++sequence;
      const job: Job = { controller, done };
      jobs.set(id, job);
      void done.then((value) => {
        job.ready = value;
      });
      return response(
        "Check " +
          id +
          " started. Continue independent work or wait once with aeolus_check without arguments.",
      );
    },
  });
}
