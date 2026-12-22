import { activityLimits } from "../../../contracts/activity.ts";
import { nativeHandle } from "../subagents.ts";

// Count display and private receipt retention have separate bounds. Losing
// a live handle prevents proving that the last command has returned.
const handleLimit = 1024;

// Bash can return a tool result while the command keeps running. Only
// an addressed native task start proves a launch. Neither the requested
// mode nor any text in a tool result is evidence. Keep handles in memory.
export function backgroundCommands(
  report: (count: number) => void,
  lifecycle?: (active: boolean | "unknown") => void,
) {
  // Keep notification IDs private to the native interrupt protocol.
  const returned = new Set<string>();
  const recent = new Map<string, "pending" | "closed">();
  const active = new Map<string, { call: string; run: string }>();
  let overflow = false;
  function remember(call: string, state: "pending" | "closed") {
    recent.delete(call);
    recent.set(call, state);
    if (recent.size > handleLimit) recent.delete(recent.keys().next().value!);
  }
  return {
    interruptible() {
      if (overflow || (!active.size && !returned.size)) return;
      return new Set([
        ...returned,
        ...Array.from(active.values(), (job) => job.run),
      ]);
    },
    answered() {
      returned.clear();
    },
    bash(call: unknown) {
      if (!overflow && nativeHandle(call) && !recent.has(call))
        remember(call, "pending");
    },
    system(event: {
      subtype?: unknown;
      task_type?: unknown;
      task_id?: unknown;
      run_id?: unknown;
      tool_use_id?: unknown;
      is_backgrounded?: unknown;
      status?: unknown;
      patch?: { status?: unknown };
    }) {
      const { task_id: task, run_id: run, tool_use_id: call } = event;
      if (
        overflow ||
        !nativeHandle(task) ||
        (event.task_type != null && event.task_type !== "local_bash")
      )
        return;
      const job = active.get(task);
      if (event.subtype === "task_started") {
        if (
          event.task_type !== "local_bash" ||
          event.is_backgrounded !== true ||
          !nativeHandle(call) ||
          !nativeHandle(run) ||
          recent.get(call) !== "pending" ||
          job ||
          [...active.values()].some(
            (item) => item.call === call || item.run === run,
          )
        )
          return;
        if (active.size >= handleLimit) {
          // Further exits cannot reconstruct an exact total.
          overflow = true;
          active.clear();
          recent.clear();
          returned.clear();
          lifecycle?.("unknown");
          return;
        }
        recent.delete(call);
        active.set(task, { call, run });
        if (active.size === 1) lifecycle?.(true);
        if (active.size <= activityLimits.open) report(active.size);
        else if (active.size === activityLimits.open + 1) report(0);
        return;
      }
      const status =
        event.subtype === "task_notification"
          ? event.status
          : event.subtype === "task_updated"
            ? event.patch?.status
            : undefined;
      if (
        status !== "completed" &&
        status !== "failed" &&
        status !== "stopped" &&
        status !== "cancelled"
      )
        return;
      if (!job) {
        // A short command may end before a delayed launch frame.
        if (nativeHandle(call) && recent.get(call) === "pending")
          remember(call, "closed");
        return;
      }
      if (
        (run == null && call == null) ||
        (run != null && run !== job.run) ||
        (call != null && call !== job.call)
      )
        return;
      remember(job.call, "closed");
      active.delete(task);
      if (returned.size < handleLimit) returned.add(job.run);
      if (!active.size) lifecycle?.(false);
      if (active.size <= activityLimits.open) report(active.size);
    },
  };
}
