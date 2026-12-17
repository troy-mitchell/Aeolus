import { lstatSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { join } from "node:path";

export type ModelConfig = {
  provider?: string;
  api?: "openai-completions";
  model: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  contextWindow?: number;
  maxTokens?: number;
  compression?: {
    headroomTokens?: number;
    thresholdRatio?: number;
    retainRatio?: number;
  };
};
export type ModelSettings = Pick<
  ModelConfig,
  "model" | "baseUrl" | "apiKeyEnv"
> & {
  contextWindow: number;
  maxTokens: number;
  provider: string;
  threshold: number;
  retain: number;
  key: () => string | undefined;
};

export function resolveModel(dir: string, m: ModelConfig): ModelSettings {
  if (
    !m ||
    typeof m.model !== "string" ||
    !m.model.trim() ||
    (m.api !== undefined && m.api !== "openai-completions")
  )
    throw Error("Invalid model or API type");
  const provider = m.provider === undefined ? "openai-compatible" : m.provider;
  if (provider === "codex" || provider === "claude") {
    if (["baseUrl", "api", "apiKeyEnv"].some((k) => Object.hasOwn(m, k)))
      throw Error(
        "Native model providers require CLI login. Remove baseUrl, api and apiKeyEnv.",
      );
    const pattern =
      provider === "codex"
        ? /^gpt-\d+(?:\.\d+)?(?:-[a-z0-9]+)*$/
        : /^claude-[a-z]+-\d+(?:-\d+)*$/;
    if (
      !pattern.test(m.model) ||
      /(?:^|-)(?:latest|default|preview|auto)$/.test(m.model)
    )
      throw Error("Specify a full native model ID from the CLI model list");
  } else {
    if (provider !== "openai-compatible")
      throw Error("Unsupported model provider");
    if (!m.baseUrl) throw Error("Configure baseUrl for the endpoint provider");
    const url = new URL(m.baseUrl);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      )
    )
      throw Error("Model endpoints require HTTPS or a loopback service");
  }
  const contextWindow = m.contextWindow ?? 16384,
    maxTokens = m.maxTokens ?? 2048;
  const {
    headroomTokens = Math.floor(contextWindow / 8),
    thresholdRatio = 0.8,
    retainRatio = 0.16,
  } = m.compression ?? {};
  const threshold = Math.floor(
    Math.min(
      contextWindow * thresholdRatio,
      contextWindow - maxTokens - headroomTokens,
    ),
  );
  const retain = Math.floor((contextWindow - maxTokens) * retainRatio);
  if (
    ![contextWindow, maxTokens, headroomTokens, threshold, retain].every(
      Number.isSafeInteger,
    ) ||
    ![thresholdRatio, retainRatio].every(
      (n) => Number.isFinite(n) && n > 0 && n <= 1,
    ) ||
    maxTokens <= 0 ||
    headroomTokens < 0 ||
    retain < 1 ||
    threshold <= retain + 512
  )
    throw Error("Invalid model context or compression settings");
  const name = m.apiKeyEnv;
  if (
    name !== undefined &&
    (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
  )
    throw Error("Invalid credential reference");
  const key = () => {
    if (!name) return;
    if (process.env[name]) return process.env[name];
    const path = join(dir, "credentials.env");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return;
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0
    )
      throw Error(
        "The credentials file must belong to the current user and have mode 0600",
      );
    const env = parseEnv(readFileSync(path, "utf8"));
    return Object.hasOwn(env, name) ? env[name] : undefined;
  };
  return {
    provider,
    model: m.model,
    baseUrl: m.baseUrl,
    apiKeyEnv: name,
    contextWindow,
    maxTokens,
    threshold,
    retain,
    key,
  };
}

export function loadModels(
  dir: string,
  cfg: { fast: ModelConfig; reasoning?: ModelConfig },
) {
  if (Object.keys(cfg).some((k) => k !== "fast" && k !== "reasoning"))
    throw Error("Supported roles: fast and reasoning only");
  return {
    fast: resolveModel(dir, cfg.fast),
    get reasoning() {
      return cfg.reasoning ? resolveModel(dir, cfg.reasoning) : undefined;
    },
    secretNames: [cfg.fast.apiKeyEnv, cfg.reasoning?.apiKeyEnv].filter(
      (x): x is string => typeof x === "string",
    ),
  };
}
