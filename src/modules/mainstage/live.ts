import type { LivePhase, LiveTurn } from "../../contracts/live.ts";
import type { Thinking } from "../../contracts/model.ts";
import { ThinkingText } from "./thinking.ts";

// Two changes of the shown thinking in one second are enough to read along.
const interval = 500;

// The thinking of one model request. `news` holds until it is published.
type Source = {
  text?: ThinkingText;
  tokens?: number;
  complete: boolean;
  news: boolean;
  changed: number;
};
type Turn = {
  shown: LiveTurn;
  // When the text or the number was last replaced.
  replaced: number;
  current?: Source;
  // Finished requests whose last text was not shown yet.
  finished: Source[];
};

// What a turn reports about itself.
export type Progress = {
  phase(phase: LivePhase): void;
  // Starts one model request. Only the latest one of a turn can report.
  thinking(): (update: Thinking) => void;
};

// The turns that run right now, in memory only. Reports arrive far more often
// than anybody looks, so a list publishes what is due when it is read. No
// timer runs and an update costs nothing but its text.
export class LiveTurns {
  private readonly turns = new Map<string, Turn>();
  private readonly now: () => number;
  // Starts at the clock, so that it also rises across a restart.
  private seq: number;
  constructor(now = Date.now) {
    this.now = now;
    this.seq = now();
  }

  open(id: string): Progress {
    const known = this.turns.get(id);
    const at = this.now();
    const turn: Turn = known ?? {
      shown: { id, phase: "received", since: at, at, seq: ++this.seq },
      replaced: -Infinity,
      finished: [],
    };
    this.turns.set(id, turn);
    return {
      phase: (phase) => {
        if (this.turns.get(id) !== turn) return;
        this.finish(turn);
        this.change(turn, { phase });
      },
      thinking: () => {
        if (this.turns.get(id) !== turn) return () => {};
        this.finish(turn);
        this.change(turn, { phase: "thinking" });
        const source: Source = { complete: false, news: false, changed: 0 };
        turn.current = source;
        return (update) => {
          if (this.turns.get(id) === turn && turn.current === source)
            this.report(source, update);
        };
      },
    };
  }

  end(id: string) {
    this.turns.delete(id);
  }

  clear() {
    this.turns.clear();
  }

  // The turns whose exchange still waits for its answer, oldest first.
  list(pending: string[]): LiveTurn[] {
    const known = new Set(pending);
    for (const id of this.turns.keys()) if (!known.has(id)) this.end(id);
    return [...this.turns.values()].map((turn) => {
      this.publish(turn);
      return { ...turn.shown };
    });
  }

  private change(turn: Turn, next: Partial<LiveTurn>, at = this.now()) {
    const entries = Object.entries(next) as [keyof LiveTurn, unknown][];
    if (entries.every(([key, value]) => turn.shown[key] === value))
      return false;
    turn.shown = {
      ...turn.shown,
      ...next,
      at: Math.max(turn.shown.at, at),
      seq: ++this.seq,
    };
    for (const key of ["text", "tokens"] as const)
      if (turn.shown[key] === undefined) delete turn.shown[key];
    return true;
  }

  private report(source: Source, { text, tokens }: Thinking) {
    if (typeof text === "string" && text)
      (source.text ??= new ThinkingText()).add(text);
    else if (Number.isSafeInteger(tokens) && tokens! >= 0)
      source.tokens = tokens;
    else return;
    source.news = true;
    source.changed = this.now();
  }

  // The words that were held back can be judged once a request is over.
  private finish(turn: Turn) {
    const source = turn.current;
    turn.current = undefined;
    if (!source || (!source.text && !source.news)) return;
    source.complete = source.news = true;
    source.changed = this.now();
    turn.finished.push(source);
  }

  private publish(turn: Turn) {
    for (;;) {
      const source = turn.finished[0] ?? turn.current;
      if (!source?.news) return;
      const due = Math.max(turn.replaced + interval, source.changed);
      const now = this.now();
      if (due > now) return;
      if (source.complete) turn.finished.shift();
      source.news = false;
      const text = source.text?.read(source.complete);
      const at = source.complete ? due : now;
      // An empty text never replaces words that somebody still reads.
      const changed = text
        ? this.change(turn, { text, tokens: undefined }, at)
        : !source.text &&
          this.change(turn, { text: undefined, tokens: source.tokens }, at);
      if (changed) turn.replaced = at;
    }
  }
}
