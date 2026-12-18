import { createHash } from "node:crypto";
import { resolve } from "node:path";

// Volatile comparisons only. Neither arguments nor their digests leave Pi.
function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function remember(recent: Set<string>, key: string) {
  const seen = recent.delete(key);
  recent.add(key);
  if (recent.size > 64) recent.delete(recent.values().next().value!);
  return seen;
}

export function repetitions() {
  const failures = new Map<string, { call: string; reason?: string }>();
  const writes = new Set<string>();
  const pending = new Map<
    string,
    { call: string; target?: string; repeatedWrite?: true }
  >();
  return {
    start(id: string, tool: unknown, args: any, cwd: string) {
      if (typeof tool !== "string" || !args || typeof args !== "object") return;
      try {
        const call = digest(JSON.stringify([cwd, tool, args]));
        const target =
          (tool === "write" || tool === "edit") && typeof args.path === "string"
            ? digest(tool + ":" + resolve(cwd, args.path))
            : undefined;
        const repeatedWrite =
          tool === "write" &&
          target &&
          typeof args.content === "string" &&
          Buffer.byteLength(args.content) >= 8192 &&
          remember(writes, target);
        if (pending.size >= 64) pending.delete(pending.keys().next().value!);
        pending.set(id, {
          call,
          target,
          repeatedWrite: repeatedWrite || undefined,
        });
      } catch {
        // A non-JSON tool input must never interfere with execution.
      }
    },
    end(id: string, failed: boolean, content?: unknown) {
      const item = pending.get(id);
      pending.delete(id);
      if (!item) return {};
      const key = item.target ?? item.call;
      const prior = failures.get(key);
      failures.delete(key);
      // Regenerated contents can differ while the same instruction gate
      // still rejects the same target. Compare only native text errors.
      const reason =
        failed &&
        item.target &&
        Array.isArray(content) &&
        content.length === 1 &&
        content[0]?.type === "text" &&
        typeof content[0].text === "string" &&
        content[0].text.length
          ? digest(content[0].text)
          : undefined;
      const repeatedFailure =
        failed &&
        prior &&
        (prior.call === item.call || (reason && prior.reason === reason));
      if (failed) {
        failures.set(key, { call: item.call, reason });
        if (failures.size > 64) failures.delete(failures.keys().next().value!);
      }
      return {
        repeatedWrite: item.repeatedWrite,
        repeatedFailure: repeatedFailure ? (true as const) : undefined,
      };
    },
  };
}
