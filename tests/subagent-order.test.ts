import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyActivity, summary } from "../src/contracts/activity.ts";
import {
  nativeAgents,
  type NativeAgents,
} from "../src/modules/architects/subagents.ts";
import { agyAgents } from "../src/modules/architects/agy/subagents.ts";
import { claudeAgents } from "../src/modules/architects/claude/subagents.ts";
import { codexAgents } from "../src/modules/architects/codex/subagents.ts";
import { apply } from "../src/modules/supervision/activity.ts";

// Each child starts, reports progress, reads, finishes and emits a late
// update. Keep its own order but allow any event from its sibling between
// steps. The two children deliberately reuse turn and tool IDs.
function* schedules(a = 5, b = 5, order = ""): Generator<string> {
  if (!a && !b) yield order;
  if (a) yield* schedules(a - 1, b, order + "a");
  if (b) yield* schedules(a, b - 1, order + "b");
}

function claude(agents: NativeAgents) {
  const read = claudeAgents(agents);
  return (id: string) => {
    const signal = (subtype: string, data: object) =>
      read({
        type: "system",
        subtype,
        task_type: "local_agent",
        task_id: "task-" + id,
        tool_use_id: id,
        ...data,
      });
    const tool = { type: "tool_use", name: "Agent", id };
    return [
      () => read({ type: "assistant", message: { content: [tool] } }),
      () => signal("task_progress", { summary: "Checking " + id }),
      () => signal("task_progress", { last_tool_name: "Read" }),
      () => signal("task_notification", { status: "completed" }),
      () => signal("task_progress", { summary: "Stale" }),
    ];
  };
}

function codex(agents: NativeAgents) {
  const listener = codexAgents(agents);
  return (id: string) => {
    const send = (method: string, data: object, threadId = id) =>
      listener.read(method, { threadId, turnId: "t", ...data }, "root", "t");
    const start = {
      id: "start-" + id,
      type: "subAgentActivity",
      kind: "started",
      agentThreadId: id,
    };
    const tool = {
      id: "shared",
      type: "commandExecution",
      commandActions: [{ type: "read" }],
    };
    const plan = (step: string) =>
      send("turn/plan/updated", { plan: [{ step, status: "inProgress" }] });
    return [
      () => send("item/completed", { item: start }, "root"),
      () => plan("Checking " + id),
      () => send("item/started", { item: tool }),
      () => send("turn/completed", { turn: { id: "t", status: "completed" } }),
      () => plan("Stale"),
    ];
  };
}

function agy(agents: NativeAgents) {
  const listener = agyAgents(agents);
  return (id: string) => {
    const state = (state: string, stopReason?: string) =>
      listener.session("root", "root", {
        sessionUpdate: "subagent_update",
        sessionId: id,
        state: { state, stopReason },
      });
    const plan = (content: string) =>
      listener.session("root", id, {
        sessionUpdate: "plan",
        entries: [{ status: "in_progress", content }],
      });
    return [
      () => state("running"),
      () => plan("Checking " + id),
      () =>
        listener.session("root", id, {
          sessionUpdate: "tool_call",
          toolCallId: "shared",
          kind: "read",
        }),
      () => state("idle", "end_turn"),
      () => plan("Stale"),
    ];
  };
}

for (const [name, make] of Object.entries({ claude, codex, agy })) {
  test(name + " keeps siblings independent across 252 interleavings", () => {
    let count = 0;
    for (const order of schedules()) {
      const a = emptyActivity();
      const trace = make(
        nativeAgents((e) => {
          assert.equal(e.type, "activity");
          apply(
            a,
            { v: 1, seq: a.seq + 1, at: 100 + a.seq, ...e.event },
            1,
            9999,
          );
        }),
      );
      const steps: Record<string, ReturnType<typeof trace>> = {
        a: trace("a"),
        b: trace("b"),
      };
      const seen = new Map<string, number>();
      for (const id of order) {
        const next = seen.get(id) ?? 0;
        steps[id][next]();
        seen.set(id, next + 1);
        const rows = summary(a).subagents!.items;
        assert.equal(rows.length, seen.size, order);
        let index = 0;
        for (const [child, position] of seen) {
          const row = rows[index++];
          assert.equal(row.slot, index, order);
          assert.equal(
            row.status,
            position >= 4 ? "completed" : "running",
            order,
          );
          assert.equal(row.step, position === 3 ? "read" : undefined, order);
          const label =
            position === 2 || position === 3 ? "Checking " + child : undefined;
          assert.equal((row.summary ?? row.progress)?.text, label, order);
        }
      }
      const ended = a.notes?.filter(
        (n) => n.kind === "child" && n.status === "completed",
      );
      assert.equal(ended?.length, 2, order);
      assert.doesNotMatch(JSON.stringify(a), /Stale/, order);
      count++;
    }
    assert.equal(count, 252);
  });
}
