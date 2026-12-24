import { dirname } from "node:path";
import { controls } from "./controls.ts";
import { backgroundCommands } from "./commands.ts";
import { claudeAgents } from "./subagents.ts";
import { restoredTitles } from "./history.ts";
import { projectLaunch, projectSettings } from "./instructions.ts";
import { observations } from "../observations.ts";
import { stdio } from "../../delegation/bridge.ts";
import { claudeQuota } from "./quota.ts";
import { maxNativeRetryMs } from "../../../contracts/quota.ts";
import type { ArchitectAdapter, Update } from "../../../contracts/architect.ts";
import { rules, decode } from "../protocol.ts";

// Native extension names may include project or server identifiers.
const nativeTools = new Set([
  "Read",
  "Edit",
  "Write",
  "Bash",
  "Grep",
  "Glob",
  "WebFetch",
  "WebSearch",
  "Agent",
  "Task",
  "SendMessage",
  "TodoWrite",
  "Skill",
  "AskUserQuestion",
  "NotebookEdit",
  "ToolSearch",
  "ExitPlanMode",
]);
function safeName(name: string) {
  return nativeTools.has(name) ||
    nativeTools.has(name[0]?.toUpperCase() + name.slice(1))
    ? name
    : "Tool";
}
const tokens = [
  "input_tokens",
  "output_tokens",
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
] as const;
export const claude: ArchitectAdapter = {
  id: "claude",
  quotaContinuation:
    "Use SendMessage with the original agent ID for an unfinished, resumable subagent. If the client refuses, inspect its partial work before choosing another approach.",
  instructions: rules,
  capabilities: {
    liveAppend: true,
    interrupt: true,
    resume: true,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    inspection: "claude",
  },
  open(spec) {
    const { settings, dispose } = projectSettings(
      spec.work,
      spec.state,
      spec.nativeSubagents,
    );
    const args = [
      "-p",
      "--verbose",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--replay-user-messages",
      "--setting-sources",
      "project,local",
      "--strict-mcp-config",
      "--system-prompt-snapshot",
      "off",
      "--settings",
      settings,
      "--permission-mode",
      "bypassPermissions",
      spec.resume ? "--resume" : "--session-id",
      spec.session,
      "--append-system-prompt-file",
      "/proc/self/fd/3",
    ];
    // Workflow can fan out even when the Agent tool has been removed.
    if (spec.nativeSubagents === false)
      args.push("--disallowedTools", "Agent", "Task", "SendMessage", "Workflow");
    if (spec.work?.skills) args.push("--plugin-dir", dirname(spec.work.skills));
    if (spec.tool || spec.work?.mcp) args.push("--mcp-config");
    if (spec.tool)
      args.push(JSON.stringify({ mcpServers: { aeolus: stdio(spec.tool) } }));
    if (spec.work?.mcp) args.push(spec.work.mcp);
    if (spec.model) args.push("--model", spec.model);
    if (spec.effort) args.push("--effort", spec.effort);
    const launch = projectLaunch(args, spec.work);
    const work = observations(spec.previousAgentSlots);
    let emit: ((update: Update) => void) | undefined;
    // A shell notification and a child review can overlap. Only the
    // last matching return across both sources can start the EOF grace.
    const live = new Set<"shell" | "agents">();
    function lifecycle(
      source: "shell" | "agents",
      active: boolean | "unknown",
    ) {
      const prior = live.size > 0;
      if (active) live.add(source);
      else live.delete(source);
      if (active === "unknown") emit?.({ type: "background", active });
      else if (prior !== live.size > 0)
        emit?.({ type: "background", active: live.size > 0 });
    }
    const commands = backgroundCommands(
      (count) =>
        emit?.({
          type: "activity",
          event: { kind: "background.commands", backgroundCommands: count },
        }),
      (active) => lifecycle("shell", active),
    );
    const subagents = claudeAgents(
      work.agents,
      spec.resume ? spec.session : undefined,
      (active) => lifecycle("agents", active),
      spec.resume && spec.work
        ? restoredTitles(spec.work.cwd, spec.session)
        : undefined,
    );
    // Claude can stream a final answer as text before the result frame.
    // Only a later tool call proves the preceding statement was interim.
    let pending: string[] = [];
    const control = controls(
      spec.session,
      (keep) => {
        pending = [];
        work.abandon(keep);
      },
      () => {
        const agents = subagents.interruptible();
        const shell = commands.interruptible();
        if (agents || shell)
          return new Set([...(agents ?? []), ...(shell ?? [])]);
      },
    );
    let active = false;
    let refusal: ReturnType<typeof claudeQuota> | undefined;
    let syntheticLimit = false;
    const denied = () => ({
      type: "quota" as const,
      quota: refusal!,
      rejected: true,
      terminalRefusal: true,
    });
    const seen = new Set<string>();
    const totals: Record<string, number> = {};
    let context: number | undefined;
    return {
      bin: launch.bin,
      args: launch.args,
      agentSlots: work.agents.snapshot,
      defaults: {
        // EOF can precede the last native review. Claude's print-mode
        // ceiling would stop healthy background work during that drain.
        CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0",
        ...(spec.preferNativeWait && { CLAUDE_CODE_RETRY_WATCHDOG: "1" }),
      },
      dispose() {
        control.dispose();
        dispose?.();
      },
      files: [
        rules(
          spec.instructions,
          spec.delegation,
          spec.work,
          spec.tool?.waitAttempt,
          spec.tool?.workspace?.others,
        ),
        ...launch.files,
      ],
      cancel: "SIGTERM",
      bind(write, notify) {
        emit = notify;
        work.bind(notify);
        control.bind(write, notify);
        if (spec.agentProgressSummaries === true)
          write(
            JSON.stringify({
              type: "control_request",
              request_id: "progress:init",
              request: { subtype: "initialize", agentProgressSummaries: true },
            }) + "\n",
          );
      },
      input(uuid, content) {
        pending = [];
        return control.input(uuid, content);
      },
      interrupt: control.interrupt,
      read(line) {
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          return;
        }
        if (!e || (e.session_id && e.session_id !== spec.session)) return;
        if (e.type !== "assistant" || e.parent_tool_use_id) subagents(e);
        // Nested frames cannot acknowledge input, publish a parent result
        // or change the architect's counters.
        if (e.parent_tool_use_id) return;
        if (e.type === "system" && e.session_id === spec.session)
          commands.system(e);
        const paired =
          syntheticLimit && !!refusal && e.session_id === spec.session;
        if (control.read(e, paired)) return;
        if (
          e.type === "result" ||
          (e.type === "command_lifecycle" && e.state === "cancelled")
        )
          pending = [];
        if (e.type === "system" && e.subtype === "api_retry") {
          // Plain throttling has the same error code. Only a structured
          // plan window describes a quota wait. The CLI can report this
          // for a background request without identifying its task.
          const limit = e.usage_limit;
          const delay = e.retry_delay_ms;
          if (
            e.session_id !== spec.session ||
            e.error !== "rate_limit" ||
            e.error_status !== 429 ||
            !["five_hour", "seven_day"].includes(limit?.rate_limit_type) ||
            !Number.isSafeInteger(limit.resets_at) ||
            !Number.isSafeInteger(delay) ||
            delay <= 0
          )
            return;
          const quota = claudeQuota({
            status: "rejected",
            rateLimitType: limit.rate_limit_type,
            resetsAt: limit.resets_at,
          });
          const remaining = limit.resets_at * 1000 - quota.checkedAt;
          if (
            remaining <= 0 ||
            remaining > maxNativeRetryMs ||
            delay > maxNativeRetryMs
          )
            return;
          refusal = undefined;
          syntheticLimit = false;
          return {
            type: "quota",
            quota,
            nativeRetryAt: quota.checkedAt + delay,
          };
        }
        if (e.type === "rate_limit_event") {
          const quota = claudeQuota(e.rate_limit_info, spec.model);
          refusal = quota.state === "exhausted" ? quota : undefined;
          if (refusal && syntheticLimit) return denied();
          return {
            type: "quota",
            quota,
            rejected: quota.state === "exhausted",
          };
        }
        if (
          e.type === "command_lifecycle" &&
          ["queued", "started", "completed", "rejected"].includes(e.state)
        ) {
          active = true;
          return { type: "receipt", id: e.command_uuid, state: e.state };
        }
        if (e.type === "assistant" || e.type === "user") active = true;
        // The client can omit both the result and completed lifecycle event.
        // Its synthetic API failure is not a finding or a successful reply.
        if (
          e.type === "assistant" &&
          e.message?.model === "<synthetic>" &&
          e.error === "rate_limit"
        ) {
          syntheticLimit = true;
          if (refusal) return denied();
          return;
        }
        // Never pair a stale refusal with an error after new model work.
        if (e.type === "assistant" || e.type === "user") {
          syntheticLimit = false;
          refusal = undefined;
        }
        if (Array.isArray(e.message?.content)) {
          for (const part of e.message.content) {
            if (e.type === "assistant" && part?.type === "text") {
              work.statement("finding", e.uuid ?? e.message.id, part.text);
              if (
                !e.error &&
                e.message?.model !== "<synthetic>" &&
                typeof part.text === "string" &&
                part.text.length <= 8192
              ) {
                if (pending.length === 4) pending.shift();
                pending.push(part.text);
              }
            }
            if (
              e.type === "assistant" &&
              part?.type === "tool_use" &&
              typeof part.name === "string"
            ) {
              for (const line of pending) work.note("progress", line);
              pending = [];
              if (part.name === "Bash" && e.session_id === spec.session)
                commands.bash(part.id);
              work.tool(
                part.id,
                "started",
                safeName(part.name),
                ["Read", "Write", "Edit", "NotebookEdit"].includes(part.name)
                  ? part.input?.file_path
                  : undefined,
                !["Read", "Grep", "Glob", "WebFetch", "WebSearch"].includes(
                  part.name,
                ),
                {
                  tool: ["Agent", "Task", "SendMessage"].includes(part.name)
                    ? "subagent"
                    : part.name === "Glob"
                      ? "find"
                      : part.name.toLowerCase(),
                  command: part.input?.command,
                },
              );
            }
            if (e.type === "user" && part?.type === "tool_result")
              work.tool(
                part.tool_use_id,
                part.is_error ? "failed" : "succeeded",
                "Tool result",
              );
          }
        }
        if (e.type === "assistant") {
          subagents(e);
          const u = e.message?.usage;
          if (Number.isFinite(u?.input_tokens))
            context =
              u.input_tokens +
              (u.cache_read_input_tokens ?? 0) +
              (u.cache_creation_input_tokens ?? 0);
          if (Array.isArray(e.message?.content)) {
            const part = e.message.content.findLast(
              (p: any) => p?.type === "tool_use",
            );
            if (typeof part?.name === "string")
              return { type: "progress", text: safeName(part.name) };
          }
        }
        if (e.type !== "result") return;
        // A restored background task can emit a zero-turn notification
        // before the user's command starts. It owns no reply or usage.
        if (
          e.origin?.kind === "task-notification" &&
          !e.is_error &&
          e.num_turns === 0 &&
          !e.result &&
          !e.user_message_uuid &&
          !e.user_message_uuids?.length
        )
          return;
        const key = e.result_index ?? e.uuid;
        if (key !== undefined) {
          if (seen.has(key)) return;
          seen.add(key);
        }
        // Claude reports per-result usage, whereas modelUsage spans earlier results.
        for (const k of tokens)
          if (Number.isFinite(e.usage?.[k]))
            totals[k] = (totals[k] ?? 0) + e.usage[k];
        const terminalRefusal =
          paired && e.is_error === true && e.terminal_reason === "api_error";
        syntheticLimit = false;
        refusal = undefined;
        if (control.interrupted(e)) return;
        subagents.answered();
        commands.answered();
        const missing =
          spec.resume &&
          !active &&
          e.session_id === spec.session &&
          e.is_error === true &&
          e.subtype === "error_during_execution" &&
          e.num_turns === 0 &&
          Array.isArray(e.errors) &&
          e.errors.length === 1 &&
          e.errors[0] ===
            "No conversation found with session ID: " + spec.session;
        const text = typeof e.result === "string" ? e.result : "";
        const outcome = e.is_error
          ? {
              result: text,
              error:
                text ||
                e.errors?.[0] ||
                String(e.subtype || "Claude invocation failed"),
            }
          : decode(text);
        const commandIds = Array.isArray(e.user_message_uuids)
          ? e.user_message_uuids
          : e.user_message_uuid
            ? [e.user_message_uuid]
            : e.origin?.kind === "task-notification"
              ? []
              : undefined;
        return {
          type: "reply",
          commandIds,
          ...(terminalRefusal ? { terminalRefusal: true as const } : {}),
          outcome: {
            ...outcome,
            ...(missing ? { resumeFailure: "missing" as const } : {}),
            context,
            usage: Object.keys(totals).length ? { ...totals } : undefined,
          },
        };
      },
    };
  },
};
