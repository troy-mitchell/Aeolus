import { probe } from "../probe.ts";
import type { Config } from "../../../core/config.ts";
import {
  accountScope,
  unknown,
  window,
  type Quota,
} from "../../../contracts/quota.ts";
import { codexEnv, codexHome } from "./profile.ts";
import { initialize, initialized } from "./protocol.ts";
export function readCodex(cfg: Config, timeout = 15000, signal?: AbortSignal) {
  let ready = false;
  return probe(
    cfg,
    "codex",
    ["app-server", "--listen", "stdio://"],
    timeout,
    initialize(),
    (e) => {
      if (e?.method) return;
      if (
        e?.id === (ready ? "quota" : "init") &&
        [401, 403, -32601, -32602].includes(e.error?.code)
      )
        return { ...unknown(), setupRequired: true };
      if (!ready && e?.id === "init") {
        if (!e.result) return unknown();
        ready = true;
        return (
          initialized() +
          JSON.stringify({ id: "quota", method: "account/rateLimits/read" }) +
          "\n"
        );
      }
      if (ready && e?.id === "quota") return codexQuota(e.result);
    },
    signal,
    codexEnv(codexHome(cfg)),
  );
}
export function codexQuota(data: any): Quota {
  const bucket = data?.rateLimitsByLimitId?.codex ?? data?.rateLimits;
  const windows = [bucket?.primary, bucket?.secondary].flatMap((w) =>
    window(w?.usedPercent, w?.resetsAt, w?.windowDurationMins),
  );
  const allowed = data?.ordinaryUsageAllowed;
  // A reset timestamp or rounded percentage cannot prove that access has returned.
  const blocked =
    allowed === false ||
    bucket?.spendControlReached === true ||
    [
      "rate_limit_reached",
      "workspace_owner_credits_depleted",
      "workspace_member_credits_depleted",
      "workspace_owner_usage_limit_reached",
      "workspace_member_usage_limit_reached",
    ].includes(bucket?.rateLimitReachedType);
  return {
    ...(data?.accountId ? { accountScope: accountScope(data.accountId) } : {}),
    state: blocked ? "exhausted" : allowed === true ? "available" : "unknown",
    checkedAt: Date.now(),
    windows,
  };
}
