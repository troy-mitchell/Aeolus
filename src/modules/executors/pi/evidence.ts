// Advisory evidence only. A match can never skip a requested command.
// Keep commands, paths, environment values and output out of custom metadata.
import { createHash, randomUUID } from "node:crypto";
import { fingerprint } from "../../recovery/workspace.ts";

const tag = "aeolus-verification-v1";
const levels = ["documentation", "focused", "integration", "risk", "full"];
export const verificationLevels =
  "Label each check by its actual coverage. Use documentation for prose, links and examples, focused for a local behavior or a single module, integration for a shared API and its consumers, risk for lifecycle or fault injection checks, and full for the complete regression suite.";
export const evidenceSchema = {
  type: "object",
  additionalProperties: false,
  required: ["level", "configuration", "environment"],
  properties: {
    level: { type: "string", enum: levels, description: verificationLevels },
    configuration: { type: "string", minLength: 1, maxLength: 512 },
    environment: { type: "string", minLength: 1, maxLength: 512 },
  },
};

type Evidence = { level: string; configuration: string; environment: string };
type Context = { cwd: string; sessionManager?: { getBranch?(): unknown[] } };
type RecordEntry = {
  key: string;
  id: string;
  at: number;
  state: "started" | "failed" | "completed";
  elapsed?: number;
  exit?: number;
};
export type EvidenceHost = {
  appendEntry?(name: string, data: RecordEntry): void;
};

function signature(ctx: Context, command: string, scope: Evidence) {
  if (
    !levels.includes(scope.level) ||
    !scope.configuration.trim() ||
    !scope.environment.trim()
  )
    return;
  const workspace = fingerprint({ cwd: ctx.cwd, key: ctx.cwd });
  if (!workspace) return;
  return createHash("sha256")
    .update(
      JSON.stringify([
        ctx.cwd,
        workspace,
        command,
        scope.level,
        scope.configuration,
        scope.environment,
      ]),
    )
    .digest("hex");
}

function latest(ctx: Context, key: string) {
  const entries = ctx.sessionManager?.getBranch?.() ?? [];
  for (
    let i = entries.length - 1;
    i >= Math.max(0, entries.length - 2000);
    i--
  ) {
    const entry = entries[i] as {
      type?: string;
      customType?: string;
      data?: RecordEntry;
    };
    if (
      entry?.type === "custom" &&
      entry.customType === tag &&
      entry.data?.key === key
    )
      return entry.data;
  }
}

export function compare(ctx: Context, command: string, scope: Evidence) {
  const key = signature(ctx, command, scope);
  if (key) {
    const d = latest(ctx, key);
    if (
      d &&
      d.state === "completed" &&
      d.exit === 0 &&
      Number.isSafeInteger(d.at) &&
      Number.isSafeInteger(d.elapsed)
    ) {
      return (
        "Matching command exited 0 at Unix ms " +
        d.at +
        " (" +
        d.elapsed +
        " ms). Review the original output, test count, skipped cases and external inputs. After fault injection, check that targets using restored inputs were rebuilt. This is not proof of coverage."
      );
    }
  }
  return "No matching completed evidence. No command ran.";
}

export function recordCheck(
  pi: EvidenceHost,
  ctx: Context,
  command: string,
  scope: Evidence,
) {
  if (!pi.appendEntry) return;
  const key = signature(ctx, command, scope);
  if (!key) return;
  const at = Date.now();
  // Supersede old success before launch, including when interrupted.
  const id = randomUUID();
  pi.appendEntry(tag, { key, id, at, state: "started" });
  return (elapsed: number, exit: number | undefined, failed: boolean) => {
    if (latest(ctx, key)?.id !== id) return;
    const stable =
      !failed && exit === 0 && key === signature(ctx, command, scope);
    pi.appendEntry?.(tag, {
      key,
      id,
      at,
      state: stable ? "completed" : "failed",
      elapsed,
      exit,
    });
  };
}
