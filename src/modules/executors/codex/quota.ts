import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecutorModule } from "../../../contracts/executor.ts";
import type { Quota } from "../../../contracts/quota.ts";
import { codexQuota } from "../../architects/codex/quota.ts";
import {
  initialize,
  initialized,
  request,
} from "../../architects/codex/protocol.ts";
import { query } from "../../architects/probe.ts";
import { homeExists, nativeHome, prepareHome, signedIn } from "./profile.ts";

const timeout = 15000;

/** Read the windows of a ChatGPT subscription. An API login has none. */
export const readUsage: NonNullable<ExecutorModule["readUsage"]> = async (
  alias,
  options,
  state,
  cfg,
  signal,
) => {
  const home = nativeHome(options, alias, state);
  if (!homeExists(home) || !signedIn(home)) return [];
  const dir = mkdtempSync(join(tmpdir(), "aeolus-codex-usage-"));
  try {
    prepareHome(home, dir);
    const answer = await query<{ windows?: Quota["windows"] }>(
      cfg,
      "codex",
      ["app-server", "--listen", "stdio://"],
      timeout,
      initialize(),
      ({ id, method, result }) => {
        if (method) return;
        if (!result) return {};
        if (id === "init")
          return (
            initialized() +
            request("account", "account/read", { refreshToken: false })
          );
        if (id === "quota") return { windows: codexQuota(result).windows };
        return result.account?.type === "chatgpt"
          ? request("quota", "account/rateLimits/read", {})
          : { windows: [] };
      },
      signal,
      undefined,
      { CODEX_HOME: dir, CODEX_SQLITE_HOME: undefined },
    );
    if (!answer?.windows) throw Error("Codex did not report its usage");
    return answer.windows;
  } finally {
    // The client was only just killed and can still leave a file behind.
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
};
