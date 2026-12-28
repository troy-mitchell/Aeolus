import { existsSync } from "node:fs";
import { join } from "node:path";
import { Architects } from "../../modules/architects/index.ts";
import { candidates } from "../../modules/executors/pi/binary.ts";
import { pi } from "../../modules/executors/pi/index.ts";
import { resolveModel } from "../../core/models.ts";
import { nativeProviders } from "../../modules/models/index.ts";
import { fastIssue } from "../../modules/environment/index.ts";
import { back, quit, type Prompt } from "./prompt.ts";
import type { Plan, Setup } from "./plan.ts";

export const sections = [
  "language",
  "architect",
  "console",
  "executor",
  "delegation",
  "web",
] as const;
export type Section = (typeof sections)[number];
export type Draft = { plan: Plan; secret?: string };

async function architects(
  ui: Prompt,
  start: Setup,
): Promise<Plan["architect"]> {
  const registry = new Architects();
  if (
    start.raw.architect &&
    !registry
      .get(start.existing.architect.adapter)
      .localIssue?.(start.existing) &&
    (await ui.confirm("Keep current architect settings?", true))
  )
    return;
  ui.say(
    "Architects can run commands and edit files with your permissions. Enable only trusted, signed-in clients.",
  );
  let clients;
  for (;;) {
    clients = registry
      .ids()
      .map((id) => registry.get(id))
      .filter((a) => !a.localIssue?.(start.existing));
    if (clients.length) break;
    ui.say(
      "No usable architect. Install and sign in to a client, then recheck.",
    );
    console.log("  " + registry.ids().join(", "));
    if (await ui.choose("Next", ["Recheck", "Save and exit"])) throw quit;
  }
  const first =
    clients[
      await ui.choose(
        "Default architect",
        clients.map((a) => a.id),
      )
    ];
  const selected = [first];
  for (const client of clients) {
    if (client === first) continue;
    console.log("  " + client.id);
    if (await ui.confirm("Also enable this architect?")) selected.push(client);
  }
  const enabled = selected.map((a) => a.id);
  const models: Record<string, string> = {},
    efforts: Record<string, string> = {};
  const priorities: Record<string, "high" | "medium" | "low"> = {};
  for (const [i, a] of selected.entries()) {
    console.log("  " + a.id);
    const model = await ui.ask("Model ID (empty for client default)", "");
    if (model) models[a.id] = model;
    const choices = ["Client default", ...(a.capabilities.efforts ?? [])];
    if (choices.length > 1) {
      const index = await ui.choose("Reasoning effort", choices);
      if (index) efforts[a.id] = choices[index];
    }
    priorities[a.id] = i === 0 ? "high" : i === 1 ? "medium" : "low";
  }
  const autoHandoff =
    enabled.length > 1 &&
    (await ui.confirm("Enable automatic quota handoff in this order?"));
  return {
    adapter: first.id,
    enabled,
    models,
    efforts,
    autoHandoff,
    priorities: autoHandoff ? priorities : {},
  };
}

async function fast(ui: Prompt, start: Setup, draft: Draft) {
  delete draft.secret;
  if (
    !fastIssue(start.existing) &&
    (await ui.confirm("Keep current Fast settings?", true))
  )
    return;
  const native = nativeProviders();
  ui.say(
    "Fast is required for the shared console. A native client needs its default login and Bubblewrap.",
  );
  const choice = await ui.choose("Fast provider", [
    "OpenAI-compatible endpoint",
    ...native,
  ]);
  let role: NonNullable<Plan["fast"]>;
  if (choice === 0) {
    const baseUrl = await ui.ask("Endpoint base URL (HTTPS or loopback)");
    role = {
      provider: "openai-compatible",
      baseUrl,
      model: await ui.ask("Fast model ID"),
    };
    resolveModel(start.dir, role);
    const auth = await ui.choose("Endpoint credentials", [
      "Environment variable",
      "Save a key privately",
      "No key required",
    ]);
    if (auth === 0) role.apiKeyEnv = await ui.ask("Variable name");
    if (auth === 1)
      draft.secret = await ui.ask("API key (hidden)", undefined, true);
  } else {
    role = {
      provider: native[choice - 1],
      model: await ui.ask("Full native Fast model ID"),
    };
  }
  resolveModel(start.dir, role);
  return role;
}

async function executor(ui: Prompt): Promise<Plan["executor"]> {
  const found = candidates();
  const index = await ui.choose("Optional executor", [
    "Keep current executors or work without one",
    ...found.map((item) => item.source + " · " + JSON.stringify(item.path)),
    "Another trusted Pi executable",
    "Custom command",
  ]);
  if (!index) return;
  const alias = await ui.ask("New executor alias");
  if (index === found.length + 2) {
    const command = await ui.ask("Absolute command path");
    const args = JSON.parse(
      await ui.ask("Arguments (JSON array, no secrets)", "[]"),
    );
    return { adapter: "command", alias, command, args };
  }
  const runtime =
    found[index - 1]?.path ?? (await ui.ask("Absolute Pi executable path"));
  ui.say(
    "Setup checks this executable with --version and --help. Use a new private login for the alias.",
  );
  return {
    alias,
    adapter: "pi",
    runtime,
    provider: await ui.ask("Pi provider ID"),
    model: await ui.ask("Pi model ID"),
  };
}

async function delegation(
  ui: Prompt,
  start: Setup,
  draft: Draft,
): Promise<Plan["delegation"]> {
  const aliases = Array.from(
    new Set([
      ...(draft.plan.executor ? [draft.plan.executor.alias] : []),
      ...Object.keys(start.existing.executors),
    ]),
  );
  const policy = existsSync(join(start.dir, "delegation.yaml"));
  if (!aliases.length && !policy) return;
  const modes = [
    "Keep existing behavior",
    "Architect only",
    "Balanced delegation",
    "Required delegation",
  ];
  if (policy) modes.push("Enable existing policy");
  const selected = await ui.choose(
    "Assignment policy",
    modes,
    !policy && draft.plan.executor ? 2 : 0,
  );
  if (!selected) return;
  if (selected === 1) return { mode: "off" };
  if (selected === 4) return { mode: "existing" };
  if (!aliases.length) throw back;
  const executor =
    aliases[await ui.choose("Executor for the generated assignments", aliases)];
  const mode = selected === 2 ? "balanced" : "required";
  const adapter =
    draft.plan.executor?.alias === executor
      ? draft.plan.executor.adapter
      : start.existing.executors[executor]?.adapter;
  if (
    adapter !== pi.id ||
    !(await ui.confirm("Set lower, standard and upper effort bounds?", true))
  )
    return { mode, executor };
  const levels = [...pi.effortLevels!];
  const lower = await ui.choose(
    "Minimum effort",
    levels,
    levels.indexOf("low"),
  );
  const upper =
    lower +
    (await ui.choose(
      "Maximum effort",
      levels.slice(lower),
      Math.max(0, levels.indexOf("high") - lower),
    ));
  const standard =
    lower +
    (await ui.choose(
      "Standard effort",
      levels.slice(lower, upper + 1),
      Math.min(upper - lower, Math.max(0, levels.indexOf("medium") - lower)),
    ));
  return {
    mode,
    executor,
    effortRange: {
      min: levels[lower],
      standard: levels[standard],
      max: levels[upper],
    },
  };
}

export async function edit(
  section: Section,
  ui: Prompt,
  start: Setup,
  draft: Draft,
) {
  const data = draft.plan;
  if (section === "language") {
    const index = await ui.choose(
      "Language",
      ["English", "简体中文"],
      ui.language === "zh-CN" ? 1 : 0,
    );
    data.language = ui.language = index ? "zh-CN" : "en";
  } else if (section === "architect")
    data.architect = await architects(ui, start);
  else if (section === "console") data.fast = await fast(ui, start, draft);
  else if (section === "executor") data.executor = await executor(ui);
  else if (section === "delegation")
    data.delegation = await delegation(ui, start, draft);
  else if (section === "web") {
    const enabled = start.existing.web?.enabled ?? false;
    data.web = (await ui.confirm("Enable token-protected Web UI?", enabled))
      ? {
          enabled: true,
          listen: await ui.ask(
            "Loopback or Tailscale IPv4 address and port",
            start.existing.web?.listen ?? "127.0.0.1:8769",
          ),
        }
      : { enabled: false };
  }
}
