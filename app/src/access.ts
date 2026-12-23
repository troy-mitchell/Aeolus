import type { Saved } from "../../client/saved.js";
import type { Problem, View } from "./session";
import { forget, load, save } from "./storage";

/** Without `problem` a newer attempt took over. */
export type Outcome = { connected: boolean; problem?: Problem };

/** What the session offers here. */
export type Door = {
  view: () => View;
  update: (change: Partial<View>) => void;
  /**
   * Replace the present connection as soon as the new one has shown an
   * authenticated snapshot. `save` runs before that and can still prevent it.
   * The first failure ends the attempt, unless it `waits` for the daemon. A
   * newer call ends this one without a problem.
   */
  dial: (
    saved: Saved,
    options: {
      save?: (saved: Saved) => unknown;
      waits?: boolean;
      /** The daemon accepted the token and is sending the snapshot. */
      loading?: () => void;
    },
  ) => Promise<Outcome>;
  /** Stop a dial() on its way, unless it is saving already. */
  cancel: () => void;
  /** End every connection and show the setup without anything of its state. */
  leave: (change: Partial<View>) => void;
  api: (path: string, body?: object) => Promise<any>;
};

/** Getting in and out. The first five are actions of the session. */
export type Access = {
  /** Connect with the saved connection, or show the setup without one. */
  resume(): void;
  /** Leave the start for the setup. resume() goes back in the app. */
  edit(): void;
  /**
   * Check a typed connection, save it and use it. A failure names the
   * problem, and the app keeps the present connection. A newer call ends this
   * one without a problem. Only a browser can be asked to `remember` the
   * device in place of the token.
   */
  connect(saved: Saved, remember?: boolean): Promise<Outcome>;
  /**
   * Stop a connect() on its way. It then ends without a problem. Once the
   * daemon has accepted the token it is too late, and connect() succeeds.
   */
  cancel(): void;
  /**
   * Forget the token and leave. The app keeps drafts for the same daemon and
   * a browser drops them.
   */
  signOut(): void;
  /** The daemon refused the token of the connection in use. */
  refused(): void;
};

/**
 * One saved connection that the user can edit. `access.web.ts` is the sign-in
 * of a page that the daemon serves itself.
 */
export function access({ update, dial, cancel, leave }: Door): Access {
  return {
    async resume() {
      let saved: Saved | undefined;
      try {
        saved = await load();
      } catch {
        return update({ phase: "setup", problem: "storage" });
      }
      if (!saved) return update({ phase: "setup" });
      const { host, port } = saved;
      update({
        phase: "starting",
        connection: { host, port },
        problem: undefined,
      });
      // A network problem keeps the connection and goes on retrying.
      const { problem } = await dial(saved, { waits: true });
      if (problem) update({ phase: "setup", problem });
    },
    edit: () => leave({ problem: undefined }),
    connect: (saved) => dial(saved, { save }),
    cancel,
    async signOut() {
      leave({ connection: undefined, problem: undefined });
      await forget().catch(() => update({ problem: "storage" }));
    },
    // The setup shows the saved address again.
    refused: () => leave({ problem: "token" }),
  };
}
