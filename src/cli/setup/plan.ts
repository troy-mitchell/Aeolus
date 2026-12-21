import { createHash, randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { parseEnv } from "node:util";
import { isDeepStrictEqual } from "node:util";
import { stringify } from "yaml";
import { z } from "zod";
import {
  configFile,
  home,
  parseConfig,
  type Config,
} from "../../core/config.ts";
import { commands, installed } from "../../core/commands.ts";
import {
  requirements,
  executorIssue,
} from "../../modules/environment/index.ts";
import { compile } from "../../modules/delegation/policy.ts";
import { checkPi, managedPi } from "../../modules/executors/pi/binary.ts";
import { pi } from "../../modules/executors/pi/index.ts";
import { Changes } from "./files.ts";

const text = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[^\x00-\x1f\x7f]+$/);
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/);
const map = z.record(name, text);
const effort = z.strictObject({ min: name, standard: name, max: name });
const scheme = z.strictObject({
  language: z.enum(["en", "zh-CN"]).optional(),
  architect: z
    .strictObject({
      adapter: name,
      enabled: z.array(name).nonempty(),
      models: map.optional(),
      efforts: map.optional(),
      priorities: z.record(name, z.enum(["high", "medium", "low"])).optional(),
      autoHandoff: z.boolean().optional(),
    })
    .optional(),
  fast: z
    .strictObject({
      provider: z.enum(["claude", "codex", "openai-compatible"]),
      model: text,
      baseUrl: text.optional(),
      apiKeyEnv: name.optional(),
    })
    .optional(),
  web: z
    .strictObject({ enabled: z.boolean(), listen: text.optional() })
    .optional(),
  executor: z
    .discriminatedUnion("adapter", [
      z.strictObject({
        adapter: z.literal("pi"),
        alias: name,
        runtime: text,
        provider: z.string().regex(/^[\w.-]+$/),
        model: text,
      }),
      z.strictObject({
        adapter: z.literal("command"),
        alias: name,
        command: text,
        args: z.array(text),
      }),
    ])
    .optional(),
  delegation: z
    .union([
      z.strictObject({ mode: z.enum(["off", "existing"]) }),
      z.strictObject({
        mode: z.enum(["balanced", "required"]),
        executor: name,
        effortRange: effort.optional(),
      }),
    ])
    .optional(),
});
export type Plan = z.infer<typeof scheme>;
const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

export function parsePlan(value: unknown): Plan {
  const parsed = scheme.safeParse(value);
  if (!parsed.success || !Object.keys(parsed.data).length)
    throw Error(
      "Invalid setup plan. Use supported fields and credential references only.",
    );
  return parsed.data;
}

function object(text?: string) {
  if (text === undefined) return {};
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch {}
  throw Error(
    "Invalid existing JSON. Repair it before setup. No settings changed.",
  );
}

function validate(raw: unknown, dir: string) {
  try {
    return parseConfig(raw, dir);
  } catch {
    throw Error(
      "Invalid configuration. Check model IDs, endpoint, architect, executor and Web settings.",
    );
  }
}

export function snapshot(file = configFile()) {
  const changes = new Changes(file);
  const saved = changes.read(file);
  const raw = object(saved);
  const dir = dirname(file);
  const existing = validate(raw, dir);
  return { file, dir, changes, raw, existing, revision: hash(saved ?? "") };
}
export type Setup = ReturnType<typeof snapshot>;

function privateAlias(state: string, alias: string) {
  let path = state;
  for (const part of ["", "executors", "pi", alias]) {
    path = join(path, part);
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (
      st &&
      (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o077)
    )
      throw Error("Use private, owned Pi profile directories (0700).");
  }
  return join(path, "settings.json");
}

function selectPi(selection: string) {
  if (selection === "managed") {
    const path = managedPi();
    if (!path) throw Error("Install private Pi first with aeolus install pi.");
    return path;
  }
  if (selection === "system") {
    const matches = commands("pi");
    if (matches.length !== 1)
      throw Error(
        "Select an absolute Pi path. Run aeolus pi status to see available installations.",
      );
    return matches[0];
  }
  if (!isAbsolute(selection))
    throw Error("Select managed, system or an absolute Pi path.");
  return selection;
}

async function register(
  raw: any,
  selected: NonNullable<Plan["executor"]>,
  changes: Changes,
  state: string,
) {
  const { alias, adapter } = selected;
  const options =
    adapter === "command"
      ? { adapter, command: selected.command, args: selected.args }
      : { adapter, runtime: selectPi(selected.runtime) };
  const aliases = (raw.executors ??= {});
  if (
    Object.hasOwn(aliases, alias) &&
    !isDeepStrictEqual(aliases[alias], options)
  )
    throw Error(
      "That executor alias already has a different binding. Choose a new alias.",
    );
  if (selected.adapter === "pi") {
    pi.validateModel!(selected.model);
    if ((await checkPi(options.runtime!)).status !== "compatible")
      throw Error(
        "The selected Pi is missing or incompatible. Run aeolus pi check with its absolute path.",
      );
    const file = privateAlias(state, alias);
    const settings = object(changes.read(file));
    for (const [key, value] of Object.entries({
      defaultProvider: selected.provider,
      defaultModel: selected.model,
    })) {
      if (settings[key] !== undefined && settings[key] !== value)
        throw Error(
          "An existing Pi profile uses a different provider or model. Use a new alias.",
        );
    }
    if (
      settings.defaultModel === undefined ||
      settings.defaultProvider === undefined
    )
      changes.set(
        file,
        "Pi settings",
        pretty({
          ...settings,
          defaultProvider: selected.provider,
          defaultModel: selected.model,
        }),
      );
  } else if (!isAbsolute(selected.command) || !installed(selected.command)) {
    throw Error("Select an existing executable by its absolute path.");
  }
  aliases[alias] = options;
}

function policyText(
  plan: NonNullable<Plan["delegation"]>,
  original: string | undefined,
  cfg: Config,
  changes: Changes,
  state: string,
  fresh?: string,
) {
  if (plan.mode === "existing") {
    if (!original?.trim()) throw Error("No existing delegation policy.");
    return original;
  }
  if (!("executor" in plan)) return;
  const alias = plan.executor;
  if (original !== undefined) {
    const first = original.indexOf("\n");
    if (
      first < 0 ||
      original.slice(0, first) !==
        "# Aeolus setup " + hash(original.slice(first + 1))
    )
      throw Error(
        "Custom delegation.yaml preserved. Select existing rules or edit them manually.",
      );
  }
  if (
    !Object.hasOwn(cfg.executors, alias) ||
    (alias !== fresh && executorIssue(cfg, alias, false, state))
  )
    throw Error("Choose a configured executor with a usable local profile.");
  let selection: object = { executor: alias };
  let routing: object = {};
  if (plan.effortRange) {
    if (cfg.executors[alias].adapter !== "pi")
      throw Error("Effort ranges require a Pi executor.");
    const settings = object(changes.candidate(privateAlias(state, alias)));
    routing = {
      platforms: {
        primary: {
          executor: alias,
          models: {
            work: {
              id: settings.defaultModel,
              effortRange: plan.effortRange,
            },
          },
        },
      },
      routes: { local: { priority: ["primary"] } },
    };
    selection = { route: "local", model: "work" };
  }
  const category = (scope: string, maxComplexity: string) => ({
    scope,
    ...selection,
    ...(plan.effortRange ? { maxComplexity } : {}),
  });
  const body = stringify({
    requireDelegation: plan.mode === "required",
    ...routing,
    assignments: {
      code: category("Implement a focused change and test it", "standard"),
      "complex-code": category(
        "Implement a scoped core or high-risk change and test it",
        "complex",
      ),
      test: category("Run existing checks without editing sources", "routine"),
      docs: category("Update scoped documentation", "routine"),
    },
  });
  return "# Aeolus setup " + hash(body) + "\n" + body;
}

// Keep the value separate from the plan, saved progress and preview.
function storeKey(changes: Changes, dir: string, secret: string) {
  if (!secret.trim() || /[\n\r'\0]/.test(secret))
    throw Error("Use an environment reference for this key.");
  const name = "AEOLUS_FAST_" + randomBytes(8).toString("hex").toUpperCase();
  const file = join(dir, "credentials.env");
  const old = changes.read(file, true) ?? "";
  const result =
    old +
    (old && !old.endsWith("\n") ? "\n" : "") +
    name +
    "='" +
    secret +
    "'\n";
  if (
    Object.hasOwn(process.env, name) ||
    Object.hasOwn(parseEnv(old), name) ||
    parseEnv(result)[name] !== secret
  )
    throw Error("Could not safely store the Fast credential.");
  changes.set(file, "credentials.env", result, true);
  return name;
}

export async function prepare(
  start: Setup,
  input: unknown,
  secret?: string,
  state = home,
) {
  const plan = parsePlan(input);
  const { dir, file, changes } = start;
  const raw = structuredClone(start.raw);
  if (!raw.architect && !plan.architect)
    throw Error("Choose an architect before completing setup.");
  if (plan.architect) {
    const a = plan.architect;
    const previous = raw.architect ?? {};
    const { model, models, priorities, efforts, ...retain } = previous;
    const keep = (items: Record<string, string> = {}) =>
      Object.fromEntries(
        Object.entries(items).filter(([id]) => a.enabled.includes(id)),
      );
    raw.architect = {
      ...retain,
      ...a,
      models:
        a.models ??
        keep(model ? { ...models, [previous.adapter]: model } : models),
      priorities: a.priorities ?? keep(priorities),
      efforts: a.efforts ?? keep(efforts),
    };
    for (const key of ["models", "priorities", "efforts"])
      if (!Object.keys(raw.architect[key]).length) delete raw.architect[key];
  }
  if (plan.language) raw.ui = { ...raw.ui, language: plan.language };
  if (plan.web) raw.web = { ...raw.web, ...plan.web };
  if (plan.fast) {
    const { compression, contextWindow, maxTokens } = raw.models?.fast ?? {};
    const fast = { compression, contextWindow, maxTokens, ...plan.fast };
    if (secret !== undefined) {
      if (fast.provider !== "openai-compatible" || fast.apiKeyEnv)
        throw Error("Select one Fast credential source.");
      fast.apiKeyEnv = storeKey(changes, dir, secret);
    }
    raw.models = { ...raw.models, fast };
    if (raw.modules?.mainstage?.enabled === false)
      raw.modules.mainstage.enabled = true;
  }
  if (plan.executor) await register(raw, plan.executor, changes, state);
  if (plan.delegation)
    raw.modules = {
      ...raw.modules,
      delegation: { enabled: plan.delegation.mode !== "off" },
    };
  const cfg = validate(raw, dir);
  if (secret !== undefined && cfg.models?.fast && plan.fast)
    cfg.models.fast.key = () => secret;
  const checks = requirements(cfg);
  const block = checks.find((c) => c.level === "required");
  if (block)
    throw Error(
      "Setup incomplete: " + block.id + " " + block.issue + ". " + block.action,
    );
  if (cfg.modules?.delegation?.enabled !== false) {
    const path = join(dir, "delegation.yaml");
    const original = changes.read(path);
    const value = plan.delegation
      ? policyText(
          plan.delegation,
          original,
          cfg,
          changes,
          state,
          plan.executor?.alias,
        )
      : original;
    if (value !== undefined) {
      try {
        compile(value, cfg);
      } catch {
        throw Error(
          "Invalid delegation policy. Check assignments and effort bounds.",
        );
      }
      if (value !== original) changes.set(path, "delegation.yaml", value);
    }
  }
  if (!isDeepStrictEqual(start.raw, JSON.parse(JSON.stringify(raw))))
    changes.set(file, "config.json", pretty(raw));
  return { checks, changes };
}
