import type { ArchitectModule } from "../../../contracts/architect.ts";
import { agy } from "./adapter.ts";
import { profile } from "./profile.ts";
import { quotaGroup, readAgy } from "./quota.ts";

export default {
  ...agy,
  profile,
  quotaGroup,
  concurrentQuota: true,
  readQuota: (cfg, signal) => readAgy(cfg, undefined, signal),
} satisfies ArchitectModule;
