import { test } from "node:test";
import assert from "node:assert/strict";
import {
  abandon,
  arm,
  claim,
  current,
  decide,
  defaults,
  due,
  progress,
  unavailable,
} from "../src/modules/supervision/schedule.ts";
import {
  duration,
  instant,
  maxDuration,
  minute,
} from "../src/contracts/supervision.ts";

// 2030-01-01T00:00:00Z
const midnight = Date.UTC(2030, 0, 1);
const hour = 60 * minute;
const at = (h: number, m = 0, s = 0) =>
  midnight + h * hour + m * minute + s * 1000;

test("a silent child is inspected exactly at the idle threshold and not before", () => {
  const s = arm("a1", defaults, at(0));
  assert.equal(s.checkAt, at(1));
  assert.equal(due(s, at(0, 59, 59)), false);
  assert.equal(due(s, at(1)), true);
  claim(s, "i1", at(1), "d1");
  // Many ticks after the claim never produce a second inspection.
  for (let n = 1; n < 1000; n++) assert.equal(due(s, at(1) + n * 180), false);
});

test("story A: a seven-hour deferral survives restart and heartbeats and ends at 08:00", () => {
  const s = arm("a1", defaults, at(0));
  claim(s, "i1", at(1), "d1");
  assert(current(s, "i1"));
  decide(
    s,
    { decision: "defer", at: at(8), reason: "Sample due at 08:00 UTC" },
    at(1, 3),
  );
  assert.equal(s.checkAt, at(8));
  assert.equal(s.checkReason, "deferred");
  for (let t = at(1, 3); t < at(8); t += 7 * minute)
    assert.equal(due(s, t), false);
  // A restart reloads the stored record. The absolute deadline is unchanged.
  const reloaded = structuredClone(s);
  assert.equal(reloaded.checkAt, at(8));
  assert.equal(due(reloaded, at(8)), true);
  // A relative seven hours from 01:03 ends at 08:03, never later.
  const relative = arm("a2", defaults, at(0));
  claim(relative, "i", at(1), "d1");
  decide(
    relative,
    { decision: "defer", at: at(1, 3) + duration("7h", minute), reason: "r" },
    at(1, 3),
  );
  assert.equal(relative.checkAt, at(8, 3));
});

test("story A branches: progress at 05:00 retires the deferral and starts a new idle period", () => {
  const s = arm("a1", defaults, at(0));
  claim(s, "i1", at(1), "d1");
  decide(s, { decision: "defer", at: at(8), reason: "r" }, at(1));
  progress(s, at(5));
  assert.equal(s.checkAt, at(6));
  assert.equal(s.checkReason, "idle");
  assert.equal(s.deferrals, 0);
});

test("a stale inspection cannot apply after progress, a new deadline or a new claim", () => {
  const s = arm("a1", defaults, at(0));
  claim(s, "i1", at(1), "d1");
  progress(s, at(1, 1));
  assert.equal(current(s, "i1"), false);
  claim(s, "i2", at(2, 1), "d1");
  assert(current(s, "i2"));
  assert.equal(current(s, "i1"), false);
});

test("story B: a planned eight-hour check counts from the actual start and survives setup", () => {
  // Admitted two hours after staging. The plan counts from the start.
  const started = at(2);
  const s = arm("a1", defaults, started, duration("8h", minute));
  assert.equal(s.checkAt, at(10));
  assert.equal(s.checkReason, "planned");
  // Setup steps complete before the long wait begins.
  progress(s, at(2, 5));
  progress(s, at(2, 10));
  assert.equal(s.checkAt, at(10));
  assert.equal(due(s, at(9, 59)), false);
  // Progress near the end pushes the check later, never earlier.
  progress(s, at(9, 30));
  assert.equal(s.checkAt, at(10, 30));
  assert.equal(s.checkReason, "idle");
});

test("continue schedules one idle interval after the inspection, then repeated quiet backs off without losing its deadline", () => {
  const s = arm("a1", { idleMs: hour, deferralLimit: 3 }, at(0));
  for (let n = 1; n <= 3; n++) {
    assert(due(s, at(n)));
    claim(s, "i" + n, at(n), "d1");
    const more = decide(s, { decision: "continue" }, at(n));
    assert.equal(more, n < 3);
  }
  assert.equal(s.paused, undefined);
  assert.equal(s.checkAt, at(4));
  assert.equal(due(s, at(4)), true);
  claim(s, "again", at(4), "d1");
  assert(
    decide(
      s,
      { decision: "defer", at: at(8), reason: "waiting for a batch" },
      at(4),
    ),
  );
  assert.equal(s.checkAt, at(8));
  // Real progress resumes supervision.
  progress(s, at(4));
  assert.equal(s.paused, undefined);
  assert.equal(s.checkAt, at(5));
});

test("an unavailable inspection backs off and never spins", () => {
  const s = arm("a1", defaults, at(0));
  const wakes: number[] = [];
  let now = at(1);
  for (let n = 0; n < 7; n++) {
    assert(due(s, now));
    claim(s, "i" + n, now, "d1");
    unavailable(s, "Restricted inspection unavailable", now);
    wakes.push((s.checkAt! - now) / minute);
    now = s.checkAt!;
  }
  assert.deepEqual(wakes, [5, 10, 20, 40, 60, 60, 60]);
});

test("a claim left by a previous daemon is released once without a decision", () => {
  const s = arm("a1", defaults, at(0));
  claim(s, "i1", at(1), "old-daemon");
  assert.equal(abandon(s, "new-daemon", at(4)), true);
  assert.equal(s.inspection, undefined);
  assert.equal(s.last, undefined);
  assert.equal(s.checkAt, at(4, 5));
  assert.equal(abandon(s, "new-daemon", at(4)), false);
});

test("an overdue check after a long restart produces one catch-up, not every interval", () => {
  const s = arm("a1", defaults, at(0));
  const now = at(30);
  assert(due(s, now));
  claim(s, "i1", now, "d1");
  decide(s, { decision: "continue" }, now);
  assert.equal(s.checkAt, at(31));
  assert.equal(due(s, now + 1), false);
});

test("durations and timestamps are strict and bounded", () => {
  assert.equal(duration("60m", minute), hour);
  assert.equal(duration("7d", minute), maxDuration);
  assert.equal(duration("10s", 10_000), 10_000);
  for (const bad of [
    "0m",
    "-1h",
    "1.5h",
    "90",
    "1 h",
    "1w",
    "1H",
    "8d",
    "9999999d",
    "",
    "01m",
    60,
    null,
  ])
    assert.throws(() => duration(bad, minute), String(bad));
  assert.throws(() => duration("30s", minute));
  const now = at(1);
  assert.equal(instant("2030-01-01T08:00:00Z", now), at(8));
  for (const bad of [
    "2030-01-01T08:00:00",
    "2030-01-01T08:00:00+01:00",
    "2030-01-01 08:00:00Z",
    "2030-02-30T08:00:00Z",
    "2030-01-01T01:00:30Z",
    "2029-12-31T23:00:00Z",
    "2030-01-09T00:00:00Z",
  ])
    assert.throws(() => instant(bad, now), bad);
});

test("clock jumps never yield a negative countdown or a wake storm", () => {
  const s = arm("a1", defaults, at(10));
  // Backward jump: nothing is due before the stored deadline.
  assert.equal(due(s, at(3)), false);
  // Forward jump: exactly one inspection is due.
  assert(due(s, at(50)));
  claim(s, "i1", at(50), "d1");
  assert.equal(due(s, at(50)), false);
});

test("time beyond idle excludes planned waits and survives progress and restart", () => {
  const s = arm("job", defaults, at(0), 3 * hour);
  decide(s, { decision: "continue" }, at(3));
  const current = structuredClone(s);
  progress(current, at(3, 15));
  assert.equal(current.excessMs, 15 * minute);
  progress(current, at(3, 15));
  assert.equal(current.excessMs, 15 * minute);
  progress(current, at(4, 30));
  assert.equal(current.excessMs, 30 * minute);
});
