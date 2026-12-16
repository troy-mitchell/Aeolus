import { spawn } from "node:child_process";

// These are user-installed programs. Give them a bounded, content-free
// request, never a shell command or the daemon's inherited secrets.
export function program(
  file: string,
  dir: string,
  input: unknown,
  timeout: number,
  signal: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error("Stopped"));
    const { PATH, HOME, LANG, TZ, XDG_CONFIG_HOME } = process.env;
    const child = spawn(file, [], {
      cwd: dir,
      detached: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { PATH, HOME, LANG, TZ, XDG_CONFIG_HOME },
    });
    let size = 0;
    const chunks: Buffer[] = [];
    let done = false;
    const timer = setTimeout(() => finish(true), timeout);
    const abort = () => finish(true);
    function finish(failed: boolean) {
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
      if (!failed) {
        try {
          return resolve(
            JSON.parse(
              new TextDecoder("utf-8", { fatal: true }).decode(
                Buffer.concat(chunks),
              ),
            ),
          );
        } catch {}
      }
      reject(Error("Local program unavailable"));
    }
    signal.addEventListener("abort", abort, { once: true });
    child.stdin.on("error", () => {});
    child.stdout.on("error", abort);
    child.once("error", abort);
    child.once("close", (code) => finish(code !== 0));
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) return abort();
      chunks.push(chunk);
    });
    child.stdin.end(JSON.stringify(input) + "\n");
  });
}
