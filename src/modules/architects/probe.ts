import { spawn } from "node:child_process";
import { home, type Config } from "../../core/config.ts";
import { unknown, type Quota } from "../../contracts/quota.ts";

export function probeEnv(cfg: Config) {
  const env = { ...process.env };
  for (const name of cfg.models?.secretNames ?? []) delete env[name];
  return env;
}

export function probe(
  cfg: Config,
  adapter: string,
  args: string[],
  timeout: number,
  initial: string,
  receive: (event: any) => string | Quota | undefined,
  signal?: AbortSignal,
  settings?: NodeJS.ProcessEnv,
): Promise<Quota> {
  return query<Quota>(
    cfg,
    adapter,
    args,
    timeout,
    initial,
    receive,
    signal,
    () => ({ ...unknown(), setupRequired: true }),
    settings,
  ).then((value) => value ?? unknown());
}

export function query<T extends object>(
  cfg: Config,
  adapter: string,
  args: string[],
  timeout: number,
  initial: string,
  receive: (event: any) => string | T | undefined,
  signal?: AbortSignal,
  setupError?: () => T,
  settings?: NodeJS.ProcessEnv,
): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const env = { ...probeEnv(cfg), ...settings };
    const child = spawn(adapter, args, {
      cwd: home,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
    });
    let raw = "",
      settled = false;
    const timer = setTimeout(() => finish(undefined), timeout);
    function finish(value: T | undefined) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", unavailable);
      child.stdin.destroy();
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      resolve(value);
    }
    const unavailable = () => finish(undefined);
    signal?.addEventListener("abort", unavailable, { once: true });
    child
      .on("error", (e: NodeJS.ErrnoException) =>
        finish(
          ["ENOENT", "EACCES"].includes(e.code ?? "")
            ? setupError?.()
            : undefined,
        ),
      )
      .on("close", unavailable);
    child.stdin.on("error", unavailable);
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) return unavailable();
      let i;
      while (!settled && (i = raw.indexOf("\n")) >= 0) {
        const line = raw.slice(0, i);
        raw = raw.slice(i + 1);
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        const next = receive(e);
        if (typeof next === "string") child.stdin.write(next);
        else if (next) finish(next);
      }
    });
    child.stdin.write(initial);
  });
}
