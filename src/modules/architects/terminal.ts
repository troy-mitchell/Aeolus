import { execFile } from "node:child_process";
import { readlinkSync, statSync } from "node:fs";
import { promisify } from "node:util";
import {
  SessionOccupied,
  type Activity,
  type SessionScope,
} from "../../contracts/session.ts";
import { home, type Config } from "../../core/config.ts";

export function lookupEnv(cfg: Config) {
  const env = { ...process.env };
  for (const name of cfg.models?.secretNames ?? []) delete env[name];
  return env;
}

// Treat the PID as a hint. Never show a terminal for a foreign process
// or a client which has moved to another project.
export function terminal(pid: number | undefined, cwd: string) {
  if (!pid || !Number.isSafeInteger(pid) || pid < 1) return;
  const proc = "/proc/" + pid;
  try {
    if (
      statSync(proc).uid !== process.getuid!() ||
      readlinkSync(proc + "/cwd") !== cwd
    )
      return;
    const tty = readlinkSync(proc + "/fd/0");
    if (/^\/dev\/(?:pts\/\d+|tty\d+)$/.test(tty)) return tty;
  } catch {
    // Exiting clients and restricted procfs can leave no usable TTY.
  }
}

// One optional, bounded query per search. Ask only for the identified
// terminals and keep the TTY when different panes share the same device.
export async function locatePanes(
  sessions: { activity?: Activity }[],
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const ttys = new Set(
    sessions.flatMap(({ activity }) =>
      activity?.terminal ? [activity.terminal] : [],
    ),
  );
  if (!ttys.size) return;
  try {
    const { stdout } = await promisify(execFile)(
      "tmux",
      [
        "-N",
        "list-panes",
        "-a",
        "-f",
        "#{m/r:^(" + [...ttys].join("|") + ")$,#{pane_tty}}",
        "-F",
        "#{pane_tty}\t#{session_name}:#{window_index}.#{pane_index}",
      ],
      {
        cwd: home,
        env,
        signal,
        timeout: 750,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024,
      },
    );
    const panes = new Map<string, string>();
    for (const line of stdout.split("\n")) {
      const [tty, pane] = line.split("\t");
      if (
        ttys.has(tty) &&
        pane &&
        /^[^\p{Cc}\p{Cf}]{1,80}:\d+\.\d+$/u.test(pane)
      )
        panes.set(tty, panes.has(tty) ? tty : pane);
    }
    for (const { activity } of sessions)
      if (activity?.terminal)
        activity.terminal = panes.get(activity.terminal) ?? activity.terminal;
  } catch {
    // The client may be running outside tmux or on another socket.
    signal.throwIfAborted();
  }
}

// A client may have moved since discovery. Never tell the user to close
// the old terminal when rechecking a specific native identity.
export async function rejectOccupied(
  scope: SessionScope,
  env: NodeJS.ProcessEnv,
  status: Activity["status"],
  pid?: number,
): Promise<never> {
  const activity = { status, terminal: terminal(pid, scope.cwd) };
  await locatePanes([{ activity }], env, scope.signal);
  throw new SessionOccupied(activity);
}
