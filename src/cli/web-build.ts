import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { sourceRoot } from "../core/runtime.ts";
import { clientIssue } from "../core/web-client.ts";

/** One short sentence for the user, followed by the last lines of output. */
export class WebBuildError extends Error {}

const attempts = 3;
const tailLines = 20;
// scripts/build-web.sh reports sources that changed while it read them.
const sourcesChanged = 75;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Bring web/ in line with the sources of a checkout. Only the command line
 * calls this, before it starts a daemon. A failure keeps the earlier build.
 * There is no time limit, because a first build downloads its dependencies.
 */
export async function buildWebClient(
  root = sourceRoot,
): Promise<"current" | "built"> {
  if (!clientIssue(root)) return "current";
  let built = false;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const result = await runScript(root);
    built ||= result.built;
    // A change right after the build needs another one as well.
    if (result.status === 0 && !clientIssue(root))
      return built ? "built" : "current";
    if (result.status !== 0 && result.status !== sourcesChanged)
      throw new WebBuildError(
        [result.reason, ...result.output].join("\n").trim(),
      );
  }
  throw new WebBuildError(
    `The sources of the browser client changed during each of ${attempts} builds. Try again when they are complete.`,
  );
}

async function runScript(root: string) {
  let received: NodeJS.Signals | undefined;
  let group: number | undefined;
  // The build has its own process group. Pass on what would stop this process
  // and leave only after the script has cleaned up.
  const forward = (signal: NodeJS.Signals) => {
    received = signal;
    signalGroup(group, signal);
  };
  for (const signal of signals) process.on(signal, forward);
  try {
    const child = spawn(join(root, "scripts/build-web.sh"), ["--if-needed"], {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      // A service can start Node by its path and lack the directory.
      env: {
        ...process.env,
        PATH: [process.env.PATH, dirname(process.execPath)]
          .filter(Boolean)
          .join(":"),
      },
    });
    group = child.pid;
    let built = false;
    const output: string[] = [];
    const steps = createInterface({ input: child.stdout });
    steps.on("line", (line) => {
      built ||= line.startsWith("Built ");
      // Standard output belongs to the command that needs the build.
      process.stderr.write(line + "\n");
    });
    const tools = createInterface({ input: child.stderr });
    tools.on("line", (line) => {
      const text = stripVTControlCharacters(line).trimEnd();
      if (text) output.push(text);
      if (output.length > tailLines) output.shift();
    });
    const drained = Promise.all([once(steps, "close"), once(tools, "close")]);
    const [status, signal] = await once(child, "exit").catch((error) => {
      throw new WebBuildError(
        `Cannot run scripts/build-web.sh: ${error.code ?? error.message}`,
      );
    });
    // A process that a tool left behind can keep the pipes open.
    await Promise.race([drained, wait(500, undefined, { ref: false })]);
    child.stdout.destroy();
    child.stderr.destroy();
    if (received) {
      signalGroup(group, "SIGKILL");
      for (const name of signals) process.off(name, forward);
      // End like a process without this handler, unless the caller has one.
      process.kill(process.pid, received);
      throw new WebBuildError("The build of the browser client was stopped");
    }
    const reason = signal
      ? `The build of the browser client was stopped by ${signal}`
      : (output.pop() ?? "The browser client could not be built");
    return { status, built, reason, output };
  } finally {
    for (const signal of signals) process.off(signal, forward);
  }
}

function signalGroup(group: number | undefined, signal: NodeJS.Signals) {
  if (!group) return;
  try {
    process.kill(-group, signal);
  } catch {
    // Every process in it has ended.
  }
}
