import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { parseAddress } from "../../client/address.js";
import { commands } from "../../client/commands.js";
import type { Request } from "../../client/compose.js";
import { connection, ConnectionError } from "../../client/connection.js";
import type { problems } from "../../client/labels.js";
import { known } from "../../client/model.js";
import { reuse } from "../../client/reuse.js";
import type { Action } from "../../client/run.js";
import type { Saved } from "../../client/saved.js";
import type { State } from "../../client/snapshot.js";
import { language, tr, translations } from "../../client/text.js";
import chinese from "../../ui/zh-CN.json";
import { newRequestId, platform } from "./platform";
import { device, forget, load, save, scoped, type Store } from "./storage";
import { confirm, store, toast, type Theme } from "./ui";

translations(chinese);

export type Problem = keyof typeof problems;
export type Page = "chat" | "inbox" | "usage" | "settings";
export type Language = "default" | "en" | "zh-CN";

/** The sheets that any screen can show, with what each one needs. */
export type Sheets = {
  Actions: {};
  /** `id` of an inbox item */
  Decision: { id: string };
  ConversationSettings: { subject: string };
  NewProject: {};
  Search: {};
  /** `run` and the attempt it showed when it was opened */
  AttemptDetail: { run: string; attempt?: string };
  History: {};
  /** An `action` of the job `run` that asks for a message */
  JobMessage: { run: string; action: Action };
};
export type OpenSheet = {
  [Name in keyof Sheets]: { key: number; name: Name; params: Sheets[Name] };
}[keyof Sheets];

/** What useSession() selects from. */
export type View = {
  /** "starting" has a saved connection without its first snapshot. */
  phase: "starting" | "setup" | "ready";
  /** The saved address. The token stays in the session. */
  connection?: { host: string; port: number };
  /** Why the start or the last connection failed. */
  problem?: Problem;
  /** Empty until `phase` is "ready". */
  state: State;
  /** Whether `state` is current. */
  online: boolean;
  /** The language of tr(). Changing it draws every screen again. */
  language: string;
  preferences: { theme: Theme; language: Language };
  page: Page;
  /** The open conversation, "main" for the console. */
  subject: string;
  /** The entry open() asked for. A new `seq` asks again. */
  entry?: { id: string; visit: boolean; seq: number };
  drawer?: "left" | "right";
  sheets: OpenSheet[];
};

const nothing: State = {
  throughSeq: 0,
  profiles: [],
  subjects: [],
  entries: [],
  inputs: [],
  runs: [],
  inbox: [],
  exchanges: [],
};
const home = {
  page: "chat",
  subject: "main",
  entry: undefined,
  drawer: undefined,
  sheets: [],
} satisfies Partial<View>;

function preference<T extends string>(key: string, values: T[]): T {
  const value = device.get("aeolus." + key);
  return values.find((v) => v === value) ?? values[0];
}

function createSession() {
  const view = store<View>({
    phase: "starting",
    state: nothing,
    online: false,
    language: "en",
    preferences: {
      theme: preference("theme", ["system", "light", "dark"]),
      language: preference("language", ["default", "en", "zh-CN"]),
    },
    ...home,
  });
  function update(change: Partial<View>) {
    const next = { ...view.get(), ...change };
    // Follow the daemon until the user chooses, and the device before that.
    const chosen =
      next.preferences.language === "default"
        ? (next.state.language ??
          Intl.DateTimeFormat().resolvedOptions().locale)
        : next.preferences.language;
    next.language = chosen?.startsWith("zh") ? "zh-CN" : "en";
    language(next.language);
    view.set(next);
  }
  update({});

  type Client = ReturnType<typeof connection>;
  type Live = {
    client: Client;
    store: Store;
    commands: ReturnType<typeof commands>;
  };
  let live: Live | undefined;
  // A connection that has not shown a snapshot yet. While it is `saving` the
  // stored connection may already be the new one.
  let attempt:
    | { client: Client; end: (outcome: Outcome) => void; saving?: boolean }
    | undefined;
  let count = 0;

  /** Without `problem` a newer attempt took over. */
  type Outcome = { connected: boolean; problem?: Problem };

  // Late answers of this connection count for nothing.
  function leave() {
    live?.commands.abandon();
    live?.client.close();
    live = undefined;
  }
  function abandon() {
    attempt?.client.close();
    attempt?.end({ connected: false });
    attempt = undefined;
  }
  // Nothing of the present connection is lost before the new one has shown
  // an authenticated snapshot and `typed` ones are saved.
  function dial(saved: Saved, typed: boolean): Promise<Outcome> {
    const { host, port } = saved;
    const parsed = parseAddress(host, String(port));
    if ("problem" in parsed)
      return Promise.resolve({ connected: false, problem: parsed.problem });
    const { origin } = parsed.address;
    abandon();
    return new Promise((end) => {
      function fail(problem: Problem) {
        client.close();
        attempt = undefined;
        end({ connected: false, problem });
      }
      let ready = false;
      const client = connection(platform(origin), saved.token, {
        async render(state) {
          if (!ready) {
            if (typed)
              try {
                if (attempt?.client === client) attempt.saving = true;
                await save(saved);
              } catch {
                if (attempt?.client === client) fail("storage");
                return;
              }
            if (attempt?.client !== client) return;
            ready = true;
            attempt = undefined;
            leave();
            const store = scoped(origin);
            live = {
              client,
              store,
              commands: commands({ ...client, store, newId: newRequestId }),
            };
            update({ ...home, phase: "ready", connection: { host, port } });
            end({ connected: true });
          }
          if (live?.client !== client) return;
          const { state: shown, online, subject } = view.get();
          if (shown === state && online) return;
          // The open project can disappear.
          const gone = !known(state, subject);
          update({
            state,
            online: true,
            problem: undefined,
            ...(gone && { subject: "main", entry: undefined }),
          });
        },
        offline(error) {
          if (ready) {
            if (live?.client === client && view.get().online)
              update({ online: false });
          } else if (typed) fail(error?.kind ?? "unreachable");
          else update({ problem: error?.kind });
        },
        logout() {
          if (!ready && typed) return fail("token");
          if (attempt?.client === client) attempt = undefined;
          end({ connected: false });
          if (live?.client === client) leave();
          update({ ...home, ...signedOut, problem: "token" });
        },
      });
      attempt = { client, end };
    });
  }
  const signedOut = { phase: "setup", state: nothing, online: false } as const;

  async function resume() {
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
    const { problem } = await dial(saved, false);
    if (problem) update({ phase: "setup", problem });
  }

  /**
   * Send a command once. Resolves with the daemon's receipt after the
   * snapshot includes it. Otherwise it explains the problem in a toast and
   * resolves to undefined, and the draft must stay. The daemon records the
   * same command only once, even if the app ended before the answer.
   */
  async function submit(path: string, body: object) {
    const target = live?.commands;
    if (!target) return;
    if (!view.get().online) return void toast(tr("Offline. Draft kept."));
    let outcome = await target.submit(path, body);
    if (outcome.confirm && (await ask(outcome.confirm, tr("Send"))))
      outcome = await target.submit(path, body, true);
    if (outcome.note) toast(outcome.note);
    return outcome.result;
  }

  return {
    view,
    close() {
      abandon();
      leave();
    },
    actions: {
      /** Connect with the saved connection, or show the setup without one. */
      resume: () => void resume(),
      /** Leave the start for the setup. resume() goes back. */
      edit() {
        abandon();
        update({ phase: "setup", problem: undefined });
      },
      /**
       * Check a typed connection, save it and use it. A failure changes
       * nothing and names the problem. A newer call ends this one without a
       * problem.
       */
      connect: (saved: Saved) => dial(saved, true),
      /**
       * Stop a connect() on its way. It then ends without a problem. Once the
       * daemon has accepted the token it is too late, and connect() succeeds.
       */
      cancel() {
        if (!attempt?.saving) abandon();
      },
      /** Forget the token and leave. Drafts stay for the same daemon. */
      async signOut() {
        abandon();
        leave();
        update({
          ...home,
          ...signedOut,
          connection: undefined,
          problem: undefined,
        });
        await forget().catch(() => update({ problem: "storage" }));
      },

      /** The state right now, for an event. To draw it use useSession(). */
      state: (): State => view.get().state,
      /** Read or write below /v1/. Rejects with a ConnectionError. */
      api: (path: string, body?: object): Promise<any> =>
        live?.client.api(path, body) ??
        Promise.reject(new ConnectionError("unreachable")),
      submit,
      /**
       * Submit a request of a shared model after asking its question, if it
       * has one. `action` names what happens and `danger` marks it.
       */
      async perform(
        { path, body, confirm: question }: Request,
        action = tr("Confirm"),
        danger = false,
      ) {
        if (!question || (await ask(question, action, danger)))
          return submit(path, body);
      },
      /** Drafts of the connected daemon. They survive the end of the process. */
      get drafts(): Store {
        if (!live) throw Error("Not connected");
        return live.store;
      },

      /**
       * Open a conversation, "main" for the console, and scroll to an entry.
       * `visit` marks the entry as read, which only the inbox does. Nothing
       * happens if the conversation is gone.
       */
      open(subject: string, entry?: string, visit = false) {
        if (!known(view.get().state, subject)) return;
        update({
          ...home,
          subject,
          entry: entry ? { id: entry, visit, seq: ++count } : undefined,
        });
      },
      /** Show a page. It closes the drawer and every sheet. */
      go: (page: Page) => update({ page, drawer: undefined, sheets: [] }),
      /** Show a sheet above the others. It closes the drawer. */
      show<Name extends keyof Sheets>(
        name: Name,
        ...[params]: {} extends Sheets[Name] ? [] : [Sheets[Name]]
      ) {
        const sheet = { key: ++count, name, params: params ?? {} } as OpenSheet;
        update({ drawer: undefined, sheets: [...view.get().sheets, sheet] });
      },
      hide: (key: number) =>
        update({ sheets: view.get().sheets.filter((s) => s.key !== key) }),
      /** Open a side panel that is a drawer at this width, or close it. */
      drawer: (drawer?: "left" | "right") => update({ drawer }),

      setTheme(theme: Theme) {
        device.set("aeolus.theme", theme);
        update({ preferences: { ...view.get().preferences, theme } });
      },
      setLanguage(language: Language) {
        device.set("aeolus.language", language);
        update({ preferences: { ...view.get().preferences, language } });
      },
      toast,
      confirm,
    },
  };
}

// The shared models put a question and what follows from it into one string.
function ask(question: string, action: string, danger = false) {
  const [, title = action, text = question] =
    /^([^?？.。\n]+[?？])\s*(.*)$/s.exec(question) ?? [];
  return confirm({ title, text, action, danger });
}

type Session = ReturnType<typeof createSession>;
export type Actions = Session["actions"];
const Current = createContext<Session | undefined>(undefined);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session] = useState(createSession);
  useEffect(() => {
    session.actions.resume();
    return session.close;
  }, [session]);
  return <Current.Provider value={session}>{children}</Current.Provider>;
}

/**
 * Select what a component shows: `useSession((s) => s.online)`. It draws
 * again only if the selected data changed. The selector may build plain
 * data, for example the rows of a view model. Rows with an equal content
 * and the same `key` or `id` keep their identity, so memo() works for them.
 */
export function useSession<T>(select: (view: View) => T): T {
  const { view } = useContext(Current)!;
  const last = useRef<{ view: View; select: typeof select; value: T }>(
    undefined,
  );
  function read() {
    const old = last.current;
    const now = view.get();
    if (old?.view === now && old.select === select) return old.value;
    const value = reuse(old?.value, select(now));
    last.current = { view: now, select, value };
    return value;
  }
  return useSyncExternalStore(view.subscribe, read, read);
}

/** What a component does. The functions never change. */
export const useActions = (): Actions => useContext(Current)!.actions;
