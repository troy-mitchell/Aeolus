import { useLayoutEffect, useState } from "react";
import { drafting } from "../../../client/draft.js";
import type { Reader } from "../../../client/position.js";
import { receipts } from "../../../client/reading.js";
import { transcript } from "../../../client/transcript.js";
import { useActions } from "../session";
import type { Store } from "../storage";

/** The field of a composer, for one that continues in its place. */
export type Cursor = {
  focused: boolean;
  selection?: { start: number; end: number };
};

/** Where a conversation stands in the moment another one takes its place. */
export type Handed = {
  /** What the list shows, or nothing at its end. */
  start?: { key: string; offset: number; part?: number };
  reader: Reader & { seen: Set<string> };
  first?: string;
  /** The rows on display, which stay for a reader who is not at the end. */
  display?: Set<string>;
  cursor: Cursor;
};

type Visit = {
  /** Undefined before the list has opened. */
  hand?: () => Handed | undefined;
  /** Another one continues it, so this one writes nothing down any more. */
  replaced: boolean;
};

/** What the visits to one conversation share, also after the last one ended. */
type Shared = {
  pages: ReturnType<typeof transcript>;
  reads: ReturnType<typeof receipts>;
  draft: ReturnType<typeof drafting>;
  mounted: Set<Visit>;
  /** Called once the newest visit shows its place. */
  waiting: Set<() => void>;
};
type Memory = {
  shared: Map<string, Shared>;
  /** The last request of open() that was shown. */
  seq: number;
};
const memories = new WeakMap<Store, Memory>();
function remember(store: Store) {
  let memory = memories.get(store);
  if (!memory) {
    memory = { shared: new Map(), seq: 0 };
    memories.set(store, memory);
  }
  return memory;
}

/**
 * One mounted conversation. The console and a floating project have their own
 * folds, receipts and draft. The full conversation that takes the place of
 * the floating one is mounted while that one still fades. It shares all three
 * with it and starts with what it `handed` over.
 */
export function useVisit(subject: string) {
  const { drafts, state } = useActions();
  const [visit] = useState(() => {
    const memory = remember(drafts);
    let shared = memory.shared.get(subject);
    if (!shared) {
      shared = {
        pages: transcript(),
        reads: receipts(),
        draft: drafting(drafts, subject, state),
        mounted: new Set(),
        waiting: new Set(),
      };
      memory.shared.set(subject, shared);
    }
    const [before] = [...shared.mounted].slice(-1);
    const own: Visit = { replaced: false };
    return { memory, shared, own, handed: before?.hand?.() };
  });
  const { shared, own } = visit;
  useLayoutEffect(() => {
    const { mounted, reads, pages } = shared;
    for (const other of mounted) other.replaced = true;
    mounted.add(own);
    return () => {
      mounted.delete(own);
      if (mounted.size) return;
      reads.leave();
      pages.leave();
    };
  }, [shared, own]);
  return visit;
}

// Longer than any phone needs to lay out a conversation. The floating one that
// goes too early shows an empty screen.
const PATIENCE = 4000;
/** Resolves once a conversation that is about to mount was seen in its place. */
export function placed(store: Store, subject: string) {
  const waiting = remember(store).shared.get(subject)?.waiting;
  return new Promise<void>((resolve) => {
    if (!waiting) return resolve();
    const done = () => {
      clearTimeout(timer);
      waiting.delete(done);
      // It has its place, but the next frame can still be drawn without it.
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    };
    const timer = setTimeout(done, PATIENCE);
    waiting.add(done);
  });
}
