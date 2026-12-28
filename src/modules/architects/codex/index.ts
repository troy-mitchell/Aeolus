import { codexHome, codexLaunch } from "./profile.ts";
import { localClient } from "../local.ts";
import type { ArchitectModule } from "../../../contracts/architect.ts";
import { sessions } from "./sessions.ts";
import { codex } from "./adapter.ts";
import { readCodex } from "./quota.ts";
export default {
  ...codex,
  localIssue: localClient("codex", (cfg) =>
    codexLaunch([], undefined, codexHome(cfg)),
  ),
  home: codexHome,
  sessions,
  concurrentQuota: true,
  readQuota: (cfg, signal) => readCodex(cfg, undefined, signal),
} satisfies ArchitectModule;
