// What surrounds the open conversation: the project drawer, the header, the
// Actions menu and the activity cards. `page` is "chat", "inbox" or
// "settings", and `id` counts only on the chat page.
import { archivable, archived, brief, spoken } from "./archive.js";
import { marks, supported } from "./delegation.js";
import { deletable } from "./deletion.js";
import { summary } from "./markdown.js";
import { identity } from "./appearance.js";
import {
  active,
  agentName,
  attention,
  backgroundCommands,
  command,
  folder,
  inputClosed,
  jobs,
  reasoningLevel,
  title,
  waitingForClientExit,
  waitingRuns,
  workspaceGroups,
  workspaceLabel,
} from "./model.js";
import {
  childCaption,
  childGroups,
  clientRetry,
  currentAction,
  period,
} from "./progress.js";
import { mark, reason, status } from "./run.js";
import { date, divider, number, stamp, tr } from "./text.js";

/**
 * @typedef {import("./snapshot.js").State} State
 * @typedef {import("./snapshot.js").Run} Run
 * @typedef {import("./snapshot.js").Notice} Notice
 * @typedef {import("./transcript.js").Place} Place
 *
 * @typedef {{ key: string, label: string, icon: string, current: boolean }} Link
 *
 * A conversation in the drawer. A press opens `question` or else `open`. One
 * with `archived` cannot open. A press shows what is known of it.
 * @typedef {object} Session
 * @property {import("./appearance.js").Identity} [mark]
 * @property {string} key
 * @property {string} title
 * @property {string} label
 * @property {string} [hint] The directory.
 * @property {string} [folder] The end of it, if that tells two projects with one title apart.
 * @property {boolean} current
 * @property {Place} open
 * @property {Session} [shortcut] First pending notice on a conversation.
 * @property {string} [directory] Short folder for a second line.
 * @property {Notice} [question] Pass it through pending() first.
 * @property {{ mark: "question" | "alert" | "unread", text: string }} [notice]
 * @property {{ label: string, finishing: boolean }} [delegation] Set while it is off.
 * @property {string} [archived] Its directory and how long it rests.
 * @property {{ label: string, waiting: boolean, reason?: string }} [status]
 *   The reason stands in the row of a turn that waits.
 *
 * @typedef {object} Group
 * @property {"inbox" | "running" | "waiting" | "idle" | "archived"} key
 *   The inbox heading opens its page. The archive is folded at first.
 * @property {string} label
 * @property {string} count
 * @property {{ key: "needs"|"unread", label: string, count: string }[]} [counts]
 * @property {Session[]} rows
 * @property {string} [empty]
 *
 * One line of work on a card. A press opens the details of `run`.
 * @typedef {object} Step
 * @property {string} key
 * @property {string} title
 * @property {string} text
 * @property {string} tail
 * @property {string} [tailLabel]
 * @property {string} label
 * @property {boolean} running
 * @property {Run} run
 *
 * @typedef {object} Card
 * @property {import("./appearance.js").Identity} [mark]
 * @property {string} key
 * @property {Run} run
 * @property {boolean} waiting It does not work. The text says why.
 * @property {string | undefined} actor
 * @property {string} title
 * @property {string} label
 * @property {string} caption
 * @property {string} text
 * @property {import("./markdown.js").Node[]} [nodes] The text with its emphasis
 * @property {number} [since] When the clock started, while it runs.
 * @property {number} [elapsed] The final time in milliseconds.
 * @property {number} [until] When a line expires and the card needs a repaint.
 * @property {{ label: string, rows: Step[] }} [children] Native subagents.
 * @property {string} [earlier] Subagents of a previous session, after the current ones.
 * @property {{ label: string, rows: Step[] }} [workers] Executor jobs.
 *
 * A row of the menu. One with a request asks its question first. `danger`
 * marks what destroys something.
 * @typedef {{ key: string, label: string, icon: string, danger?: boolean, request?: import("./compose.js").Request }} MenuRow
 * @typedef {{ key: string, title?: string, detail?: string, hint?: string, mark?: import("./appearance.js").Identity, rows: MenuRow[] }} MenuGroup
 */

/** @param {(string | false | null | undefined)[]} parts */
const join = (...parts) => parts.filter(Boolean).join(" · ");

/** Whether a conversation offers its settings. @param {State} state @param {string} id */
export function configurable(state, id) {
  return supported(state) && state.subjects.some((s) => s.id === id);
}

/**
 * How much waits for the user: what needs a decision, and replies nobody has
 * read. What the user ignores does not count. The project panel, the button
 * that opens it and the title of a window all show this `total`, so that they
 * never differ. `brief` is the same for a place without room, and missing at
 * zero.
 * @param {State} state
 */
export function outstanding(state) {
  const [{ length: needs }, { length: unread }] = attention(state);
  const total = needs + unread;
  return {
    needs,
    unread,
    total,
    brief: total > 99 ? "99+" : total ? number(total) : undefined,
  };
}

/**
 * The button on the way to the project list while that is out of sight: the one
 * that opens it or, inside a project, the one that goes `back`. The label says
 * what the badge counts. `urgent` means that a decision is among it.
 * @param {State} state
 * @param {boolean} [back]
 * @returns {{ label: string, badge?: { text: string, urgent: boolean } }}
 */
export function panelButton(state, back) {
  const { needs, unread, brief } = outstanding(state);
  /** @param {string} text @param {number} count */
  const counted = (text, count) => text.replace("{count}", () => number(count));
  return {
    label: [
      back ? tr("Back") : tr("Projects"),
      needs &&
        counted(
          needs === 1 ? tr("{count} needs you") : tr("{count} need you"),
          needs,
        ),
      unread && counted(tr("{count} unread"), unread),
    ]
      .filter(Boolean)
      .join(tr(", ")),
    badge: brief ? { text: brief, urgent: needs > 0 } : undefined,
  };
}

/**
 * What a window calls itself: how much waits, then the place. `waits` selects
 * its icon.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 */
export function windowTitle(state, page, id) {
  const { brief } = outstanding(state);
  const name =
    page === "chat" && id === "main"
      ? "Aeolus"
      : header(state, page, id).title + " · Aeolus";
  return { title: brief ? `(${brief}) ${name}` : name, waits: !!brief };
}

/**
 * What names the open place. `turn` is the state of the turn that a project
 * has not finished.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 */
export function header(state, page, id) {
  const subject =
    page === "chat" ? state.subjects.find((s) => s.id === id) : undefined;
  const run = subject && active(state, id);
  const name =
    page === "chat"
      ? title(state, id)
      : page === "inbox"
        ? tr("Inbox")
        : tr("Settings");
  return {
    title: name,
    crumb: folder(subject?.cwd),
    peers: workspaceLabel(subject?.workspacePeers),
    hint: subject?.cwd || name,
    configurable: !!subject && supported(state),
    working: page === "chat" && running(state, id).length > 0,
    turn: run && { mark: mark(run), label: status(run) },
  };
}

/** The work of a conversation. The console shows all. @param {State} state @param {string} id */
const running = (state, id) =>
  workspaceGroups(state).running.filter(
    (r) => id === "main" || r.subject === id,
  );

/**
 * The usage opens above the place that is open. The others are places.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 * @returns {Link[]}
 */
export function links(state, page, id) {
  const main = page === "chat" && id === "main";
  const all = [
    { key: "main", label: tr("Console"), icon: "chat", current: main },
    {
      key: "usage",
      label: tr("Usage"),
      icon: "usage",
      current: false,
    },
    {
      key: "settings",
      label: tr("Settings"),
      icon: "settings",
      current: page === "settings",
    },
  ];
  return all.filter((l) => l.key !== "usage" || state.quotaEnabled);
}

/**
 * The drawer's conversations. A notice stands beside its running session
 * and only one of the two rows is current. The archive comes last, the newest
 * first, and only if there is something in it.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 * @returns {Group[]}
 */
export function sidebar(state, page, id, now = Date.now()) {
  const { inbox, running, waiting, idle } = workspaceGroups(state);
  const counts = outstanding(state);
  const selected = page === "chat" ? id : undefined;
  const off = marks(state);
  const subjects = new Map(state.subjects.map((s) => [s.id, s]));
  /** @type {Map<string, number>} */
  const names = new Map();
  /** @param {string} id */
  const where = (id) => folder(subjects.get(id)?.cwd);
  for (const { id } of state.subjects)
    for (const name of [title(state, id), title(state, id) + "\n" + where(id)])
      names.set(name, (names.get(name) ?? 0) + 1);
  // An inbox item keeps its own target, independent of the session's
  // position. A question precedes an unread reply for the same session.
  /** @type {Map<string, Session>} */
  const shortcuts = new Map();
  const notices = inbox.map((notice) => {
    const item = session(notice.subject, { notice });
    if (!shortcuts.has(notice.subject)) shortcuts.set(notice.subject, item);
    return item;
  });
  /** @param {string} id @param {{ run?: Run, notice?: Notice }} [of] @returns {Session} */
  function session(id, { run, notice } = {}) {
    const name = title(state, id),
      subject = subjects.get(id),
      finishing = off.get(id),
      unread = notice && (notice.needs ? tr("Needs you") : tr("Unread"));
    const delegation =
      finishing !== undefined &&
      join(tr("Delegation off"), finishing && tr("Finishing executor jobs"));
    return {
      key: notice ? "notice-" + notice.id : "subject-" + id,
      mark: subject && identity(subject),
      title: name,
      label: join(unread, name, delegation),
      hint: subjects.get(id)?.cwd,
      folder:
        (names.get(name) ?? 0) > 1 && names.get(name + "\n" + where(id)) === 1
          ? where(id)
          : undefined,
      current: selected === id && !notice,
      shortcut: !notice ? shortcuts.get(id) : undefined,
      directory: where(id) !== name ? where(id) : undefined,
      open: notice ? { id, entry: notice.id, visit: true } : { id },
      question:
        notice?.questionId && !notice.requiresResolution ? notice : undefined,
      notice: notice && {
        mark: !notice.needs
          ? "unread"
          : notice.questionId
            ? "question"
            : "alert",
        text: summary(spoken(notice.text ?? "")) || (unread ?? ""),
      },
      delegation: delegation ? { label: delegation, finishing } : undefined,
      status: run && turn(state, run),
    };
  }
  /** @param {Group["key"]} key @param {string} label @param {Session[]} rows @param {string} [empty] @returns {Group} */
  const group = (key, label, rows, empty) => ({
    key,
    label,
    count: number(rows.length),
    rows,
    empty,
  });
  /** @param {Run[]} runs */
  const sessions = (runs) => runs.map((run) => session(run.subject, { run }));
  const resting = [...archived(state)].reverse().map((s) => ({
    key: "archived-" + s.id,
    mark: identity(s),
    title: s.title,
    label: join(tr("Archived"), s.title),
    hint: s.cwd,
    current: false,
    open: { id: s.id },
    archived: brief(s, now),
  }));
  return [
    {
      ...group("inbox", tr("Inbox"), notices, tr("All caught up")),
      count: number(counts.total),
      counts: [
        { key: "needs", label: tr("Needs you"), count: number(counts.needs) },
        { key: "unread", label: tr("Unread"), count: number(counts.unread) },
      ],
    },
    group("running", tr("Running"), sessions(running), tr("No active work")),
    ...(waiting.length
      ? [group("waiting", tr("Waiting"), sessions(waiting))]
      : []),
    group(
      "idle",
      tr("Idle"),
      idle.map((s) => session(s.id)),
      tr("No idle sessions"),
    ),
    ...(resting.length ? [group("archived", tr("Archived"), resting)] : []),
  ];
}

/** @param {State} state @param {Run} run @returns {Session["status"]} */
function turn(state, run) {
  const label = status(run);
  const waiting = mark(run) !== "running";
  return {
    label,
    waiting,
    reason: waiting ? (reason(state, run) ?? label) : undefined,
  };
}

/**
 * A compact sidebar keeps a direct path to each notice. Console decisions,
 * removed projects and further notices with no shortcut stay in the inbox.
 * Expanding a count additionally shows the targets beside project names.
 * @param {Group[]} groups
 * @param {"needs"|"unread"} [expanded]
 */
export function withInbox(groups, expanded) {
  const linked = new Set(
    groups.flatMap((g) =>
      g.rows.flatMap((s) => (s.shortcut ? [s.shortcut.key] : [])),
    ),
  );
  return groups.map((group) => ({
    ...group,
    data:
      group.key !== "inbox"
        ? group.rows
        : group.rows.flatMap((item) => {
            if (!linked.has(item.key)) return [item];
            return (item.notice?.mark === "unread" ? "unread" : "needs") ===
              expanded
              ? [{ ...item, key: "peek-" + item.key }]
              : [];
          }),
  }));
}

/**
 * The question of a pressed row as it stands now, or nothing if it was
 * answered or replaced since the row was drawn.
 * @param {State} state
 * @param {Notice} question
 */
export function pending(state, { id, subject, questionId }) {
  return state.inbox.find(
    (i) =>
      i.id === id &&
      i.subject === subject &&
      !i.muted &&
      !i.requiresResolution &&
      i.questionId === questionId,
  );
}

/**
 * The Actions menu: what belongs to the open project, then the rest without
 * the open page. What takes the project out of the list stands apart at the
 * end. `hint` is `detail` with the whole directory.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 * @returns {MenuGroup[]}
 */
export function menu(state, page, id) {
  const subject =
    page === "chat" ? state.subjects.find((s) => s.id === id) : undefined;
  const history = {
    key: "history",
    label: tr("Activity history"),
    icon: "history",
  };
  const general = [
    { key: "new", label: tr("New project"), icon: "new" },
    { key: "search", label: tr("Search"), icon: "search" },
    { key: "inbox", label: tr("Inbox"), icon: "inbox" },
    ...(subject ? [] : [history]),
    { key: "settings", label: tr("Settings"), icon: "settings" },
  ].filter((row) => row.key !== page);
  /** @type {MenuGroup[]} */
  const turns =
    page === "chat" && id === "main" && state.timeline?.length
      ? [
          {
            key: "turns",
            rows: [
              { key: "fold", label: tr("Fold all"), icon: "fold" },
              { key: "unfold", label: tr("Unfold all"), icon: "unfold" },
            ],
          },
        ]
      : [];
  if (!subject) return [...turns, { key: "general", rows: general }];
  const { cwd, adapter, model } = subject;
  const end = [
    ...(archivable(state, id)
      ? [{ key: "archive", label: tr("Archive conversation"), icon: "archive" }]
      : []),
    ...(deletable(state, id)
      ? [
          {
            key: "delete",
            label: tr("Delete conversation"),
            icon: "trash",
            danger: true,
          },
        ]
      : []),
  ];
  return [
    {
      key: "conversation",
      mark: identity(subject),
      title: subject.title,
      detail: join(folder(cwd), agentName(adapter), model),
      hint: join(cwd, agentName(adapter), model),
      rows: [
        ...(supported(state)
          ? [
              {
                key: "configure",
                label: tr("Conversation settings"),
                icon: "sliders",
              },
            ]
          : []),
        {
          key: "rotate",
          label: tr("Rotate session"),
          icon: "rotate",
          request: {
            path: "subjects/" + id + "/rotate",
            body: {},
            confirm: tr("Rotate this session at the next idle point?"),
          },
        },
        history,
      ],
    },
    { key: "general", rows: general },
    ...(end.length ? [{ key: "end", rows: end }] : []),
  ];
}

/**
 * The runs of the open conversation, or all of them elsewhere, latest first.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 * @param {number} [limit] Leave out all but the latest.
 * @param {string} [query] Search every known run before cutting a page.
 * @param {number} [now]
 */
export function history(
  state,
  page,
  id,
  limit = Infinity,
  query = "",
  now = Date.now(),
) {
  const wanted = query.trim().toLowerCase();
  const here = page === "chat" && id !== "main";
  const subjects = new Map(state.subjects.map((s) => [s.id, s]));
  const rows = [];
  let previous;
  for (let i = state.runs.length - 1; i >= 0 && rows.length < limit; i--) {
    const run = state.runs[i];
    if (here && run.subject !== id) continue;
    const subject = subjects.get(run.subject);
    const name = join(
      subject?.title ?? title(state, run.subject),
      run.member?.name,
    );
    if (
      wanted &&
      ![name, agentName(run.architect), run.executor, run.text].some((s) =>
        s?.toLowerCase().includes(wanted),
      )
    )
      continue;
    const at = run.started ?? run.ended;
    const time = stamp(at);
    /** @type {string} */
    const day = time
      ? divider(at, previous, now)
      : !rows.length || previous
        ? tr("Date unknown")
        : "";
    rows.push({
      key: run.id,
      title: name,
      mark: subject && identity(subject),
      time,
      day,
      run,
    });
    previous = time ? at : undefined;
  }
  return rows;
}

/**
 * What the conversation settings say about a conversation.
 * @param {State} state
 * @param {string} id
 */
export function facts(state, id) {
  const subject = state.subjects.find((s) => s.id === id);
  const { cwd, adapter, model } = subject ?? {};
  const level = reasoningLevel(state, subject);
  return {
    title: title(state, id),
    rows: [
      { key: "directory", label: tr("Directory"), text: cwd ?? "" },
      {
        key: "architect",
        label: tr("Architect"),
        text: agentName(adapter) ?? "",
        actor: adapter,
      },
      { key: "model", label: tr("Model"), text: model || tr("Default model") },
      ...(level
        ? [{ key: "reasoning", label: tr("Reasoning"), text: level }]
        : []),
    ],
  };
}

/** @param {Run} run @returns {import("./progress.js").Update} */
function progress(run) {
  if (run.cancel) return { text: tr("Cancelling") };
  const retry = clientRetry(run);
  if (retry)
    return {
      text: join(
        tr("Client retry at") + " " + date(retry, true),
        period(run.nativeQuotaWindowMinutes),
      ),
    };
  const wait = run.externalWait;
  if (run.status === "running" && run.attempt && wait?.attempt === run.attempt)
    return { text: wait.reason + " · " + date(wait.deadline, true) };
  const count = backgroundCommands(run);
  if (count || waitingForClientExit(run))
    return {
      text: join(
        status(run),
        !!count && tr("Background commands") + " " + number(count),
      ),
    };
  return currentAction(run) ?? { text: status(run) };
}

/** @param {Run} run @param {any} child @param {number} now @returns {Step & { until?: number }} */
function helper(run, child, now) {
  const running =
    run.status === "running" && run.ended == null && child.status === "running";
  const caption = childCaption(child, running, now);
  const name = caption.title || tr("Subagent") + " #" + child.slot;
  // Do not repeat the name that already heads the line.
  const text =
    !running || caption.text === name
      ? caption.step
      : caption.text.startsWith(name + " · ")
        ? caption.text.slice(name.length + 3)
        : caption.text;
  const tail =
    Number.isSafeInteger(child.tokens) && child.tokens >= 0
      ? number(child.tokens)
      : "—";
  return {
    key: run.id + "-" + child.slot,
    title: name,
    text,
    tail,
    tailLabel: tail + " " + tr("tokens"),
    label: join(name, text, tail) + " " + tr("tokens"),
    running,
    run,
    until: caption.until,
  };
}

/** @param {Run} run @returns {Step} */
function worker(run) {
  const running = run.status === "running",
    name = run.member?.name || run.category || tr("Executor"),
    text = running ? progress(run).text : status(run),
    tail = run.executor || "";
  return {
    key: run.id,
    title: name,
    text,
    tail,
    label: join(name, text, tail),
    running,
    run,
  };
}

/** @param {State} state @param {Run} run @param {boolean} waiting @param {number} now @returns {Card} */
function card(state, run, waiting, now) {
  const subject = state.subjects.find((s) => s.id === run.subject),
    actor = run.architect || subject?.adapter,
    name = title(state, run.subject),
    { started, ended } = command(run);
  const { children, total, earlier, more } = childGroups(run);
  const helpers = children.map((c) => helper(run, c, now)),
    workers = jobs(state, run).map(worker);
  const expiry = helpers.flatMap((h) => h.until ?? []);
  return {
    key: run.id,
    run,
    mark: subject && identity(subject),
    actor,
    title: name,
    label: name + " · " + status(run),
    caption: join(
      inputClosed(run) && tr("Input closed"),
      agentName(actor),
      subject?.model,
    ),
    waiting,
    ...(waiting
      ? { text: reason(state, run, now) ?? status(run, now) }
      : progress(run)),
    since: ended ? undefined : started || undefined,
    elapsed: started && ended ? Math.max(0, ended - started) : undefined,
    until: expiry.length ? Math.min(...expiry) : undefined,
    children: total ? { label: total, rows: helpers } : undefined,
    earlier: earlier ? earlier + (more ? " +" : "") : undefined,
    workers: workers.length
      ? { label: tr("Workers") + " " + number(workers.length), rows: workers }
      : undefined,
  };
}

/**
 * A project narrows Activity. Console and the workspace pages show all work.
 * @param {State} state
 * @param {string} page
 * @param {string} id
 */
export function cards(state, page, id, now = Date.now()) {
  if (page !== "chat") id = "main";
  const waiting = waitingRuns(state)
    .filter((r) => id === "main" || r.subject === id)
    .reverse();
  return [
    ...running(state, id).map((run) => card(state, run, false, now)),
    ...waiting.map((run) => card(state, run, true, now)),
  ];
}
