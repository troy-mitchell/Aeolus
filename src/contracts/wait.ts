import { duration } from "./supervision.ts";

// Only enumerated public descriptions cross the activity boundary.
export const waitReasons = [
  "Gerrit patchset",
  "Code review",
  "Build",
  "CI checks",
  "Test results",
  "Device response",
  "Deployment",
  "Service readiness",
  "Scheduled event",
  "External event",
] as const;
export function waitDuration(value: unknown, interval: unknown) {
  const ms = duration(value, 10000);
  return {
    ms,
    intervalMs:
      interval === undefined ? undefined : duration(interval, 1000, ms),
  };
}
export type ArchitectWait = {
  attempt: string;
  reason: (typeof waitReasons)[number];
  since: number;
  deadline: number;
  intervalMs?: number;
  notice?: string;
};
