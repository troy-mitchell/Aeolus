// The forms of a turn that the gallery shows, from a snapshot of their own.
import { useState } from "react";
import { card, outcome } from "../../client/card.js";
import { work } from "../../client/live.js";
import type { LiveTurn, Run, State } from "../../client/snapshot.js";
import { OutcomeView, RunCardView, WorkView } from "./screens/RunCardView";
import { Button, useReducedMotion } from "./ui";

const minute = 60000;
const base = {
  subject: "queue",
  architect: "claude",
  attempt: "one",
  status: "running",
  text: "Check the order queue",
};

function example(now: number): { runs: Run[]; over: Run[]; state: State } {
  const says = (text: string) => ({
    latest: { seq: 1, kind: "progress", text, at: now - 42000 },
  });
  const runs = [
    { ...base, id: "quiet", started: now - 3000 },
    {
      ...base,
      id: "tool",
      started: now - 12 * minute,
      activity: {
        ...says("**Checking** the queue under two connections at once"),
        current: { tool: "Bash", label: "pnpm test --filter queue", at: now },
      },
    },
    {
      ...base,
      id: "team",
      started: now - 3 * minute,
      activity: {
        ...says("Three parts are checked side by side"),
        subagents: {
          items: [
            ["completed", "Read the schedule", 21007],
            ["running", "Order of the records", 12400],
            ["failed", "Network retries", 8100],
            ["running", "A long name that has no room beside its tokens", 310],
            ["running", "Duplicates", undefined],
            ["running", "Limits", 5200],
          ].map(([status, title, tokens], i) => ({
            slot: i + 1,
            status,
            title,
            tokens,
          })),
        },
      },
    },
    {
      ...base,
      id: "batch",
      status: "delegated",
      started: now - 8 * minute,
      parallel: { limits: { global: 3, project: 3 }, running: 2, queued: 1 },
      group: { jobs: ["schema", "backoff", "tests", "notes"] },
      activity: says("The schema is ready, two jobs build on it"),
    },
    {
      ...base,
      id: "external",
      started: now - 20 * minute,
      externalWait: {
        attempt: "one",
        reason: "Waiting for the nightly build",
        deadline: now + 60 * minute,
      },
      interimReply: {
        attempt: "one",
        text: "The queue keeps its order. Only the *nightly build* is open.",
      },
    },
    {
      ...base,
      id: "blocked",
      status: "waiting_quota",
      quotaWait: { checkAt: now + 15 * minute },
    },
    {
      ...base,
      id: "lost",
      status: "uncertain",
      started: now - 30 * minute,
      result: "The daemon stopped while this run was active.",
    },
  ];
  const job = {
    ...base,
    architect: undefined,
    parent: "batch",
    executor: "codex",
  };
  const jobs = [
    {
      ...job,
      id: "schema",
      status: "completed",
      member: { name: "schema", review: "accepted" },
      started: now - 8 * minute,
      ended: now - 4 * minute,
    },
    {
      ...job,
      id: "backoff",
      member: { name: "backoff" },
      started: now - 4 * minute,
      activity: {
        current: { tool: "Edit", label: "src/queue/backoff.ts", at: now },
      },
    },
    {
      ...job,
      id: "tests",
      member: { name: "tests" },
      started: now - 2 * minute,
    },
    {
      ...job,
      id: "notes",
      status: "queued",
      executor: undefined,
      member: { name: "notes", blocked: "dependencies" },
    },
  ];
  const ended = { started: now - 9 * minute, ended: now - minute };
  const over = [
    { ...base, id: "done", status: "completed", ...ended },
    {
      ...base,
      id: "failed",
      status: "failed",
      result: "The client exited before it replied. Exit code 1",
      ...ended,
    },
    { ...base, id: "stopped", status: "cancelled", ...ended },
  ];
  return {
    runs: runs as Run[],
    over: over as Run[],
    state: {
      runs: [...runs, ...jobs, ...over],
      subjects: [{ id: "queue", title: "Order queue" }],
      entries: [],
    } as unknown as State,
  };
}

/** What the console does with a message before one of the runs begins. */
const steps: Record<string, Partial<LiveTurn>> = {
  received: { phase: "received" },
  thinking: {
    phase: "thinking",
    text:
      "The request names the import and the export. Both keep the order of " +
      "the source, so the check belongs to the shared reader. First compare " +
      "the reports of the last two runs, then decide which project owns it.",
  },
  counting: { phase: "thinking", tokens: 1234 },
};

/** A copy whose clocks stand still. */
const hold = <T,>(view: T, now: number): T =>
  JSON.parse(JSON.stringify(view), (_, value) =>
    typeof value?.since === "number"
      ? { ...value, ms: now - value.since, since: undefined }
      : typeof value?.at === "number"
        ? { ...value, at: undefined }
        : value,
  );

/** With `still` no text changes, as uiautomator needs it. */
export function Runs() {
  const still = useReducedMotion();
  const [now] = useState(Date.now);
  const [{ runs, over, state }] = useState(() => example(now));
  const show = <T,>(view: T) => (still ? hold(view, now) : view);
  const open = () => {};
  return (
    <>
      {Object.entries(steps).map(([id, turn]) => {
        const status = turn.phase === "received" ? "queued" : "running";
        const view = work({ status, at: now - 9000 }, turn as LiveTurn);
        return <WorkView key={id} id={id} work={show(view)} />;
      })}
      {runs.map((run) => {
        const view = show(card(state, run, now));
        return (
          <RunCardView
            key={run.id}
            id={run.id}
            card={view}
            onOpen={open}
            onDetails={open}
          >
            {view.actions.map(({ key, label }) => (
              <Button key={key} label={label} onPress={open} />
            ))}
          </RunCardView>
        );
      })}
      {over.map((run) => (
        <OutcomeView
          key={run.id}
          id={"run-" + run.id}
          outcome={show(outcome(state, run, now))}
          onOpen={open}
        />
      ))}
    </>
  );
}
