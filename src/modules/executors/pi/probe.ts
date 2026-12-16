import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runBounded } from "../../../core/program.ts";
import { observation } from "./routing.ts";

// Mount only one disposable settings file. Keep native model registration
// and auth refresh in the alias profile, even during concurrent real jobs.
export async function probe(
  dir: string,
  selected: string,
  timeout: number,
  signal: AbortSignal,
  launch = runBounded,
) {
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-pi-check-"));
  const settings = join(cwd, "settings.json");
  const evidence = join(cwd, "observation");
  try {
    writeFileSync(
      settings,
      JSON.stringify({
        retry: { enabled: false, provider: { maxRetries: 0 } },
        defaultThinkingLevel: "off",
      }),
      { mode: 0o600 },
    );
    const args = [
      "--die-with-parent",
      "--dev-bind",
      "/",
      "/",
      "--ro-bind",
      settings,
      join(dir, "settings.json"),
      "--",
      "pi",
      "--agent-dir",
      dir,
      "--model",
      selected,
      "--no-session",
      "--offline",
      "--no-tools",
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
      "--no-prompt-templates",
      "--no-mcp",
      "--no-approve",
      "--extension",
      fileURLToPath(new URL("./routing.ts", import.meta.url)),
      "--aeolus-target",
      selected,
      "--aeolus-observation",
      evidence,
      "--aeolus-check",
      "once",
      "--system-prompt",
      "Reply OK.",
      "--print",
    ];
    const { PATH, LANG, TZ } = process.env;
    const { code, stdout } = await launch(
      "/usr/bin/bwrap",
      args,
      cwd,
      "OK",
      timeout,
      signal,
      { PATH, LANG, TZ, HOME: cwd },
    );
    const result = observation(evidence);
    if (result?.kind === "success")
      return code === 0 && stdout.toString().trim() ? result : undefined;
    return code !== 0 ? result : undefined;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
