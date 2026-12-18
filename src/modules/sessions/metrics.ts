import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import type { Store } from "../../core/db.ts";

// Same conservative projection as the prompt budget. It measures the text
// supplied by Aeolus, not the client's serialized or billable input.
export function projected(text: string) {
  let tokens = 0;
  for (const c of text) tokens += c.codePointAt(0)! < 128 ? 1 / 3 : 1.25;
  return Math.ceil(tokens);
}

const maximum = 65536;
// Multiple short-lived MCP servers can share an attempt. Append one small
// numeric sample per successful response. Never store the query or preview.
export function sampleHistory(
  file: string,
  kind: "search" | "read",
  text: string,
) {
  try {
    const path = file + ".history";
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.size >= maximum)) return;
    appendFileSync(path, kind + " " + projected(text) + "\n", { mode: 0o600 });
  } catch {
    /* Telemetry cannot affect tool delivery. */
  }
}

export function historyTotals(file: string) {
  try {
    const stat = lstatSync(file + ".history");
    if (!stat.isFile() || stat.size >= maximum || !stat.size) return;
    const totals = { searches: 0, reads: 0, estimatedTokens: 0 };
    const data = readFileSync(file + ".history", "utf8");
    if (!data.endsWith("\n")) return;
    for (const line of data.trimEnd().split("\n")) {
      const match = /^(search|read) (\d{1,7})$/.exec(line);
      if (!match) return;
      if (match[1] === "search") totals.searches++;
      else totals.reads++;
      totals.estimatedTokens += Number(match[2]);
    }
    return totals;
  } catch {
    return;
  }
}

export type TransferStats = {
  from?: string;
  to: string;
  promptEstimate: number;
  history?: ReturnType<typeof historyTotals>;
};

function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

// Expose only counters, never prompts, native session IDs or raw usage.
export function handoffMetrics(db: Store) {
  const rows = db.db
    .prepare(
      `SELECT a.id, r.id AS run, json_extract(r.body,'$.subject') AS subject,
 json_extract(a.body,'$.started') AS started,json_extract(a.body,'$.finished') AS finished,
 CASE WHEN json_type(a.body,'$.usage')='object' THEN json_extract(a.body,'$.usage') END AS counters,json_extract(a.body,'$.packet') AS packet
 FROM attempts a JOIN runs r ON json_extract(a.body,'$.run')=r.id
 WHERE json_type(a.body,'$.packet.stats')='object'
 ORDER BY a.rowid DESC LIMIT 100`,
    )
    .all();
  return rows.flatMap(
    ({ id, run, subject, started, finished, counters, packet }) => {
      const { stats, mode, status, references } = JSON.parse(String(packet));
      if (
        typeof stats.to !== "string" ||
        !count(stats.promptEstimate) ||
        !Array.isArray(references) ||
        !count(started)
      )
        return [];
      const history = stats.history;
      const raw =
        typeof counters === "string" && counters.startsWith("{")
          ? JSON.parse(counters)
          : {};
      const usage = Object.fromEntries(
        [
          "input_tokens",
          "output_tokens",
          "cached_input_tokens",
          "cache_write_input_tokens",
          "cache_read_input_tokens",
          "cache_creation_input_tokens",
          "reasoning_output_tokens",
          "requests",
        ]
          .filter((key) => count(raw[key]))
          .map((key) => [key, raw[key]]),
      );
      return [
        {
          attempt: id,
          run,
          subject,
          started,
          mode,
          status,
          from: typeof stats.from === "string" ? stats.from : undefined,
          to: stats.to,
          references: references.length,
          promptEstimate: stats.promptEstimate,
          history:
            history &&
            count(history.searches) &&
            count(history.reads) &&
            count(history.estimatedTokens)
              ? {
                  searches: history.searches,
                  reads: history.reads,
                  estimatedTokens: history.estimatedTokens,
                }
              : undefined,
          elapsedMs:
            count(finished) && finished >= started
              ? finished - started
              : undefined,
          usage: Object.keys(usage).length ? usage : undefined,
        },
      ];
    },
  );
}
