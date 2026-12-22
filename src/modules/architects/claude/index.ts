import { localClient } from "../local.ts";
import { creditKey } from "../../../contracts/quota.ts";
import type { ArchitectModule } from "../../../contracts/architect.ts";
import { sessions } from "./sessions.ts";
import { claude } from "./adapter.ts";
import { readClaude } from "./quota.ts";
export default {
  ...claude,
  localIssue: localClient("claude"),
  sessions,
  creditKey,
  concurrentQuota: true,
  readQuota: (cfg, signal) => readClaude(cfg, undefined, signal),
} satisfies ArchitectModule;
