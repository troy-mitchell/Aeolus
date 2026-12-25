// What the user writes to a conversation, until the daemon has it: the text in
// the composer and the messages on their way. A floating conversation and the
// full one can be mounted together for a moment, and a message can be under
// way after both are gone. Only these objects write either of them, so no text
// is overwritten, lost or sent twice.
import { answered, draftKey, edit, prepare } from "./compose.js";
import { active } from "./model.js";
import { tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Entry} Entry
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./commands.js").Receipt} Receipt
 * @typedef {import("./compose.js").Draft} Draft
 * @typedef {import("./compose.js").Mode} Mode
 * @typedef {import("./compose.js").Request} Request
 *
 * The part of stored() that a draft needs.
 * @typedef {object} Store
 * @property {(key: string) => string | null} get
 * @property {(key: string, value: string) => void} set
 * @property {(key: string) => void} remove
 * @property {() => string[]} keys
 * @property {(key: string, change: () => void) => () => void} watch
 *
 * What a composer draws. A new `back` means that the user took a message back
 * to change it, so the field should have the focus.
 * @typedef {{ text: string, back: number }} Writing
 *
 * A message that the daemon has not confirmed. `id` is its request ID. Nobody
 * knows whether an "unconfirmed" one arrived, and what is "behind" it waits
 * for the user. A "waiting" one has never left. It does once its turn begins,
 * which can take hours.
 * @typedef {object} Message
 * @property {string} id
 * @property {string} path
 * @property {{ text: string, mode?: string }} body
 * @property {number} at When it was sent, by the client's clock.
 * @property {"sending" | "waiting" | "behind" | "unconfirmed"} status
 *
 * What a conversation shows of them. `arrived` are those that this very state
 * has, each with the entry that takes its place.
 * @typedef {{ messages: Message[], arrived: { id: string, entry?: string }[] }} Sent
 *
 * What the device keeps. `left` is set before it leaves for the first time.
 * From then on the daemon may have it.
 * @typedef {Pick<Message, "path" | "body" | "at"> & { address: string, left?: boolean }} Kept
 * @typedef {Kept & { id: string, flying?: boolean, receipt?: Receipt, seen?: boolean }} Letter
 *
 * What a composer uses for its conversation.
 * @typedef {ReturnType<typeof drafting>} Drafting
 *
 * What only the composer can do with a press.
 * @typedef {object} Outlets
 * @property {(question: Notice) => void} ask Open the decision of a question.
 * @property {(question: NonNullable<Request["confirm"]>, mode?: Mode) => Promise<boolean>} agree
 *
 * @typedef {object} Needs
 * @property {Store} store
 * @property {Pick<ReturnType<typeof import("./commands.js").commands>, "identify" | "deliver">} commands
 * @property {() => State} state The state on the screen.
 * @property {() => boolean} online
 * @property {() => number} now
 * @property {(note: string) => void} say
 * @property {() => void} changed The messages of a conversation have changed.
 */

const KEPT = "aeolus.message.";
/** @param {string} conversation @param {string} id */
const keep = (conversation, id) => KEPT + conversation + "." + id;
/** @param {string | null} text @returns {any} */
function decode(text) {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}
/** @param {any} kept @returns {kept is Kept} */
const valid = (kept) =>
  typeof kept?.path === "string" &&
  typeof kept.body?.text === "string" &&
  typeof kept.address === "string" &&
  Number.isFinite(kept.at);

/**
 * The entry of a message, by what its receipt identifies and never by its
 * text. Another client can send the same words.
 * @param {State} state
 * @param {string} conversation
 * @param {{ path: string }} message
 * @param {Receipt} receipt
 * @returns {Entry | undefined}
 */
export function locate(state, conversation, { path }, receipt) {
  const { exchangeId, inputId, itemId, runId } = receipt;
  const question = /^inbox\/(.+)\/answer$/.exec(path)?.[1];
  return state.entries.find((e) => {
    if (e.subject !== conversation) return false;
    if (itemId) return e.id === itemId;
    // The daemon's note about a message that failed names it as well.
    if (inputId)
      return e.id === inputId || (e.inputId === inputId && e.role === "You");
    if (question) return e.answerTo === question;
    if (exchangeId) return e.run === exchangeId && e.role === "You";
    return (
      !!runId &&
      e.run === runId &&
      e.role === "You" &&
      !e.inputId &&
      !e.answerTo
    );
  });
}

/**
 * @param {string} id The conversation, "main" for the console
 * @param {Needs} needs
 */
function drafting(id, needs) {
  const { store, commands, now: clock, say, changed } = needs;
  const key = draftKey(id);
  /** @type {Set<() => void>} */
  const listeners = new Set();
  let ignore = () => {};
  /** @type {Writing} */
  let now = { text: "", back: 0 };
  /** In the order of the presses. @type {Letter[]} */
  let letters = [];
  /** @type {Sent["arrived"]} */
  let arrived = [];
  // What came back last, which still begins the text of the field.
  let back = { text: "", at: 0 };
  let states = 0;
  let asking = false,
    gone = false;

  /** @returns {Draft | null} */
  const stored = () => decode(store.get(key));
  /** What another tab or an earlier visit left there. */
  function read() {
    const text = stored()?.text ?? "";
    if (text !== now.text) now = { ...now, text };
  }
  /** @param {Partial<Writing>} change */
  function show(change) {
    now = { ...now, ...change };
    for (const listener of [...listeners]) listener();
  }
  /** What the user sees without the questions that are answered already. */
  const open = () => answered(needs.state(), letters);
  /** @param {string} text */
  function change(text) {
    // Another tab can have stored a text that no field here shows.
    const draft = edit(open(), id, now.text ? stored() : null, text);
    if (draft) store.set(key, JSON.stringify(draft));
    else store.remove(key);
    show({ text });
  }

  /** @param {Letter} letter */
  function write({ id: request, path, body, at, address, left }) {
    /** @type {Kept} */
    const kept = { path, body, at, address, left };
    store.set(keep(id, request), JSON.stringify(kept));
  }
  /** @param {Letter} letter */
  function drop(letter) {
    letters = letters.filter((one) => one !== letter);
    store.remove(keep(id, letter.id));
  }
  /**
   * Its text goes in front of what was typed meanwhile, in the order in which
   * the messages were sent. It answers only the question that it was written
   * for.
   * @param {Letter} letter
   */
  function giveBack({ body, at, address }) {
    if (!listeners.size) read();
    const typed = now.text;
    const follows =
      back.text && (typed + "\n").startsWith(back.text + "\n") ? back.text : "";
    const parts = at < back.at ? [body.text, follows] : [follows, body.text];
    back = {
      text: parts.filter(Boolean).join("\n"),
      at: Math.max(at, follows ? back.at : 0),
    };
    const rest = follows ? typed.slice(follows.length + 1) : typed;
    const text = back.text + (rest && "\n" + rest);
    store.set(key, JSON.stringify({ text, address }));
    show({ text });
  }

  /**
   * Remove what a state has. `receipts` came with that state, so it has the
   * message of each, or the message has disappeared with a deletion.
   * @param {State} state
   * @param {Record<string, Receipt>} [receipts]
   */
  function settle(state, receipts) {
    for (const letter of [...letters]) {
      const told = receipts && Object.hasOwn(receipts, letter.id);
      const receipt = told ? receipts[letter.id] : letter.receipt;
      const entry = receipt && locate(state, id, letter, receipt);
      if (!told && !entry && !letter.seen) continue;
      drop(letter);
      arrived = [...arrived, { id: letter.id, entry: entry?.id }];
    }
  }
  /** Without an answer. The ones after it wait. */
  const current = () => letters.find((one) => !one.receipt);
  /** Another tab knew more and removed the record. */
  function clean() {
    letters = letters.filter(
      (one) => one.flying || store.get(keep(id, one.id)) !== null,
    );
  }
  /**
   * An archived or detached conversation takes nothing any more, but it can
   * return with its draft. So the messages go there, except for one that is
   * under way. Returns whether the conversation is one of these.
   * @param {State} state
   */
  function rest(state) {
    if (id === "main" || state.subjects.some((s) => s.id === id)) return false;
    for (const letter of letters)
      if (!letter.flying && !letter.receipt) {
        giveBack(letter);
        drop(letter);
      }
    return true;
  }
  /**
   * The daemon refuses a message to a turn that has not begun or that waits for
   * its quota. The message waits here instead, and says so if nobody knows how
   * long that takes. An answer never waits, because the turn can wait for it. A
   * mode belongs to a turn that ran, so the daemon decides about it at once.
   * @param {Letter} letter
   * @param {State} state
   */
  function early({ path, body }, state) {
    if (path !== "subjects/" + id + "/send" || body.mode) return false;
    const run = active(state, id);
    if (run?.status === "running" || run?.queueAfterReview) return false;
    // No state has the message yet that starts the turn or lets it go on.
    if (letters[0]?.receipt) return "soon";
    if (run?.status === "waiting_quota") return "later";
    if (run?.status !== "queued") return false;
    return run.blockedBy?.length ? "later" : "soon";
  }
  /** Send the next message, unless nobody knows about the one before it. */
  function next() {
    clean();
    const letter = current();
    if (!letter || letter.left || letter.flying || !needs.online()) return;
    if (!early(letter, needs.state())) void deliver(letter);
  }
  /** @param {Letter} letter */
  async function deliver(letter) {
    letter.flying = true;
    letter.left = true;
    write(letter);
    changed();
    const { id: request, path, body } = letter;
    const outcome = await commands.deliver(request, path, body);
    // Whoever signed out leaves nothing behind.
    if (!outcome) return;
    const { result, seen, note } = outcome;
    letter.flying = false;
    // A snapshot was faster, or the conversation is gone.
    if (letters.includes(letter)) {
      if (note !== undefined) {
        giveBack(letter);
        drop(letter);
        say(note);
      } else if (result) {
        letter.receipt = result;
        settle(needs.state());
      } else if (!rest(needs.state()) && !listeners.size)
        say(tr("Response not confirmed"));
    }
    changed();
    next();
    if (!result || !letters.includes(letter)) return;
    const before = states;
    await seen;
    // An older daemon has no receipts, and some of its answers do not name the
    // entry. It is in any state that was read later than the answer.
    letter.seen = true;
    if (states === before || !needs.online()) return;
    settle(needs.state());
    changed();
    next();
  }

  return {
    /** @returns {Writing} The same object until something changes. */
    get() {
      if (!listeners.size) read();
      return now;
    },
    /** @param {() => void} listener */
    subscribe(listener) {
      if (!listeners.size)
        ignore = store.watch(key, () => {
          read();
          show({});
        });
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) ignore();
      };
    },
    change,
    /**
     * Send what the composers show. The field is empty at once, and the text
     * is a message on its way. Resolves to whether it is. A question first
     * leaves everything as it is until the user agrees.
     * @param {Mode | undefined} mode Without one it goes the ordinary way.
     * @param {Outlets} outlets
     */
    async send(mode, { ask, agree }) {
      const draft = stored();
      if (asking || !draft || draft.text !== now.text) return false;
      const { request, question, note } = prepare(open(), id, draft, mode);
      if (note) say(note);
      if (question) ask(question);
      if (!request) return false;
      const { path, body, confirm } = request;
      if (confirm) {
        asking = true;
        try {
          if (!(await agree(confirm, mode)) || gone) return false;
        } finally {
          asking = false;
        }
      }
      if (!needs.online()) {
        say(tr("Offline. Draft kept."));
        return false;
      }
      /** @type {Letter} */
      const letter = {
        id: commands.identify(),
        path,
        body: /** @type {Message["body"]} */ (body),
        address: draft.address,
        at: Math.max(clock(), (letters.at(-1)?.at ?? 0) + 1),
      };
      // The text is safe there before it leaves the draft.
      write(letter);
      letters = [...letters, letter];
      if (stored()?.text === draft.text) change("");
      changed();
      next();
      return true;
    },
    /** Send an unconfirmed message again, under its own ID. @param {string} request */
    again(request) {
      const letter = current();
      if (letter?.id !== request || letter.flying) return;
      if (needs.online()) void deliver(letter);
      else say(tr("Offline. Try again after reconnecting."));
    },
    /** Take a message back into the field. @param {string} request */
    edit(request) {
      const letter = letters.find((one) => one.id === request);
      if (!letter || letter.flying || letter.receipt) return;
      giveBack(letter);
      drop(letter);
      if (letter.left)
        say(
          tr(
            "This message may have arrived. Check the conversation before you send it again.",
          ),
        );
      show({ back: now.back + 1 });
      changed();
      next();
    },

    /** Take over what the device kept. @param {Letter} letter */
    take(letter) {
      letters = [...letters, letter].sort((a, b) => a.at - b.at);
    },
    /** The messages that the daemon may have. */
    requests: () => letters.flatMap((one) => (one.left ? one.id : [])),
    /** @returns {Sent | undefined} */
    sent(state = needs.state()) {
      if (!letters.length && !arrived.length) return;
      const first = current();
      const stuck = !!first?.left && !first.flying;
      return {
        messages: letters.map((one) => {
          const { id, path, body, at } = one;
          /** @type {Message["status"]} */
          let status = "sending";
          if (stuck && !one.receipt)
            status = one === first ? "unconfirmed" : "behind";
          else if (!one.receipt && !one.flying && early(one, state) === "later")
            status = "waiting";
          return { id, path, body, at, status };
        }),
        arrived,
      };
    },
    /** @param {State} state @param {Record<string, Receipt>} [receipts] */
    follow(state, receipts) {
      states++;
      arrived = [];
      gone = !!state.deleted?.some((one) => one.id === id);
      if (gone) {
        // Their records went with the conversation, see stored.js.
        letters = [];
        if (now.text) show({ text: "" });
        return;
      }
      settle(state, receipts);
      clean();
      rest(state);
    },
    next,
  };
}

/**
 * The drafts and the messages of every conversation of one connection. Pass
 * each new state to `follow` before anything draws it. The state and `sent()`
 * then belong together.
 * @param {Needs} needs
 */
export function drafts(needs) {
  const { store } = needs;
  /** @type {Map<string, ReturnType<typeof drafting>>} */
  const all = new Map();
  /** @param {string} id */
  function of(id) {
    let one = all.get(id);
    if (!one) all.set(id, (one = drafting(id, needs)));
    return one;
  }

  /**
   * An earlier version kept the text in the draft until the daemon had it, and
   * the request beside it.
   * @param {string} key
   */
  function adopt(key) {
    const found =
      /^aeolus\.retry\.(?:mainstage|subjects\/([\w-]+))\/send$/.exec(key);
    if (!found) return;
    const { requestId, data } = decode(store.get(key)) ?? {};
    // Without a text it only released a message that waits.
    if (typeof requestId !== "string" || typeof data?.text !== "string") return;
    const id = found[1] ?? "main";
    const draft = decode(store.get(draftKey(id)));
    const same = draft?.text === data.text;
    /** @type {Kept} */
    const kept = {
      path: key.slice("aeolus.retry.".length),
      body: data,
      at: needs.now(),
      address: same ? draft.address : "",
      left: true,
    };
    store.set(keep(id, requestId), JSON.stringify(kept));
    if (same) store.remove(draftKey(id));
    store.remove(key);
  }

  return {
    of,
    /**
     * Start with the messages that the device kept from an earlier process, or
     * from the connection before this one. Do it before anything shows them. A
     * tab that is open already leaves the messages of the other tabs alone.
     */
    load() {
      all.clear();
      store.keys().forEach(adopt);
      for (const key of store.keys()) {
        if (!key.startsWith(KEPT)) continue;
        const [id, request, ...rest] = key.slice(KEPT.length).split(".");
        const kept = decode(store.get(key));
        if (id && request && !rest.length && valid(kept))
          of(id).take({ ...kept, id: request });
      }
    },
    requests: () => [...all.values()].flatMap((one) => one.requests()),
    /**
     * What a new state leaves of the messages. `receipts` came with it.
     * @param {State} state @param {Record<string, Receipt>} [receipts]
     */
    follow(state, receipts) {
      for (const one of all.values()) one.follow(state, receipts);
    },
    /**
     * By conversation. Pass a state that is not on the screen yet, because what
     * the messages say must fit it.
     * @returns {Record<string, Sent>}
     */
    sent(state = needs.state()) {
      /** @type {Record<string, Sent>} */
      const result = {};
      for (const [id, one] of all) {
        const sent = one.sent(state);
        if (sent) result[id] = sent;
      }
      return result;
    },
    /** Send what waited for the connection. */
    next() {
      for (const one of all.values()) one.next();
    },
  };
}
