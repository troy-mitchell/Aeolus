import type { ArchitectModule } from "../../../contracts/architect.ts";
import { sessions } from "./sessions.ts";
import { codex } from "./adapter.ts";
import { readCodex } from "./quota.ts";
export default {
  ...codex,
  sessions,
  concurrentQuota: true,
  readQuota: (cfg, signal) => readCodex(cfg, undefined, signal),
} satisfies ArchitectModule;
