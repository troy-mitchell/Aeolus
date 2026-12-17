import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { home, type Config } from "../../../core/config.ts";
import {
  forGroup,
  unknown,
  window,
  type Quota,
  type QuotaGroup,
} from "../../../contracts/quota.ts";
import { launch } from "./profile.ts";
import { probeEnv } from "../probe.ts";

const usage = promisify(execFile);
const families = [
  { id: "gemini", name: "Gemini", title: "gemini models" },
  { id: "3p", name: "Claude / GPT", title: "claude and gpt models" },
] as const;
const periods = [
  ["5h", 300],
  ["weekly", 10080],
] as const;

export function quotaGroup(model?: string) {
  if (/^gemini(?:-|$)/i.test(model ?? "")) return "gemini";
  if (/^(?:claude|gpt)(?:-|$)/i.test(model ?? "")) return "3p";
  if (model) return "unknown";
}

// The display labels can be localized. Prefer the native bucket IDs and
// never combine two groups just because they use the same time window.
function family(row: any) {
  if (!Array.isArray(row?.buckets)) return;
  const tags = new Set<string>();
  for (const b of row.buckets) {
    const prefix = typeof b?.id === "string" && /^(gemini|3p)-/.exec(b.id)?.[1];
    if (prefix) tags.add(prefix);
  }
  const label =
    typeof row.name === "string" ? row.name.trim().toLowerCase() : "";
  const match = families.find((f) => f.title === label);
  if (match) tags.add(match.id);
  return tags.size === 1 ? [...tags][0] : undefined;
}
function capacity(
  rows: any[],
  info: (typeof families)[number],
  checkedAt: number,
): QuotaGroup {
  const { id, name } = info;
  const q: QuotaGroup = { id, name, state: "unknown", checkedAt, windows: [] };
  const candidates = rows.filter((row) => family(row) === id);
  if (candidates.length !== 1) return q;
  const buckets: any[] = candidates[0].buckets;
  let complete = 0;
  for (const [period, minutes] of periods) {
    const found = buckets.filter((b) => b?.window === period);
    if (found.length !== 1) continue;
    const b = found[0];
    if (b.id !== undefined && b.id !== id + "-" + period) continue;
    const remaining = b.remaining_fraction;
    if (typeof remaining !== "number" || !(remaining >= 0 && remaining <= 1))
      continue;
    // An unused window has a Unix epoch sentinel, not an overdue reset.
    const reset =
      b.reset_time === undefined
        ? 0
        : typeof b.reset_time === "string" &&
            /^\d{4}-\d\d-\d\dT/.test(b.reset_time)
          ? Math.floor(Date.parse(b.reset_time) / 1000)
          : NaN;
    if (
      !Number.isSafeInteger(reset) ||
      reset < 0 ||
      (reset > 0 && reset * 1000 <= checkedAt)
    )
      continue;
    const percent = 100 - remaining * 100;
    q.windows.push(
      ...window(
        remaining > 0 ? Math.min(percent, 99.99999999999999) : 100,
        reset,
        minutes,
      ),
    );
    if (remaining === 0) q.state = "exhausted";
    complete++;
  }
  if (complete === periods.length && q.state !== "exhausted")
    q.state = "available";
  return q;
}

export function agyUsage(data: any, model?: string): Quota {
  const q = unknown();
  const rows = data?.command?.data?.groups;
  if (
    data?.status !== "SUCCESS" ||
    data.command?.name !== "usage" ||
    (data.num_turns !== undefined && data.num_turns !== 0) ||
    !Array.isArray(rows)
  )
    return q;
  const groups = families.map((f) => capacity(rows, f, q.checkedAt));
  // Without a pin the native default can change. One family cannot
  // authorize a transfer to the other or establish its exhaustion.
  if (groups.every((g) => g.state === groups[0].state))
    q.state = groups[0].state;
  return forGroup({ ...q, groups }, quotaGroup(model));
}

export async function readAgy(
  cfg: Config,
  timeout = 15000,
  signal?: AbortSignal,
): Promise<Quota> {
  if (signal?.aborted) return unknown();
  try {
    const { bin, args } = launch(["usage", "--json"], true);
    const { stdout } = await usage(bin, args, {
      cwd: home,
      env: probeEnv(cfg),
      timeout,
      signal,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
      encoding: "utf8",
    });
    // Keep the cached account sample independent of the configured default.
    return agyUsage(JSON.parse(stdout));
  } catch (e) {
    if (["ENOENT", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? ""))
      return { ...unknown(), setupRequired: true };
    // Never expose native error output, credentials or account metadata.
    return unknown();
  }
}
