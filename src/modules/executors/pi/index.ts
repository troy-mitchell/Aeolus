import { installed } from "../../../core/commands.ts";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { entry } from "../../../core/runtime.ts";
import { projectArgs, withServers } from "./profile.ts";
import { observation } from "./routing.ts";
import { binary, identity } from "./binary.ts";
import { erase, revision } from "./session.ts";
import { probe } from "./probe.ts";
import { verificationLevels } from "./evidence.ts";
import type {
  ExecutorModule,
  ExecutorTarget,
} from "../../../contracts/executor.ts";

function directory(home: string, alias: string) {
  return join(home, "executors", "pi", alias);
}

const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const verification = `Stay within the assigned scope. For code or test changes, implement and run tests for the acceptance criteria. For verification only, make no source or test edits.
For regressions, show the check fail before the fix and pass after it when safe. Never undo other work to reproduce a failure. Never weaken assertions or skip checks to obtain a pass.
Stop at the agreed deliverable. Return unexpected dependencies for architect review. Start with focused checks for affected behavior. Expand for integration risks and all user, assignment and project requirements. Reuse valid evidence for unchanged inputs. Limit fault injection to the assigned risks. Confirm restoration before running the next check. Plan cleanup even on interruption. Check restored contents. Old timestamps can leave a faulty binary in use. For compiled mutations, rebuild the affected targets and verify the restored sources were recompiled before retesting. Reserve full regression for final acceptance unless required earlier.
For aeolus_check include evidence with the verification level, configuration and environment identity including toolchain, target and any remote source digest. ${verificationLevels} Omit secrets. Use compareOnly to find a prior result before repeating a check. Confirm unchanged external inputs and original counts, failures and skips. Fill gaps and always run explicitly required checks.
Report the commands run, actual results, failures, skips and evidence gaps. Identify the revision, local edits, configuration and test counts. Distinguish build success from execution, existing failures from regressions and expected negative results from unrelated errors. Zero selected tests cannot demonstrate a pass.
Run the actual foreground verification command with aeolus_check. For SSH use host and command separately. Submission is not proof of startup. Never use nohup, shell detachment, marker polling or sleep loops to monitor work. Let it return on completion. Use background only with independent work. When ready to wait, call aeolus_check once without arguments. Never detach its shell or poll. Inspect output with aeolus_log, including counts, failures and skips.
Before building or retrying, check scope and free space on the actual output filesystem, including remote hosts. Allow for automatic backups and concurrent writers. Reuse compatible builds. After a storage failure, preserve evidence, reject incomplete results and recheck space before retrying. Avoid checkout copies, duplicate build trees and unbounded logs. Use $AEOLUS_SCRATCH when set for disposable local files only. It expires after this attempt. Never put source changes, reusable caches or required evidence there. Restore fault injections, release only your authorized disposable files after all users finish and report retained resources with the reason.
Batch independent read-only calls in one turn when practical. Wait for prerequisites before dependent calls. Keep each response small enough to finish. Split large edits into checkable steps and reserve room for a concise report of completed and remaining work.
Scope searches to named source directories, including over SSH. Avoid parent traversal and virtual filesystems. Recursive searches have a short timeout. Check for surviving remote work before retrying. Reuse compatible incremental builds. Prefer foreground commands that return on completion with an appropriate timeout, bounded logs and the real exit status. For necessary background work, wait on a job handle or completion event. If SSH disconnects, inspect the remote supervisor and actual effects before retrying. Avoid fixed sleeps and repeated model turns to poll. Preserve timing required by tests. On timeout or disconnect check for surviving work before retrying.`;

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
      verification +
        (workspacePeers
          ? `\nOther active conversations in the source workspace at launch: ${workspacePeers}. Check for concurrent edits and preserve unrelated changes.`
          : ""),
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
