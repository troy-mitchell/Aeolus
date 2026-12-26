import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { parseAddress } from "../../client/address.js";
import { move, resting } from "../../client/archive.js";
import { commands, type Outcome as Result } from "../../client/commands.js";
import type { Request } from "../../client/compose.js";
import { connection, ConnectionError } from "../../client/connection.js";
import { drafts, type Sent } from "../../client/draft.js";
import type { problems } from "../../client/labels.js";
import { liveTurns } from "../../client/live.js";
import { title } from "../../client/model.js";
import { positions } from "../../client/position.js";
import { settled } from "../../client/reading.js";
import { reuse } from "../../client/reuse.js";
import type { Action, Question } from "../../client/run.js";
import type { Saved } from "../../client/saved.js";
import type { State } from "../../client/snapshot.js";
import { stored } from "../../client/stored.js";
import { language, tr, translations } from "../../client/text.js";
import {
  exists,
  floats,
  home as root,
  same,
  type Place,
} from "../../client/trail.js";
import chinese from "../../ui/zh-CN.json";
import { access, type Door, type Outcome } from "./access";
import { newRequestId, platform } from "./platform";
import { device, scoped, type Drafts } from "./storage";
import { trail } from "./trail";
import { commandNotice, confirm, store, toast, type Theme } from "./ui";

translations(chinese);

export type Problem = keyof typeof problems;
export type Page = Place["page"];
export type Language = "default" | "en" | "zh-CN";

/** The sheets that any screen can show, with what each one needs. */
export type Sheets = {
  Actions: {};
  ArchivedConversation: { subject: string };
  /** `id` of an inbox item */
  Decision: { id: string };
  ConversationSettings: { subject: string };
  DeleteConversation: { subject: string };
  NewProject: {};
  Search: {};
  Usage: {};
  /** `run` and the attempt it showed when it was opened */
  AttemptDetail: { run: string; attempt?: string };
  History: {};
  Shortcuts: {};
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
  /** How far the sign-in of a browser is. The app leaves it out. */
  progress?: "connecting" | "loading";
  /** Empty until `phase` is "ready". */
  state: State;
  /** Whether `state` is current. */
  online: boolean;
  /**
   * The messages that this `state` does not have yet, by conversation. No
   * count includes them.
   */
  sent: Record<string, Sent>;
  /** The language of tr(). Changing it draws every screen again. */
  language: string;
  preferences: { theme: Theme; language: Language; keys: boolean };
  page: Page;
  /** The open conversation, "main" for the console. */
  subject: string;
  /** The entry open() asked for. A new `seq` asks again. */
  entry?: { id: string; visit: boolean; seq: number };
  /** The project that floats above the console, or above one of its pages. */
  float?: { subject: string; entry?: View["entry"] };
  /** Fold or unfold every turn. A new `seq` asks again. */
  fold?: { folded: boolean; seq: number };
  /** The user came back to this place. */
  returned: boolean;
  /** Whether the system back action leads to an earlier place. */
  returns: boolean;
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
  ...root,
  entry: undefined,
  float: undefined,
  fold: undefined,
  returned: false,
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
    sent: {},
    language: "en",
    preferences: {
      theme: preference("theme", ["system", "light", "dark"]),
      language: preference("language", ["default", "en", "zh-CN"]),
      keys: preference("keys", ["on", "off"]) === "on",
    },
    ...home,
    returns: false,
  });
  const way = trail((place) => {
    const { state } = view.get();
    if (!exists(state, place)) return false;
    update({ ...arrive(place, state), returned: true });
    return true;
  });
  let count = 0;
  const asked = (id: string | undefined, visit: boolean) =>
    id ? { id, visit, seq: ++count } : undefined;
  const sheet = <Name extends keyof Sheets>(name: Name, params: Sheets[Name]) =>
    ({ key: ++count, name, params }) as OpenSheet;
  /** What a place shows at first. An old address also opens the usage. */
  function arrive({ page, subject, usage }: Place, state: State) {
    const sheets = usage && state.quotaEnabled ? [sheet("Usage", {})] : [];
    return { ...home, page, subject, sheets };
  }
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
    next.returns = way.returns(next);
    view.set(next);
  }
  function enter(next: Place, change: Partial<View> = {}) {
    const now = view.get();
    if (!same(now, next)) way.enter(now, next, !!change.entry);
    update({ ...home, ...next, ...change });
  }
  update({});

  type Client = ReturnType<typeof connection>;
  type Live = {
    client: Client;
    store: Drafts & { follow(state: State): void };
    commands: ReturnType<typeof commands>;
    drafts: ReturnType<typeof drafts>;
    places: ReturnType<typeof positions>;
  };
  let live: Live | undefined;
  // Beside the view, so that nothing but a block of the console is drawn when
  // one changes. It is never stored.
  const turns = liveTurns({
    read: () => api("live"),
    timers: globalThis,
    now: Date.now,
  });
  // A connection that has not shown a snapshot yet. While it is `saving` the
  // stored connection may already be the new one.
  let attempt:
    | { client: Client; end: (outcome: Outcome) => void; saving?: boolean }
    | undefined;

  // Late answers of this connection count for nothing.
  function leave() {
    live?.commands.abandon();
    live?.client.close();
    live = undefined;
    turns.keep(nothing);
  }
  function abandon() {
    attempt?.client.close();
    attempt?.end({ connected: false });
    attempt = undefined;
  }
  // Nothing of the present connection is lost before the new one has shown
  // an authenticated snapshot and is saved.
  const dial: Door["dial"] = (saved, { save, waits, loading }) => {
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
      const own = stored(scoped(origin));
      const messages = drafts({
        store: own,
        commands: {
          identify: () => live!.commands.identify(),
          deliver: (...message) => live!.commands.deliver(...message),
        },
        state: () => view.get().state,
        online: () => live?.client === client && view.get().online,
        now: Date.now,
        say: toast,
        changed: () => update({ sent: messages.sent() }),
      });
      // The first snapshot already tells what became of them.
      messages.load();
      const client = connection(platform(origin), saved.token, {
        loading,
        requests: messages.requests,
        async render(state, receipts) {
          if (!ready) {
            if (save)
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
            // Another daemon starts at the console.
            if (live) way.clear();
            leave();
            live = {
              client,
              store: own,
              commands: commands({
                ...client,
                store: own,
                newId: newRequestId,
                settled: (id) => settled(view.get().state, id),
              }),
              drafts: messages,
              places: positions(own, Date.now),
            };
            // The connection before this one can have changed them since.
            messages.load();
            messages.follow(state, receipts);
            const first = way.start();
            update({
              ...(first && exists(state, first) ? arrive(first, state) : home),
              phase: "ready",
              connection: { host, port },
              state,
              online: true,
              sent: messages.sent(state),
              problem: undefined,
            });
            end({ connected: true });
            messages.next();
          }
          if (live?.client !== client) return;
          live.store.follow(state);
          turns.keep(state);
          way.prune((place) => exists(state, place));
          const { state: shown, online, page, subject, float } = view.get();
          if (shown === state && online) return;
          messages.follow(state, receipts);
          // The open project can disappear, and the one that floats.
          const lost = (subject: string) =>
            !exists(state, { page: "chat", subject });
          const gone = page === "chat" && lost(subject);
          const sinks = !!float && lost(float.subject);
          if (gone) way.clear();
          const left = sinks ? float.subject : gone ? subject : undefined;
          // Another client or the daemon did it.
          if (left && moving !== left && resting(state, left))
            toast(tr("This conversation is archived. Its draft is kept."));
          update({
            state,
            online: true,
            sent: messages.sent(state),
            problem: undefined,
            ...(gone && { ...root, entry: undefined }),
            ...(sinks && { float: undefined }),
          });
          messages.next();
        },
        offline(error) {
          if (ready) {
            if (live?.client === client && view.get().online)
              update({ online: false });
          } else if (waits) update({ problem: error?.kind });
          else fail(error?.kind ?? "unreachable");
        },
        logout() {
          if (!ready) return fail("token");
          if (live?.client === client) leave();
          refused();
        },
      });
      attempt = { client, end };
    });
  };
  const api = (path: string, body?: object): Promise<any> =>
    live?.client.api(path, body) ??
    Promise.reject(new ConnectionError("unreachable"));
  const { refused, ...entry } = access({
    view: view.get,
    update,
    dial,
    api,
    cancel() {
      if (!attempt?.saving) abandon();
    },
    leave(change) {
      abandon();
      leave();
      // Whoever has to sign in again returns to the same place.
      if (!change.problem) way.clear();
      update({
        ...home,
        phase: "setup",
        state: nothing,
        online: false,
        sent: {},
        ...change,
      });
    },
  });

  /**
   * Send a command once. Resolves with the daemon's receipt after the
   * snapshot includes it. Otherwise it explains the problem in a toast and
   * resolves to undefined, and the draft must stay. The daemon records the
   * same command only once, even if the app ended before the answer. `say`
   * takes the explanation to another place, or nowhere for what the app sends
   * by itself.
   */
  async function submit(
    path: string,
    body: object,
    say: (note: string) => void = toast,
  ) {
    const target = live?.commands;
    if (!target) return;
    if (!view.get().online) return void say(tr("Offline. Draft kept."));
    let outcome = await target.submit(path, body);
    if (outcome.confirm && (await ask(outcome.confirm, tr("Send"))))
      outcome = await target.submit(path, body, true);
    if (say === toast && (outcome.note || outcome.result))
      commandNotice(path, outcome.note);
    else if (outcome.note) say(outcome.note);
    return outcome.result;
  }
  /**
   * Submit a command that replaces an unconfirmed one of the same path. It
   * says nothing, so the caller has to show what became of it.
   */
  const settle = async (path: string, body: object): Promise<Result> =>
    (await live?.commands.submit(path, body, true)) ?? {};

  /** The conversation that this client archives or restores right now. */
  let moving: string | undefined;
  /** Whether the snapshot shows the change. A toast explains a failure. */
  async function shelve(subject: string, action: "archive" | "restore") {
    const target = live?.client;
    if (!target || moving === subject) return false;
    if (!view.get().online) {
      toast(tr("Offline. Nothing was changed."));
      return false;
    }
    moving = subject;
    const { done, note } = await move(
      { ...target, newId: newRequestId },
      subject,
      action,
    );
    moving = undefined;
    if (live?.client !== target) return false;
    if (note) toast(note);
    return !!done;
  }
  /** Bring a conversation back to the list or, with `show`, to the screen. */
  async function restore(subject: string, show = false) {
    if (!(await shelve(subject, "restore"))) return false;
    if (show) peek(subject);
    else toast(tr("Restored") + " · " + title(view.get().state, subject));
    return true;
  }
  /** See actions.open(). */
  function open(subject: string, entry?: string, visit = false) {
    const next: Place = { page: "chat", subject };
    if (exists(view.get().state, next))
      enter(next, { entry: asked(entry, visit) });
  }
  /** See actions.peek(). */
  function peek(subject: string, entry?: string, visit = false) {
    const now = view.get();
    if (!floats(now, subject)) return open(subject, entry, visit);
    if (!exists(now.state, { page: "chat", subject })) return;
    const same = now.float?.subject === subject && !entry;
    update({
      drawer: undefined,
      sheets: [],
      float: same ? now.float : { subject, entry: asked(entry, visit) },
    });
  }

  return {
    view,
    close() {
      abandon();
      leave();
    },
    actions: {
      ...entry,

      /** The state right now, for an event. To draw it use useSession(). */
      state: (): State => view.get().state,
      /** Read or write below /v1/. Rejects with a ConnectionError. */
      api,
      async reconnect() {
        if (!view.get().online) await live?.client.reconnectNow();
      },
      submit,
      settle,
      /** What the console does with each message. See client/live.js. */
      turns,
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
      /**
       * Drafts of the connected daemon. On a phone and in a browser that stays
       * signed in they survive the end of the process.
       */
      get drafts(): Drafts {
        if (!live) throw Error("Not connected");
        return live.store;
      },
      /** What the user writes and sends to a conversation. */
      draft: (subject: string) => live!.drafts.of(subject),
      /** Ask before something happens. `action` names it. */
      agree: ask,
      /**
       * Where the user stopped reading each conversation of the connected
       * daemon. Undefined after signing out.
       */
      places: () => live?.places,

      /**
       * Open a conversation, "main" for the console, and scroll to an entry.
       * `visit` marks the entry as read, which only the inbox does. Nothing
       * happens if the conversation is gone.
       */
      open,
      /**
       * Show a conversation that the user pressed, with the arguments of
       * open(). Every press uses this one, and it alone decides how: from the
       * console a project floats above it, and anywhere else it takes the
       * place. A floating project gives way to the next one, so there is
       * never a second one above it.
       */
      peek,
      /** Show the floating project in full, at the same place. */
      expand() {
        const { float } = view.get();
        if (!float) return;
        const { subject, entry } = float;
        enter({ page: "chat", subject }, { entry });
      },
      /** Close the floating project. The console is where it was. */
      land: () => update({ float: undefined }),
      /** The place below everything else right now, for an event. */
      place: (): Place => {
        const { page, subject } = view.get();
        return { page, subject };
      },
      /**
       * Take a conversation out of the list without a question, because the
       * toast can undo it. One that was on the screen returns there, or floats
       * again.
       */
      async archive(subject: string) {
        const { float, page, state, subject: below } = view.get();
        const shown = float?.subject ?? (page === "chat" && below);
        const name = title(state, subject);
        if (!(await shelve(subject, "archive"))) return;
        // A restore or deletion can arrive through another screen or device.
        // An earlier Undo must never restore a later archive of this subject.
        const target = live?.client;
        const at = resting(view.get().state, subject)?.at;
        if (!target || at === undefined) return;
        const current = () =>
          live?.client === target &&
          resting(view.get().state, subject)?.at === at;
        toast(tr("Archived") + " · " + name, {
          label: tr("Undo"),
          watch(withdraw) {
            const check = () => {
              if (!current()) withdraw();
            };
            check();
            return view.subscribe(check);
          },
          run() {
            if (current()) void restore(subject, shown === subject);
          },
        });
      },
      restore,
      /** Fold every turn of the console, or unfold them. */
      fold: (folded: boolean) => update({ fold: { folded, seq: ++count } }),
      /** Show a page. It closes the drawer and every sheet. */
      go: (page: Page) => enter({ page, subject: view.get().subject }),
      /** Return to the place before this one, or else to the console. */
      back() {
        if (way.back()) return;
        way.clear();
        update({ ...home, returned: true });
      },
      /** Show a sheet above the others. It closes the drawer. */
      show<Name extends keyof Sheets>(
        name: Name,
        ...[params]: {} extends Sheets[Name] ? [] : [Sheets[Name]]
      ) {
        const next = sheet(name, (params ?? {}) as Sheets[Name]);
        update({ drawer: undefined, sheets: [...view.get().sheets, next] });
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
      /** Whether a browser answers keys without Ctrl. See client/keys.js. */
      setKeys(keys: boolean) {
        device.set("aeolus.keys", keys ? "on" : "off");
        update({ preferences: { ...view.get().preferences, keys } });
      },
      toast,
      confirm,
    },
  };
}

// A question that names something comes with its title. The others put it and
// what follows from it into one string.
function ask(question: Question, action: string, danger = false) {
  if (typeof question === "object")
    return confirm({ ...question, action, danger });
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

/**
 * Keeps what is inside as it is while `still` says so of the next view. It
 * selects and draws nothing then, and catches up once at the end. `shown` is
 * the view on the screen.
 */
export function Still(props: {
  still: (next: View, shown: View) => boolean;
  children: ReactNode;
}) {
  const session = useContext(Current)!;
  const { view } = session;
  const latest = useRef(props.still);
  const [gate] = useState(() => {
    const own = store(view.get());
    const pass = () => {
      const next = view.get();
      if (!latest.current(next, own.get())) own.set(next);
    };
    return { own, pass, session: { ...session, view: own } };
  });
  useLayoutEffect(() => view.subscribe(gate.pass), [view, gate]);
  useLayoutEffect(() => {
    latest.current = props.still;
    gate.pass();
  }, [gate, props.still]);
  return (
    <Current.Provider value={gate.session}>{props.children}</Current.Provider>
  );
}

/** What a component does. The functions never change. */
export const useActions = (): Actions => useContext(Current)!.actions;
