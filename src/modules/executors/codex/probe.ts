import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBounded } from "../../../core/program.ts";
import { entry, nodeCommand } from "../../../core/runtime.ts";
import type { ExecutorTarget } from "../../../contracts/executor.ts";
import { observation } from "../observation.ts";
import { providerVariables } from "./profile.ts";

// Ask the model for one word in an empty directory with a disposable home.
// The task stops at the first error, so that a check costs one request.
export async function probe(
  home: string,
  target: ExecutorTarget,
  timeout: number,
  signal: AbortSignal,
) {
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-codex-check-"));
  const evidence = join(cwd, "observation");
  try {
    const names = [
      ...["PATH", "LANG", "TZ", "SSL_CERT_FILE", "SSL_CERT_DIR"],
      ...["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap(
        (name) => [name, name.toLowerCase()],
      ),
      ...providerVariables(home),
    ];
    const env = Object.fromEntries(
      names.map((name) => [name, process.env[name]]),
    );
    const { code, stdout } = await runBounded(
      nodeCommand,
      [
        entry(import.meta.url, "./runner.ts"),
        "--check",
        "--home",
        home,
        "--directory",
        join(cwd, "home"),
        "--session",
        "check",
        "--model",
        target.modelId,
        "--observation",
        evidence,
      ],
      cwd,
      "OK",
      timeout,
      signal,
      { ...env, HOME: cwd },
    );
    const result = observation(evidence);
    if (result?.kind === "success")
      return code === 0 && stdout.toString().trim() ? result : undefined;
    return code !== 0 ? result : undefined;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
