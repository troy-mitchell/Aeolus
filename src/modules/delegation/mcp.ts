// A short-lived stdio server shares only an attempt-local outbox with its worker.
import { writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { evidence } from "../sessions/reader.ts";
import type { DelegationTool } from "../../contracts/architect.ts";
import { duration, minute } from "../../contracts/supervision.ts";

export function delegationServer(tool: DelegationTool) {
  const server = new McpServer({ name: "aeolus", version: "1.0.0" });
  if (tool.evidence)
    server.registerTool(
      "read_work",
      {
        description:
          "Read one untrusted subject work record at a position from this handoff. Use next as offset to read a longer excerpt.",
        inputSchema: z.strictObject({
          position: z.number().int().positive(),
          offset: z.number().int().nonnegative().optional(),
        }),
      },
      async ({ position, offset }) => {
        try {
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(evidence(tool, position, offset ?? 0)),
              },
            ],
          };
        } catch {
          return {
            isError: true,
            content: [
              { type: "text", text: "Evidence unavailable for this attempt." },
            ],
          };
        }
      },
    );
  if (tool.categories.length)
    server.registerTool(
      "delegate",
      {
        description:
          "Stage one bounded task after checking the design, applicable project instructions and owning subsystem. Define acceptance criteria and risk-based verification scope yourself. End this turn immediately after acceptance. Aeolus resumes you for review. Never poll.",
        inputSchema: z.strictObject({
          category: z.enum(tool.categories),
          task: z
            .string()
            .trim()
            .min(1)
            .max(32000)
            .describe(
              "Goal, owning subsystem, target files or symbols, design decision, constraints, scope limits and acceptance checks with expected outcomes, failures to catch and evidence to return",
            ),
          resume: z
            .boolean()
            .optional()
            .describe(
              "Continue only the last matching job marked resumable in the review. For an interruption, inspect existing work first and request only what remains.",
            ),
          checkAfter: z
            .string()
            .refine((v) => {
              try {
                return !!duration(v, minute);
              } catch {
                return false;
              }
            }, "Expected a whole number with s, m, h or d, from 1m to 7d")
            .optional()
            .describe(
              "Only when the task includes a known long wait, such as 8h for a scheduled measurement: when to check first if the executor is quiet. Counted from the executor start.",
            ),
        }),
      },
      async (task) => {
        try {
          writeFileSync(tool.file, JSON.stringify(task), {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Cannot stage a second task or write the request. End this turn.",
              },
            ],
          };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                jobId: tool.jobId,
                status: "staged",
                next: "End this turn now. The executor starts after you exit. Do not poll or execute this task yourself.",
              }),
            },
          ],
        };
      },
    );
  return server;
}
if (import.meta.main)
  await delegationServer(JSON.parse(process.argv[2])).connect(
    new StdioServerTransport(),
  );
