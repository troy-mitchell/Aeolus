import { z } from "zod";
import type { Batch, Limits } from "../../contracts/parallel.ts";
import { defaults } from "../../contracts/parallel.ts";
import { duration, minute } from "../../contracts/supervision.ts";

const limit = z.number().int().min(1).max(32);
export function limits(raw: unknown): Limits {
  const fields = z
    .strictObject({
      global: limit.optional(),
      project: limit.optional(),
      account: limit.optional(),
    })
    .safeParse(raw);
  if (!fields.success) throw Error("Invalid delegation concurrency");
  return { ...defaults, ...fields.data };
}

const name = z.string().regex(/^[a-zA-Z][\w.-]{0,47}$/);
const unique = (names: string[]) => names.length === new Set(names).size;
const names = z.array(name).max(16).refine(unique).optional();

// Keep cross-field validation separate: the MCP SDK extracts a JSON schema
// from this object, while the consumer checks the graph again on restart.
export function schema(categories: string[]) {
  return z.strictObject({
    repository: z
      .string()
      .max(256)
      .regex(/^(?:\.|[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/)
      .describe(
        "Optional project-relative Git root, shared by this batch. No absolute paths or linked aliases.",
      )
      .optional(),
    jobs: z
      .array(
        z.strictObject({
          name,
          category: z.enum(categories),
          task: z
            .string()
            .trim()
            .min(1)
            .max(32000)
            .describe(
              "One bounded outcome with design, edits, constraints, tests, retained evidence and stop point.",
            ),
          verificationOnly: z
            .boolean()
            .optional()
            .describe(
              "Run checks without source changes. Put a shared build or device check in its own job after the implementations. Claim the resource only where it is used.",
            ),
          after: names.describe(
            "Names of jobs in this proposal that must be reviewed and integrated first.",
          ),
          resources: names.describe(
            "Shared exclusive resources such as a device or build output. Use consistent logical names across tasks.",
          ),
          checkAfter: z.string().max(16).optional(),
        }),
      )
      .max(12),
    review: z
      .strictObject({
        job: z.string().min(1).max(128),
        decision: z.enum(["accept", "revise", "reject"]),
        evidence: z.string().trim().min(1).max(2000),
      })
      .optional(),
  });
}

export function proposal(
  value: unknown,
  categories: string[],
  review?: string,
  decisionOnly = false,
): Batch {
  const parsed = schema(categories).safeParse(value);
  if (!parsed.success || !categories.length)
    throw Error("Invalid batch fields or category");
  const batch = parsed.data;
  if (decisionOnly && (!review || batch.jobs.length))
    throw Error("Only a decision is allowed during takeover");
  if (batch.review?.job !== review || (!batch.jobs.length && !review))
    throw Error("Review only the current job and include its decision");
  if (
    batch.review?.decision === "revise" &&
    (batch.jobs.length !== 1 || batch.repository)
  )
    throw Error("Submit just the revision without overriding its repository");
  const jobs = new Map(batch.jobs.map((j) => [j.name, j]));
  const goals = batch.jobs.map((j) => j.task.replace(/\s+/g, " "));
  if (
    jobs.size !== batch.jobs.length ||
    !unique(goals) ||
    goals.join("").length > 64000
  )
    throw Error("Use unique job names and distinct bounded outcomes");
  const done = new Set<string>();
  const visit = (key: string, seen = new Set<string>()) => {
    if (done.has(key)) return;
    const job = jobs.get(key);
    if (!job || seen.has(key)) throw Error("Unknown or cyclic dependency");
    seen.add(key);
    for (const before of job.after ?? []) visit(before, seen);
    done.add(key);
  };
  for (const job of batch.jobs) {
    if (job.checkAfter !== undefined) duration(job.checkAfter, minute);
    visit(job.name);
  }
  return batch;
}
