import type { ArchitectModule } from "../../../contracts/architect.ts";
import { sessions } from "./sessions.ts";
import { claude } from "./adapter.ts";
import { readClaude } from "./quota.ts";
export default {
  ...claude,
  sessions,
  readQuota: (cfg, signal) => readClaude(cfg, undefined, signal),
} satisfies ArchitectModule;
