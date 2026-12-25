import type { Mark } from "../../../client/progress.js";
import { Icon, Spinner, type Tone } from "../ui";

/** The color of a state. Its shape and its name beside it say the same. */
export const tones: Record<Mark, Tone> = {
  running: "green",
  waiting: "amber",
  alert: "amber",
  failed: "red",
  done: "muted",
  stopped: "muted",
  unknown: "muted",
};

/** What a run, a job or a subagent is up to. */
export function RunMark({ mark, size = 13 }: { mark: Mark; size?: number }) {
  // The ring is drawn to its edge, the icons are not.
  if (mark === "running") return <Spinner size={size - 1} />;
  return (
    <Icon
      name={
        mark === "waiting"
          ? "clock"
          : mark === "alert"
            ? "alert"
            : mark === "failed"
              ? "close"
              : mark === "done"
                ? "check"
                : mark === "stopped"
                  ? "stop"
                  : "question"
      }
      size={size}
      tone={tones[mark]}
    />
  );
}
