// Formats shared by the delegate tool, the delegation policy and the
// supervisor. Times are Unix milliseconds and durations are milliseconds.
export const minute = 60_000;
export const maxDuration = 7 * 24 * 60 * minute;
export const defaults = { idleMs: 60 * minute, deferralLimit: 3 } as const;

// Captured from delegation.yaml with the rest of the policy.
export type Policy = { idleMs: number; deferralLimit: number };

// A validated inspection result. Models propose; the daemon decides.
export type Decision =
  | { decision: "continue"; reason?: string }
  | { decision: "defer"; at: number; reason: string }
  | { decision: "investigate_stop"; reason: string }
  | { decision: "needs_user"; question: string; reason?: string };

const units = { s: 1000, m: minute, h: 60 * minute, d: 24 * 60 * minute };

// A positive whole number followed by exactly one unit.
export function duration(value: unknown, min: number, max = maxDuration) {
  if (typeof value !== "string") throw Error("Expected a duration such as 60m");
  const match = /^([1-9][0-9]{0,6})([smhd])$/.exec(value);
  if (!match) throw Error("Invalid duration " + JSON.stringify(value));
  const ms = Number(match[1]) * units[match[2] as keyof typeof units];
  if (ms < min || ms > max)
    throw Error("Duration out of range: " + JSON.stringify(value));
  return ms;
}

// An architect can never inspect itself. This deadline only notifies a user.
export function architectIdle(value?: unknown) {
  if (value === undefined) return 10 * minute;
  try {
    return duration(value, 10_000);
  } catch (error) {
    throw Error("architect.idleTimeout: " + (error as Error).message);
  }
}

// An explicit UTC timestamp. Local time or offsets are ambiguous here.
export function instant(value: unknown, now: number) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
  )
    throw Error("Expected YYYY-MM-DDTHH:MM:SSZ");
  const at = Date.parse(value);
  if (
    !Number.isSafeInteger(at) ||
    new Date(at).toISOString() !== value.replace("Z", ".000Z")
  )
    throw Error("Invalid timestamp");
  if (at < now + minute || at > now + maxDuration)
    throw Error("Check time out of range");
  return at;
}

// The optional `supervision` section of delegation.yaml.
export function supervisionPolicy(value: unknown): Policy {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("supervision must be a mapping");
  const { idleTimeout, deferralLimit, ...rest } = value as Record<
    string,
    unknown
  >;
  const unknown = Object.keys(rest)[0];
  if (unknown) throw Error("Unknown supervision field " + unknown);
  if (
    deferralLimit !== undefined &&
    (!Number.isSafeInteger(deferralLimit) ||
      (deferralLimit as number) < 1 ||
      (deferralLimit as number) > 20)
  )
    throw Error("supervision.deferralLimit must be an integer from 1 to 20");
  let idleMs: number = defaults.idleMs;
  if (idleTimeout !== undefined)
    try {
      idleMs = duration(idleTimeout, 10_000);
    } catch (e) {
      throw Error("supervision.idleTimeout: " + (e as Error).message);
    }
  return {
    idleMs,
    deferralLimit:
      (deferralLimit as number | undefined) ?? defaults.deferralLimit,
  };
}

// What is known about a delegated child that stopped without a report.
// Built by the dispatcher when the attempt settles and read by recovery.
export type Interruption = {
  cause:
    | "exit"
    | "timeout"
    | "output_limit"
    | "interrupted"
    | "launch_failed"
    | "confirmed_stopped";
  // How the stop was established: a worker receipt or the user's check.
  established: "receipt" | "user" | "not_started";
  // Set only by a conversation switch before the first launch.
  withdrawn?: true;
  error: string;
  // Tool operations from executor activity, when it was reported.
  operations?: { completed: number; failed: number; interrupted: number };
  // The end of any partial report. Untrusted.
  report?: string;
  // Delivery or activity evidence is incomplete.
  unknownEffects: boolean;
  // A review decision, never permission to replay a write.
  recovery?: {
    action: "review" | "narrow" | "take_over";
    change?: "changed" | "unchanged" | "unknown";
  };
  // The native session the executor reported, if any.
  session?: string;
  workspace: string;
  attempt?: string;
  generation?: string;
  native?: string;
  // The parent may continue the same native session for the remaining work.
  eligible: boolean;
};
