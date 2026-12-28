import { installed } from "../../../core/commands.ts";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { entry } from "../../../core/runtime.ts";
import { projectArgs, withServers } from "./profile.ts";
import { observation } from "../observation.ts";
import { binary, identity } from "./binary.ts";
import { erase, revision } from "./session.ts";
import { probe } from "./probe.ts";
import { verificationLevels } from "./evidence.ts";
import { guidance, peerNotice } from "../guidance.ts";
import type {
  ExecutorModule,
  ExecutorTarget,
} from "../../../contracts/executor.ts";

function directory(home: string, alias: string) {
  return join(home, "executors", "pi", alias);
}

const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const verification = [
  guidance.intro,
  `For aeolus_check include evidence with the verification level, configuration and environment identity including toolchain, target and any remote source digest. ${verificationLevels} Omit secrets. Use compareOnly to find a prior result before repeating a check. Confirm unchanged external inputs and original counts, failures and skips. Fill gaps and always run explicitly required checks.`,
  guidance.report,
  `Run the actual foreground verification command with aeolus_check. For SSH use host and command separately. Submission is not proof of startup. Never use nohup, shell detachment, marker polling or sleep loops to monitor work. Let it return on completion. Use background only with independent work. When ready to wait, call aeolus_check once without arguments. Never detach its shell or poll. Inspect output with aeolus_log, including counts, failures and skips.`,
  guidance.build,
  guidance.batch,
  guidance.scope,
].join("\n");

function validateModel(id: string, effort?: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.:/@+-]{0,255}$/.test(id))
    throw Error("Expected an exact Pi model ID");
  if (effort !== undefined && !levels.includes(effort))
    throw Error("Unsupported Pi reasoning effort for " + id);
}

function model(dir: string, target?: ExecutorTarget, routed = false) {
  const path = join(dir, "settings.json");
  const { defaultProvider, defaultModel } = JSON.parse(
    readFileSync(path, "utf8"),
  );
  if (
    typeof defaultProvider !== "string" ||
    !/^[\w.-]+$/.test(defaultProvider) ||
    (!target && !routed &&
      (typeof defaultModel !== "string" ||
        !defaultModel.trim() ||
        defaultModel !== defaultModel.trim()))
  )
    throw Error("Set defaultProvider and defaultModel in " + path);
  if (target) validateModel(target.modelId, target.effort);
  return defaultProvider + "/" + (target?.modelId ?? defaultModel);
}

export const pi: ExecutorModule = {
  id: "pi",
  resumable: true,
  workProfile: true,
  activity: true,
  validateModel,
  effortLevels: levels,
  sessionRevision(alias, home, session, cwd) {
    return revision(directory(home, alias), session, cwd);
  },
  forget(alias, home, session, remove) {
    erase(directory(home, alias), session, remove);
  },
  observe: observation,
  probe(alias, home, target, timeout, signal, options) {
    const dir = directory(home, alias);
    return probe(
      dir,
      model(dir, target),
      timeout,
      signal,
      undefined,
      binary(options),
    );
  },
  validate(options) {
    binary(options);
    if (Object.keys(options).some((k) => !["adapter", "runtime"].includes(k)))
      throw Error("Configure Pi in its private agent directory");
  },
  localIssue(alias, options, home, routed) {
    if (!installed(binary(options))) return "missing";
    try {
      model(directory(home, alias), undefined, routed);
    } catch {
      return "profile";
    }
  },
  fingerprint(alias, home, target, options) {
    const dir = directory(home, alias);
    const file = join(dir, "models.json");
    try {
      return JSON.stringify([
        model(dir, target),
        existsSync(file) ? readFileSync(file, "utf8") : null,
        ...identity(options),
      ]);
    } catch {
      // Keep assignment capture safe. Launch reports the configuration error.
      return "unconfigured";
    }
  },
  launch(options, run, home, work, observationFile, activityFile, workspacePeers) {
    const command = binary(options);
    const dir = directory(home, run.executor!);
    const selected = model(dir, run.executorTarget);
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
      "--append-system-prompt",
      [verification, peerNotice(workspacePeers)].filter(Boolean).join("\n"),
    ];
    if (run.executorTarget || observationFile)
      args.push("--extension", entry(import.meta.url, "./routing.ts"));
    if (run.executorTarget) args.push("--aeolus-target", selected);
    const effort = run.executorTarget?.effort;
    if (effort !== undefined)
      args.push("--thinking", effort, "--aeolus-effort", effort);
    if (observationFile)
      args.push(
        run.executorTarget
          ? "--aeolus-observation"
          : "--aeolus-fixed-observation",
        observationFile,
      );
    if (activityFile)
      args.push(
        "--extension",
        entry(import.meta.url, "./activity.ts"),
        "--aeolus-activity",
        activityFile,
      );
    if (run.resumeFrom) {
      if (!activityFile || !run.executorResume || !run.executorSession)
        throw Error("Missing verified continuation");
      args.push("--aeolus-resume", run.executorSession);
    }
    if (work) args.push(...projectArgs(work));
    const launch = work?.mcp
      ? withServers(args, dir, sessions, work.mcp, command)
      : { command, args: [...args, "--no-mcp"] };
    return observationFile ? { ...launch, observed: true } : launch;
  },
};
