import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";

// A read-only root alone can work in a container that forbids mounting
// devpts or proc. Probe the fixture's prerequisites, never the client.
export function nativeSandboxSkip(
  probe = (args: string[]) =>
    spawnSync("/usr/bin/bwrap", args, { encoding: "utf8", timeout: 30000 }),
  installed = existsSync,
): string | false {
  if (!installed("/usr/bin/bwrap") || !installed("/usr/bin/node"))
    return "Native sandbox requires Bubblewrap and /usr/bin/node";
  const dir = mkdtempSync("/tmp/aeolus-sandbox-check-");
  try {
    const result = probe([
      "--unshare-all",
      "--share-net",
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--overlay-src",
      dir,
      "--tmp-overlay",
      dir,
      "--",
      "/usr/bin/node",
      "--version",
    ]);
    if (result.error) throw result.error;
    if (result.status === 0) return false;
    const reason = result.stderr.trim().split("\n")[0];
    if (
      !/^bwrap: .*?(mount|namespace|permission denied|operation not permitted|overlay)/i.test(
        reason,
      )
    )
      throw Error("Native sandbox probe failed: " + reason);
    return "Native sandbox unavailable: " + reason;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
