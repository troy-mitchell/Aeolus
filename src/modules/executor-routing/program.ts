import { runBounded } from "../../core/program.ts";

// These are user-installed programs. Give them a bounded, content-free
// request, never a shell command or the daemon's inherited secrets.
export async function program(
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
