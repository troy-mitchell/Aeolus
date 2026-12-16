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
