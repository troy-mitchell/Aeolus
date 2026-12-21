// Explicit Pi extension for terminal evidence and routed targets. Never use
// stdout, stderr or assistant text as evidence for admission or replay.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  writeFileSync,
} from "node:fs";
import type { ExecutorObservation } from "../../../contracts/executor.ts";

type Event = {
  message?: { role: string; stopReason: string; errorMessage?: string };
  status?: number;
  headers?: Record<string, string>;
  payload?: Record<string, unknown>;
  data?: unknown;
};
type Extension = {
  registerFlag(
    name: string,
    options: { type: "string"; description: string },
  ): void;
  getFlag(name: string): unknown;
  getThinkingLevel?(): string;
  on(
    name: string,
    callback: (
      event: Event,
      ctx: { model?: { provider: string; id: string; api?: string } },
    ) => unknown,
  ): void;
};

function retryTime(value: string | undefined) {
  if (!value) return;
  const at = /^\d+$/.test(value)
    ? Date.now() + Number(value) * 1000
    : Date.parse(value);
  if (Number.isSafeInteger(at) && at > 0 && at <= 8640000000000000) return at;
}
function errorCode(data: unknown) {
  if (!data || typeof data !== "object") return;
  const source = "error" in data ? data.error : data;
  if (!source || typeof source !== "object") return;
  if ("code" in source && typeof source.code === "string") return source.code;
  if ("type" in source && typeof source.type === "string") return source.type;
}

export function classify(
  status: number | undefined,
  error: string,
  code?: string,
): ExecutorObservation["kind"] | undefined {
  // Some providers attach the structured response only to the native
  // error message. Require the matching HTTP frame as independent evidence.
  if (status && error.startsWith(status + ": ")) {
    try {
      code =
        errorCode(JSON.parse(error.slice(String(status).length + 2))) ?? code;
    } catch {}
  }
  if (
    code &&
    [
      "insufficient_quota",
      "credits_exhausted",
      "billing_hard_limit_reached",
    ].includes(code)
  )
    return "quota";
  if (
    code &&
    [
      "model_unavailable",
      "model_not_found",
      "model_overloaded",
      "model_error",
    ].includes(code)
  )
    return "model";
  if (status === 429) return "throttled";
  if (status === 401 || status === 403) return "authentication";
  if (status === 402) return "quota";
  if (status === 500 || status === 502 || status === 503 || status === 504)
    return "platform";
  if (
    !status &&
    /^Connection error\.: (ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN):/.test(
      error,
    )
  )
    return "platform";
}

function readObservation(file: string) {
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    // The file can change after stat. Bound the read itself and discard
    // partial records, including a valid prefix followed by extra bytes.
    const bytes = Buffer.alloc(513);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    if (length !== stat.size || length > 512) return;
    return JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(
        bytes.subarray(0, length),
      ),
    );
  } finally {
    closeSync(fd);
  }
}

export function observation(file: string): ExecutorObservation | undefined {
  try {
    const data = readObservation(file);
    if (
      !data ||
      Object.keys(data).some(
        (k) => !["kind", "rejected", "retryAt"].includes(k),
      ) ||
      ![
        "success",
        "output_limit",
        "platform",
        "model",
        "throttled",
        "authentication",
        "quota",
      ].includes(data.kind) ||
      typeof data.rejected !== "boolean" ||
      ((data.kind === "success" || data.kind === "output_limit") &&
        (data.rejected || data.retryAt !== undefined)) ||
      (data.retryAt !== undefined &&
        (!Number.isSafeInteger(data.retryAt) ||
          data.retryAt <= 0 ||
          data.retryAt > 8640000000000000))
    )
      return;
    return { kind: data.kind, rejected: data.rejected, retryAt: data.retryAt };
  } catch {
    return;
  }
}

// Pi includes a default token count even for custom models with no declared
// output limit. Only omit optional fields on known wire formats. Messages
// needs Pi's model maximum, including any remaining-context adjustment.
function responseBudget(
  payload: Record<string, unknown>,
  api: string | undefined,
  check: boolean,
) {
  function field(owner: unknown, key: string) {
    if (!owner || typeof owner !== "object" || Array.isArray(owner)) return;
    const data = owner as Record<string, unknown>;
    if (check) {
      if (typeof data[key] === "number") data[key] = Math.min(16, data[key]);
    } else delete data[key];
  }
  if (check || api === "openai-completions") {
    field(payload, "max_tokens");
    field(payload, "max_completion_tokens");
  }
  if (
    check ||
    api === "openai-responses" ||
    api === "azure-openai-responses" ||
    api === "openai-codex-responses"
  )
    field(payload, "max_output_tokens");
  if (check || api === "google-generative-ai" || api === "google-vertex") {
    field(payload.config, "maxOutputTokens");
    field(payload.generationConfig, "maxOutputTokens");
  }
  if (check || api === "google-interactions")
    field(payload.generation_config, "max_output_tokens");
  if (check || api === "mistral-conversations") field(payload, "maxTokens");
  if (check || api === "pi-messages") field(payload.options, "maxTokens");
  if (check) field(payload.inferenceConfig, "maxTokens");
  return payload;
}

export default function routed(pi: Extension) {
  pi.registerFlag("aeolus-target", {
    type: "string",
    description: "Exact provider and model selected by Aeolus",
  });
  pi.registerFlag("aeolus-effort", {
    type: "string",
    description: "Required Pi thinking level for this assignment",
  });
  pi.registerFlag("aeolus-observation", {
    type: "string",
    description: "Attempt-local service observation",
  });
  pi.registerFlag("aeolus-fixed-observation", {
    type: "string",
    description:
      "Terminal evidence for a fixed assignment without model routing",
  });
  let requests = 0,
    responses = 0;
  let status: number | undefined,
    retryAt: number | undefined,
    code: string | undefined;
  let effects = false,
    stream = false;
  let result: ExecutorObservation | undefined;
  pi.registerFlag("aeolus-check", {
    type: "string",
    description: "Limit a recovery check to a single request",
  });
  pi.on("before_provider_request", (event, { model }) => {
    // Pi reports thrown handler errors and can continue to the provider.
    const effort = pi.getFlag("aeolus-effort");
    const target = pi.getFlag("aeolus-target");
    const fixed =
      typeof pi.getFlag("aeolus-fixed-observation") === "string" &&
      target === undefined &&
      effort === undefined &&
      pi.getFlag("aeolus-check") === undefined;
    if (
      !fixed &&
      (!model ||
        model.provider + "/" + model.id !== target ||
        (effort !== undefined && effort !== pi.getThinkingLevel?.()))
    )
      process.exit(78);
    requests++;
    result = status = retryAt = code = undefined;
    const check = pi.getFlag("aeolus-check") === "once";
    if (check && requests > 1) process.exit(78);
    if (event.payload) return responseBudget(event.payload, model?.api, check);
  });
  pi.on("tool_execution_start", () => {
    effects = true;
  });
  pi.on("tool_call", () => {
    effects = true;
  });
  pi.on("provider_stream_event", (e) => {
    stream = true;
    code = errorCode(e.data) ?? code;
  });
  pi.on("after_provider_response", (e) => {
    responses++;
    status = e.status;
    retryAt = retryTime(e.headers?.["retry-after"]);
  });
  pi.on("message_end", ({ message }) => {
    if (message?.role !== "assistant") return;
    result = undefined;
    // A probe deliberately limits the response and separately verifies
    // nonempty output. A task needs its final, complete assistant turn.
    if (
      message.stopReason === "length" &&
      pi.getFlag("aeolus-check") !== "once"
    )
      result = { kind: "output_limit", rejected: false };
    else if (message.stopReason === "stop" || message.stopReason === "length")
      result = { kind: "success", rejected: false };
    else if (message.stopReason === "error") {
      const kind = classify(status, message.errorMessage ?? "", code);
      const rejected =
        requests === 1 &&
        responses === 1 &&
        !effects &&
        !stream &&
        (status === 401 ||
          status === 402 ||
          status === 403 ||
          status === 429 ||
          status === 503 ||
          ((status === 400 || status === 404) && kind === "model"));
      result = kind ? { kind, rejected, retryAt } : undefined;
    }
  });
  pi.on("session_shutdown", () => {
    const file =
      pi.getFlag("aeolus-observation") ??
      pi.getFlag("aeolus-fixed-observation");
    if (typeof file === "string")
      writeFileSync(file, JSON.stringify(result ?? null), { mode: 0o600 });
  });
}
