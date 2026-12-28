import type { ExecutorModule } from "../../../contracts/executor.ts";
import { installed } from "../../../core/commands.ts";
import { entry, nodeCommand } from "../../../core/runtime.ts";
import { observation } from "../observation.ts";
import {
  effortLevels,
  fingerprint,
  nativeHome,
  usable,
  validateModel,
} from "./profile.ts";
import { probe } from "./probe.ts";
import { erase, sessionDirectory } from "./session.ts";

export const codex: ExecutorModule = {
  id: "codex",
  resumable: true,
  workProfile: true,
  activity: true,
  effortLevels,
  validateModel,
  observe: observation,
  validate(options) {
    nativeHome(options, "alias", "/");
    if (Object.keys(options).some((k) => !["adapter", "home"].includes(k)))
      throw Error("Configure Codex in the config.toml of its home");
  },
  localIssue(alias, options, state) {
    if (!installed("codex")) return "missing";
    try {
      if (usable(nativeHome(options, alias, state))) return;
    } catch {
      // Unreadable settings and files that others can change.
    }
    return "profile";
  },
  repair: (alias) => "aeolus codex login " + alias,
  fingerprint(alias, state, _target, options) {
    return fingerprint(nativeHome(options, alias, state));
  },
  probe(alias, state, target, timeout, signal, options) {
    return probe(nativeHome(options, alias, state), target, timeout, signal);
  },
  // Load the native account client only for a daemon that shows usage.
  readUsage: async (...args) => (await import("./quota.ts")).readUsage(...args),
  forget: erase,
  launch(options, run, state, work, observationFile, activityFile, peers) {
    const alias = run.executor!;
    const session = run.executorSession!;
    // Every process on this machine can read arguments. Pass names of files
    // and leave the task, its instructions and MCP settings out.
    const values = {
      home: nativeHome(options, alias, state),
      directory: sessionDirectory(alias, state, session),
      session,
      model: run.executorTarget?.modelId,
      effort: run.executorTarget?.effort,
      instructions: work?.instructionsFile,
      skills: work?.skills,
      mcp: work?.mcp,
      peers: peers ? String(peers) : undefined,
      observation: observationFile,
      activity: activityFile,
    };
    return {
      command: nodeCommand,
      args: [
        entry(import.meta.url, "./runner.ts"),
        ...(run.executorResume ? ["--resume"] : []),
        ...Object.entries(values).flatMap(([name, value]) =>
          value === undefined ? [] : ["--" + name, value],
        ),
      ],
      ...(observationFile && { observed: true }),
    };
  },
};
