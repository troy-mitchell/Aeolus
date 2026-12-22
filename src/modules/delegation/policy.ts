import { assignmentPolicy } from "../../contracts/parallel.ts";
import { localAssignments } from "./availability.ts";
import { delegationOff } from "./setting.ts";
import { limits } from "./proposal.ts";
import { parse } from "yaml";
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { home, type Config } from "../../core/config.ts";
import type { Run, Store, Subject } from "../../core/db.ts";
import {
  beforeRanges,
  capture,
  configuration,
} from "../executor-routing/config.ts";
import { digest } from "../executor-routing/state.ts";
import { supervisionPolicy } from "../../contracts/supervision.ts";

const fixed = `# Delegation rules
Before calling delegate, investigate the request yourself as the architect. Keep this responsibility even when delegation is required.
1. Read the relevant architecture and design documents where available. Trace the behavior through the implementation and tests to identify the owning subsystem.
2. Read the applicable AGENTS.md and CLAUDE.md files from the project root through each affected directory, including tests, documentation and new files. Reuse current findings and recheck changed or newly affected paths.
3. Choose the approach and boundaries. If ownership or scope remains unclear, investigate further or ask the user before delegating. Never pass this discovery to the executor.
4. Choose the narrowest configured scope that covers the work and its risk. Even a small change can affect invariants, concurrency, permissions, data migrations or public contracts. Keep implementation and related tests in the same assignment. For standalone work distinguish writing tests from running existing checks without edits.
5. Define observable acceptance checks yourself. Spell out expected behavior, boundary and failure cases, and what must be preserved.

Give each executor a bounded outcome with the goal, owning subsystem, target files or symbols, design decision, applicable constraints, scope limits and acceptance checks.
For code and test changes, have the executor implement and run the relevant tests and report results, failures, skips and gaps.
Review the diff and evidence against your plan. Check which assertions would fail for a faulty implementation. Request a focused revision for missing coverage or weakened checks. Avoid repeating completed work. Report any required executor that is unavailable.`;

const optional = `Use the assignments below for matching work. You may handle unassigned work directly. You may make very small changes yourself, such as fixing a low-risk typo. Honor explicit delegation requests even for minor changes.`;

function fields(obj: unknown, allowed: string[], name: string) {
  if (
    !obj ||
    typeof obj !== "object" ||
    Array.isArray(obj) ||
    Object.keys(obj).some((k) => !allowed.includes(k))
  )
    throw Error("Invalid assignment field " + name);
}
function parsePolicy(text: string, cfg: Config, local = false) {
  const doc = parse(text, { maxAliasCount: 0, prettyErrors: false });
  fields(
    doc,
    [
      "assignments",
      "requireDelegation",
      "accounts",
      "budgets",
      "platforms",
      "routes",
      "defaultRoute",
      "supervision",
      "concurrency",
    ],
    "delegation.yaml",
  );
  const {
    assignments = {},
    requireDelegation = false,
    supervision,
    concurrency,
    ...options
  } = doc;
  const routing = configuration(options, cfg.dir, cfg.executors);
  if (typeof requireDelegation !== "boolean")
    throw Error("requireDelegation must be a boolean");
  if (
    !assignments ||
    typeof assignments !== "object" ||
    Array.isArray(assignments)
  )
    throw Error("Invalid assignments");
  const targets: NonNullable<Run["policy"]>["targets"] = Object.create(null);
  const lines = new Map<string, string>();
  for (const [category, item] of Object.entries<any>(assignments)) {
    const fixedAlias = item && Object.hasOwn(item, "executor");
    fields(
      item,
      fixedAlias
        ? ["scope", "executor"]
        : ["scope", "model", "route", "fallbackModels", "maxComplexity"],
      category,
    );
    if (
      !/^[\p{L}\p{N}_-]+$/u.test(category) ||
      typeof item.scope !== "string" ||
      !item.scope.trim() ||
      /[\n\r]/.test(item.scope)
    )
      throw Error("Invalid assignments." + category + ".scope");
    if (!fixedAlias) {
      const target = capture(item, routing);
      targets[category] = target;
      lines.set(
        category,
        "- " + category + " · " + item.scope + " → " + target.model,
      );
      continue;
    }
    if (
      typeof item.executor !== "string" ||
      !Object.hasOwn(cfg.executors, item.executor)
    )
      throw Error("Unknown executor assignments." + category + ".executor");
    targets[category] = item.executor;
    lines.set(
      category,
      "- " + category + " · " + item.scope + " → " + item.executor,
    );
  }
  if (requireDelegation && !lines.size)
    throw Error("Required delegation needs assignments");
  const execution = requireDelegation
    ? "Delegate all execution work, including minor changes."
    : optional;
  const render = () =>
    lines.size ? [fixed, execution, "", ...lines.values()].join("\n") : "";
  const original = render();
  let reduced = false;
  if (local && lines.size) {
    const { available, incomplete } = localAssignments(
      cfg,
      targets,
      routing,
      home,
    );
    if (incomplete && requireDelegation)
      throw Error("Required executor unavailable. Run aeolus doctor");
    for (const category of lines.keys()) {
      if (available.has(category)) continue;
      lines.delete(category);
      delete targets[category];
      reduced = true;
    }
  }
  return {
    routing,
    policy: {
      required: requireDelegation,
      ...(concurrency === undefined
        ? {}
        : { concurrency: limits(concurrency) }),
      // Stored only when configured. Older records use the defaults.
      ...(supervision === undefined
        ? {}
        : { supervision: supervisionPolicy(supervision) }),
      targets,
      ...(reduced ? { bindingInstructions: original } : {}),
      instructions: reduced ? render() : original,
    },
  };
}
export function compile(text: string, cfg: Config): NonNullable<Run["policy"]> {
  return parsePolicy(text, cfg).policy;
}
function policyText(file: string) {
  let fd;
  try {
    // A replacement between stat and open must not block the event loop.
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}";
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile())
      throw Error("delegation.yaml must be a regular file");
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
export function loadPolicy(cfg: Config) {
  return parsePolicy(policyText(join(cfg.dir, "delegation.yaml")), cfg);
}
// Whether a new run would capture any assignment. New runs read the file
// at launch. Refresh display metadata immediately on edits and at most
// once a second otherwise, since installed clients can also change.
let observed:
  { cfg: Config; stamp: string; available: boolean; until: number } | undefined;
export function policyAvailable(cfg: Config) {
  try {
    const file = join(cfg.dir, "delegation.yaml");
    const info = statSync(file, {
      throwIfNoEntry: false,
      bigint: true,
    });
    if (!info?.isFile()) return false;
    const stamp = [
      info.dev,
      info.ino,
      info.size,
      info.mtimeNs,
      info.ctimeNs,
    ].join(":");
    if (
      observed?.cfg === cfg &&
      observed.stamp === stamp &&
      performance.now() < observed.until
    )
      return observed.available;
    const text = policyText(file);
    let available = false;
    try {
      available = !!parsePolicy(text, cfg, true).policy.instructions;
    } catch {
      // Invalid contents stay unavailable until the file changes.
    }
    observed = { cfg, stamp, available, until: performance.now() + 1000 };
    return available;
  } catch {
    // Even checking metadata can fail. Keep snapshots available and retry
    // the observation on the next read. Launch still validates the policy.
    return false;
  }
}
// A missing child pointer alone does not establish a first assignment.
// Check the architect's settled question and the durable job history.
function firstAssignment(db: Store, r: Run, revision: string) {
  const route = Object.values(r.policy!.targets).find(
    (target) => typeof target !== "string",
  );
  if (
    !route ||
    route.revision === revision ||
    !r.attempt ||
    !r.generation ||
    !r.session ||
    r.history?.length ||
    r.recoveries ||
    db.db
      .prepare(
        "SELECT 1 FROM runs WHERE json_extract(body,'$.parent')=? LIMIT 1",
      )
      .get(r.id)
  )
    return;
  const subject = db.subject(r.subject);
  const attempt = db.get<{
    run: string;
    generation?: string;
    nativeSession?: string;
    finished?: number;
    executor?: string;
  }>("attempts", r.attempt);
  if (
    attempt.finished &&
    !attempt.executor &&
    attempt.run === r.id &&
    attempt.generation === r.generation &&
    attempt.nativeSession === r.session &&
    subject.generation === r.generation &&
    subject.session === r.session
  )
    return route.revision;
}

// A reply before delegation or after a settled interruption is a boundary
// for fresh work. Existing jobs and bindings retain their original policy.
export function answered(db: Store, r: Run, cfg: Config, revision: string) {
  if (
    !r.policy ||
    r.parent ||
    r.group ||
    r.review ||
    r.reviewPlan ||
    r.cancel ||
    r.discussion ||
    r.status !== "queued" ||
    !r.answerId ||
    !r.questionId
  )
    return;
  let current, previous;
  try {
    if (!r.child) {
      previous = firstAssignment(db, r, revision);
      if (!previous) return;
    } else {
      const child = db.run(r.child);
      if (
        child.parent !== r.id ||
        child.subject !== r.subject ||
        child.cancel ||
        child.status !== "failed" ||
        !child.attempt ||
        child.member ||
        child.interruption?.established !== "receipt" ||
        child.interruption.unknownEffects ||
        child.interruption.attempt !== child.attempt ||
        !child.executorRoute ||
        child.executorRoute.revision === revision
      )
        return;
      const subject = db.subject(r.subject);
      const attempt = db.get<{
        run: string;
        finished?: number;
        executor?: string;
      }>("attempts", child.attempt);
      if (
        !attempt.finished ||
        attempt.run !== child.id ||
        attempt.executor !== child.executor ||
        child.interruption.generation !== subject.generation ||
        child.interruption.workspace !== subject.key
      )
        return;
      previous = child.executorRoute.revision;
    }
    current = loadPolicy(cfg);
  } catch {
    // A missing record or a bad edit must not block delivery of an answer.
    return;
  }
  const { policy, routing } = current;
  if (digest(routing) !== revision || beforeRanges(routing) !== previous)
    return;
  const legacy = structuredClone(policy);
  let added = false;
  for (const target of Object.values(legacy.targets)) {
    if (typeof target === "string") continue;
    added ||= !!target.maxComplexity;
    delete target.maxComplexity;
    target.revision = previous;
  }
  if (!added || JSON.stringify(legacy) !== JSON.stringify(r.policy)) return;
  r.policy = policy;
  db.event("delegation.effort_enabled", r.id);
}

export function preparePolicy(r: Run, cfg: Config, subject?: Subject) {
  r.policy ??= parsePolicy(
    policyText(join(cfg.dir, "delegation.yaml")),
    cfg,
    !subject || !delegationOff(subject),
  ).policy;
  if (!r.policy.instructions) return;
  const dir = join(home, "instructions", r.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const instructions = assignmentPolicy(r.policy.instructions)!;
  writeFileSync(join(dir, "delegation.md"), instructions, {
    mode: 0o600,
  });
  return instructions;
}
