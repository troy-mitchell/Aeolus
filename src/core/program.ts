import { spawn } from "node:child_process";

// Keep automatic background work outside project environments. Kill the
// whole program group, including helpers retaining an inherited pipe.
export function runBounded(
  file: string,
  args: string[],
  dir: string,
  input: string,
  timeout: number,
  signal: AbortSignal,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: Buffer }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error("Stopped"));
    const child = spawn(file, args, {
      cwd: dir,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
      env,
    });
    let size = 0;
    const chunks: Buffer[] = [];
    let done = false;
    const timer = setTimeout(() => finish(null), timeout);
    const abort = () => finish(null);
    function finish(code: number | null) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      // A grandchild can inherit stdout and outlive the program.
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
      child.stdin.destroy();
      child.stdout.destroy();
      if (code !== null)
        return resolve({ code, stdout: Buffer.concat(chunks) });
      reject(Error("Local program unavailable"));
    }
    signal.addEventListener("abort", abort, { once: true });
    child.stdin.on("error", () => {});
    child.stdout.on("error", abort);
    child.once("error", abort);
    child.once("close", (code) => finish(code));
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) return abort();
      chunks.push(chunk);
    });
    child.stdin.end(input);
  });
}

// These are user-installed programs. Give them a bounded, content-free
// request, never a shell command or the daemon's inherited secrets.
export async function runJsonProgram(
  file: string,
  dir: string,
  input: unknown,
  timeout: number,
  signal: AbortSignal,
): Promise<unknown> {
  const { PATH, HOME, LANG, TZ, XDG_CONFIG_HOME } = process.env;
  const { code, stdout } = await runBounded(
    file,
    [],
    dir,
    JSON.stringify(input) + "\n",
    timeout,
    signal,
    { PATH, HOME, LANG, TZ, XDG_CONFIG_HOME },
  );
  if (code === 0)
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(stdout),
      );
    } catch {}
  throw Error("Local program unavailable");
}
