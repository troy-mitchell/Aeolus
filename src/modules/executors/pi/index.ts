import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { projectArgs, withServers } from "./profile.ts";
import type { ExecutorModule } from "../../../contracts/executor.ts";

function directory(home: string, alias: string) {
  return join(home, "executors", "pi", alias);
}

function model(dir: string) {
  const path = join(dir, "settings.json");
  const { defaultProvider, defaultModel } = JSON.parse(
    readFileSync(path, "utf8"),
  );
  if (
    typeof defaultProvider !== "string" ||
    !/^[\w.-]+$/.test(defaultProvider) ||
    typeof defaultModel !== "string" ||
    !defaultModel.trim() ||
    defaultModel !== defaultModel.trim()
  )
    throw Error("Set defaultProvider and defaultModel in " + path);
  return defaultProvider + "/" + defaultModel;
}

export const pi: ExecutorModule = {
  id: "pi",
  resumable: true,
  workProfile: true,
  validate(options) {
    if (Object.keys(options).some((k) => k !== "adapter"))
      throw Error("Configure Pi in its private agent directory");
  },
  fingerprint(alias, home) {
    const dir = directory(home, alias);
    const file = join(dir, "models.json");
    try {
      return JSON.stringify([
        model(dir),
        existsSync(file) ? readFileSync(file, "utf8") : null,
      ]);
    } catch {
      // Keep assignment capture safe. Launch reports the configuration error.
      return "unconfigured";
    }
  },
  launch(_options, run, home, work) {
    const dir = directory(home, run.executor!);
    const selected = model(dir);
    const sessions = join(dir, "sessions");
    mkdirSync(sessions, { recursive: true, mode: 0o700 });
    const args = [
      "--agent-dir",
      dir,
      "--session-dir",
      sessions,
      run.executorResume ? "--session" : "--session-id",
      run.executorSession!,
      "--model",
      selected,
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
      "--no-prompt-templates",
      "--no-approve",
      "--print",
    ];
    if (work) args.push(...projectArgs(work));
    if (work?.mcp) return withServers(args, dir, sessions, work.mcp);
    return { command: "pi", args: [...args, "--no-mcp"] };
  },
};
