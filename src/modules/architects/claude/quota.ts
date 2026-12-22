import { probe } from "../probe.ts";
import type { Config } from "../../../core/config.ts";
import {
  accountScope,
  unknown,
  window,
  type Quota,
} from "../../../contracts/quota.ts";
const control = (id: string, subtype: string) =>
  JSON.stringify({
    type: "control_request",
    request_id: id,
    request: { subtype },
  }) + "\n";

export function readClaude(cfg: Config, timeout = 15000, signal?: AbortSignal) {
  let ready = false;
  return probe(
    cfg,
    "claude",
    [
      "-p",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--no-session-persistence",
      // A control-only startup can run personal SessionStart hooks.
      "--safe-mode",
      "--restricted",
      "--tools",
      "",
      "--disable-slash-commands",
      "--strict-mcp-config",
    ],
    timeout,
    control("init", "initialize"),
    (e) => {
      const response = e?.response;
      if (
        e?.type !== "control_response" ||
        response?.request_id !== (ready ? "quota" : "init")
      )
        return;
      if (response.subtype !== "success")
        return [401, 403].includes(response.error?.code)
          ? { ...unknown(), setupRequired: true }
          : unknown();
      if (ready) return claudeUsage(response.response);
      ready = true;
      return control("quota", "get_usage");
    },
    signal,
  );
}
export function claudeQuota(info: any, model?: string): Quota {
  const q = unknown();
  if (info?.account_id) q.accountScope = accountScope(info.account_id);
  const mins =
    info?.rateLimitType === "five_hour"
      ? 300
      : info?.rateLimitType === "seven_day"
        ? 10080
        : undefined;
  if (
    info?.status === "rejected" &&
    (info.errorCode === "credits_required" || mins)
  )
    q.state = "exhausted";
  if (info?.status === "allowed" || info?.status === "allowed_warning")
    q.state = "available";
  for (const [key, minutes] of periods) {
    const item =
      info?.unifiedWindows?.[key] ?? (minutes === mins ? info : undefined);
    const limited =
      item?.status === "rejected" ||
      (minutes === mins && info?.status === "rejected");
    const [row] = window(
      fraction(item?.utilization),
      reset(item?.resetsAt ?? (minutes === mins ? info?.resetsAt : undefined)),
      minutes,
    );
    if (limited) {
      q.state = "exhausted";
      q.windows.push({ ...row, minutes, limited: true });
    } else if (row) q.windows.push(row);
  }
  if (
    info?.status === "rejected" &&
    info.errorCode === "credits_required" &&
    !mins &&
    !periods.some(([key]) => info.unifiedWindows?.[key]?.status === "rejected")
  ) {
    q.creditLimit = {
      model: model || "native default",
      checkedAt: q.checkedAt,
      resetsAt: window(undefined, reset(info.resetsAt), undefined)[0]?.resetsAt,
    };
    return q;
  }
  if (!mins && !q.windows.length)
    q.windows = window(
      fraction(info?.utilization),
      reset(info?.resetsAt),
      undefined,
    );
  return q;
}

const periods = [
  ["five_hour", 300],
  ["seven_day", 10080],
] as const;
function reset(value: unknown) {
  return typeof value === "string"
    ? Math.floor(Date.parse(value) / 1000)
    : value;
}
function fraction(value: unknown) {
  // Rounding here can turn a usable sibling into a 100% refusal or
  // manufacture an unexplained zero before reset.
  return typeof value === "number" ? value * 100 : undefined;
}

// Control responses use percentages. Streamed events use fractions.
export function claudeUsage(data: any): Quota {
  const q = unknown();
  if (data?.account_id) q.accountScope = accountScope(data.account_id);
  if (data?.rate_limits_available !== true) return q;
  const extra = data.rate_limits?.extra_usage;
  const state =
    extra?.is_enabled === false || extra?.user_disabled === true
      ? "disabled"
      : extra?.spend_limit_reached === true
        ? "limit_reached"
        : extra?.credits_can_pay === "no"
          ? "unavailable"
          : extra?.is_enabled === true && extra?.credits_can_pay === "yes"
            ? "available"
            : undefined;
  if (state) q.usageCredits = { state, checkedAt: q.checkedAt };
  for (const [key, minutes] of periods) {
    const item = data.rate_limits?.[key];
    q.windows.push(
      ...window(item?.utilization, reset(item?.resets_at), minutes),
    );
  }
  if (q.windows.some((w) => w.usedPercent === 100)) q.state = "exhausted";
  else if (
    q.windows.length === 2 &&
    q.windows.every((w) => w.usedPercent !== undefined)
  )
    q.state = "available";
  return q;
}
