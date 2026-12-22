import {
  backgroundCommands,
  command,
  duration,
  inputClosed,
  waitingForClientExit,
  jobs,
  workspaceGroups,
} from "../client/model.js";
import { btn, date, el, icon, number, small, tr } from "./render.js";
import { agentIcon, agentName } from "./icons.js";
import { conversationSettings } from "./conversation.js";
import { marks, supported } from "../client/delegation.js";
import {
  childCaption,
  childGroups,
  clientRetry,
  currentAction,
  period,
} from "../client/progress.js";
import { status } from "../client/run.js";
import { decision, inspectActivity, newProject } from "./panels.js";

const phone = matchMedia("(max-width: 800px)");
const narrow = matchMedia("(max-width: 1110px)");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const isDrawer = (side) => (side === "left" ? phone.matches : narrow.matches);
const tag = (name, text) => el("span", name, text);
const cut = (text) => tag("truncate", text);
const badge = (n) => tag("numbers", number(n));
const tool = (name, label, fn) => btn(label, fn, name, "round");
const spacer = () => tag("flex");
const current = (node, value) => {
  if (value) node.setAttribute("aria-current", "page");
  return node;
};
function keyed(node, key) {
  node.dataset.key = key;
  return node;
}

// Keep the focus address and scroll position stable when an item changes group.
function replace(container, ...nodes) {
  const focus =
    container.contains(document.activeElement) &&
    document.activeElement.dataset.key;
  const top = container.scrollTop;
  container.replaceChildren(...nodes.filter((n) => n != null && n !== false));
  container.scrollTop = top;
  if (focus)
    Array.from(container.querySelectorAll("[data-key]"))
      .find((node) => node.dataset.key === focus)
      ?.focus({ preventScroll: true });
}

// `finishing` is undefined unless delegation is off for the conversation.
function sessionLine(subject, ctx, selected, run, notice, leave, finishing) {
  const title = ctx.title(subject.id);
  const off =
    finishing !== undefined &&
    tr("Delegation off") +
      (finishing ? " · " + tr("Finishing executor jobs") : "");
  const name = [
    notice && (notice.needs ? tr("Needs you") : tr("Unread")),
    title,
    off,
  ]
    .filter(Boolean)
    .join(" · ");
  const b = keyed(
    btn(
      "",
      () => {
        leave();
        if (notice?.questionId && !notice.requiresResolution) {
          const live = ctx
            .current()
            ?.inbox.find(
              (i) =>
                i.id === notice.id &&
                i.subject === notice.subject &&
                !i.muted &&
                !i.requiresResolution &&
                i.questionId === notice.questionId,
            );
          if (live) decision(live, { ...ctx, state: ctx.current() });
        } else ctx.open(subject.id, notice?.id);
      },
      null,
      "session" + (notice ? " notification" : ""),
    ),
    notice ? "notice-" + notice.id : "subject-" + subject.id,
  );
  b.title = subject.cwd || name;
  b.setAttribute("aria-label", name);
  if (notice) {
    const mark = notice.needs
      ? icon(notice.questionId ? "question" : "alert")
      : tag("unread-dot");
    mark.classList.add("notice-mark");
    const snippet =
      notice.text?.replace(/\s+/g, " ").trim() ||
      (notice.needs ? tr("Needs you") : tr("Unread"));
    b.append(mark, el("span", "session-copy", cut(title), small(snippet)));
  } else b.append(cut(title));
  if (off) {
    const mark = finishing ? tag("off-mark finishing") : tag("off-mark", "−");
    mark.title = off;
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", off);
    b.append(mark);
  }
  if (run) {
    const pending =
      (run.status !== "running" && run.status !== "delegated") ||
      clientRetry(run);
    const hint = tag(pending ? "waiting-dot" : "spinner");
    hint.title = status(run);
    hint.setAttribute("aria-label", hint.title);
    if (pending) hint.append(icon("clock"));
    b.append(hint);
  }
  return current(b, selected === subject.id);
}

function group(label, rows, empty, action) {
  const heading = action
    ? keyed(btn(label, action, null, "group-heading"), "inbox")
    : el("h2", "group-heading", label);
  heading.append(badge(rows.length));
  if (action) heading.append(icon("right"));
  return el(
    "section",
    "nav-group",
    heading,
    ...(rows.length ? rows : [el("p", "nav-empty", empty)]),
  );
}

function progressText(run) {
  if (run.cancel) return tr("Cancelling");
  const retry = clientRetry(run);
  if (retry)
    return [
      tr("Client retry at") + " " + date(retry, true),
      period(run.nativeQuotaWindowMinutes),
    ]
      .filter(Boolean)
      .join(" · ");
  if (
    run.status === "running" &&
    run.attempt &&
    run.externalWait?.attempt === run.attempt
  )
    return (
      run.externalWait.reason + " · " + date(run.externalWait.deadline, true)
    );
  const count = backgroundCommands(run);
  if (count || waitingForClientExit(run))
    return [
      status(run),
      count && tr("Background commands") + " " + number(count),
    ]
      .filter(Boolean)
      .join(" · ");
  return currentAction(run) || status(run);
}

function liveChild(title, info, tail, running, show) {
  const node = btn("", show, null, "step");
  node.title = [title, info, tail].filter(Boolean).join(" · ");
  node.setAttribute("aria-label", node.title);
  node.append(
    tag(running ? "spinner" : "quiet-dot"),
    el("span", "session-copy", el("b", "truncate", title), small(info)),
    small(tail),
  );
  return node;
}

function liveCard(run, ctx, inspect) {
  const s = ctx.state.subjects.find((s) => s.id === run.subject);
  const task = run.architect || s?.adapter;
  const open = () => inspect(run);
  const name = ctx.title(run.subject);
  const line = keyed(btn("", open, null, "live-line"), run.id);
  line.title = name;
  line.setAttribute("aria-label", name + " · " + status(run));
  const current = command(run);
  const clock = el(
    "time",
    "",
    current.started
      ? duration(Math.max(0, (current.ended ?? Date.now()) - current.started))
      : "",
  );
  if (current.started && !current.ended)
    clock.dataset.since = String(current.started);
  line.append(agentIcon(task), el("b", "truncate", name), clock);
  const sub = [
    inputClosed(run) && tr("Input closed"),
    agentName(task),
    s?.model,
  ]
    .filter(Boolean)
    .join(" · ");
  const card = el(
    "section",
    "live-card",
    line,
    el("div", "live-caption truncate", sub),
    el("p", "", progressText(run)),
  );
  card.dataset.run = run.id;
  const { children, total, earlier, more } = childGroups(run);
  if (children.length) card.append(el("h3", "", total));
  for (const child of children) {
    const active =
      run.status === "running" &&
      run.ended == null &&
      child.status === "running";
    const { text, title, step, until } = childCaption(child, active);
    const name = title || tr("Subagent") + " #" + child.slot;
    const sub =
      !active || text === name
        ? step
        : text.startsWith(name + " · ")
          ? text.slice(name.length + 3)
          : text;
    const tokens =
      Number.isSafeInteger(child.tokens) && child.tokens >= 0
        ? number(child.tokens)
        : "—";
    const item = keyed(
      liveChild(name, sub, tokens, active, open),
      run.id + "-" + child.slot,
    );
    if (until) item.dataset.freshUntil = String(until);
    item.lastChild.title = tokens + " " + tr("tokens");
    item.title += " " + tr("tokens");
    item.setAttribute("aria-label", item.title);
    card.append(item);
  }
  if (earlier) card.append(small(earlier + (more ? " +" : "")));
  const workers = jobs(ctx.state, run);
  if (workers.length)
    card.append(el("h3", "", tr("Workers") + " " + number(workers.length)));
  for (const job of workers) {
    const name = job.member?.name || job.category || tr("Executor");
    const desc = job.status === "running" ? progressText(job) : status(job);
    card.append(
      keyed(
        liveChild(
          name,
          desc,
          job.executor || "",
          job.status === "running",
          () => inspect(job),
        ),
        job.id,
      ),
    );
  }
  return card;
}

// Keep the mounted panels and editor across transport updates. Only the
// drawer covers the conversation. Docked panels remain independently usable.
export function mountWorkspace(root, actions) {
  const sidebar = el("aside", "navigator"),
    header = el("header", ""),
    inspector = el("aside", "inspector"),
    work = el("div", "work", header),
    trees = el("div", "trees projects"),
    foot = el("div", "nav-foot"),
    live = el("div", "live-list"),
    brand = el("div", "brand"),
    home = el("nav", ""),
    rightHead = el("div", "inspector-head"),
    veil = el("div", "veil");
  sidebar.id = "navigator";
  inspector.id = "inspector";
  sidebar.append(brand, home, trees, foot);
  inspector.append(rightHead, live);
  root.replaceChildren(sidebar, work, inspector, veil);
  const controller = new AbortController(),
    opts = { signal: controller.signal };
  const sides = { left: sidebar, right: inspector };
  const collapsed = (side) =>
    localStorage.getItem("aeolus." + side) === "hidden";
  let drawer,
    lastTrigger,
    layout,
    navKey,
    liveKey,
    last,
    covered = false;
  function sync() {
    if (
      drawer &&
      (!isDrawer(drawer) || (drawer === "right" && last?.page !== "chat"))
    )
      drawer = null;
    for (const [key, element] of Object.entries(sides)) {
      const shown =
        key === "right" && last?.page !== "chat"
          ? false
          : isDrawer(key)
            ? drawer === key
            : !collapsed(key);
      root.classList.toggle("with-" + key, shown);
      element.inert = !shown || (!!drawer && drawer !== key);
      element.toggleAttribute("aria-modal", drawer === key);
      if (drawer === key) {
        element.setAttribute("role", "dialog");
        element.setAttribute("aria-modal", "true");
      } else element.removeAttribute("role");
      for (const b of root.querySelectorAll(
        '[aria-controls="' + element.id + '"]',
      ))
        b.setAttribute("aria-expanded", String(shown));
    }
    work.inert = !!drawer;
    root.classList.toggle("covered", !!drawer);
    if (covered !== !!drawer) {
      covered = !!drawer;
      actions.cover(covered);
    }
  }
  function close(restore = false) {
    if (!drawer) return;
    const side = drawer;
    drawer = null;
    sync();
    if (restore) {
      const trigger = lastTrigger?.isConnected
        ? lastTrigger
        : header.querySelector('[aria-controls="' + sides[side].id + '"]');
      trigger?.focus({ preventScroll: true });
    }
  }
  function toggle(key, event) {
    const show = isDrawer(key) ? drawer !== key : collapsed(key);
    if (isDrawer(key)) {
      if (!show) {
        close(true);
        return;
      }
      lastTrigger = event.currentTarget;
      drawer = key;
    } else localStorage.setItem("aeolus." + key, show ? "shown" : "hidden");
    sync();
    const target = (show ? sides[key] : header).querySelector(
      '[aria-controls="' + sides[key].id + '"]',
    );
    target?.focus({ preventScroll: true });
  }
  function control(key, label) {
    const link = tool(key === "left" ? "menu" : "panel", label, (e) =>
      toggle(key, e),
    );
    link.setAttribute("aria-controls", sides[key].id);
    return keyed(link, key);
  }
  veil.onclick = () => close(true);
  function resize() {
    close();
    sync();
  }
  phone.addEventListener("change", resize, opts);
  narrow.addEventListener("change", resize, opts);
  scheme.addEventListener(
    "change",
    () => {
      if (last) render(last);
    },
    opts,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        e.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        e.isComposing
      )
        return;
      if (e.key === "Escape" && drawer) {
        e.preventDefault();
        close(true);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        close();
        actions.search();
      }
    },
    opts,
  );
  // Ignore vertical intent and browser back gestures. A short horizontal
  // swipe from inside a drawer dismisses it in its opening direction.
  for (const [side, node] of Object.entries(sides)) {
    let origin;
    node.addEventListener(
      "touchstart",
      (e) => {
        origin = e.touches.length === 1 ? e.touches[0] : null;
      },
      { passive: true },
    );
    node.addEventListener(
      "touchend",
      (e) => {
        if (!origin || drawer !== side) return;
        const end = e.changedTouches[0],
          x = (end.clientX - origin.clientX) * (side === "left" ? -1 : 1);
        if (x > 65 && x > Math.abs(end.clientY - origin.clientY) * 1.5)
          close(true);
        origin = null;
      },
      { passive: true },
    );
  }
  function render(view) {
    last = view;
    const { ctx, page, id, online } = view;
    const { state, title, preferences } = ctx;
    const groups = workspaceGroups(state);
    const selected = page === "chat" ? id : null;
    const head = selected
      ? title(id)
      : { inbox: tr("Inbox"), settings: tr("Settings"), usage: tr("Usage") }[
          page
        ];
    const subject = state.subjects.find((s) => s.id === selected);
    const configurable = !!subject && supported(state);
    const dark =
      preferences.theme === "dark" ||
      (preferences.theme === "system" && scheme.matches);
    const shape = JSON.stringify([
      page,
      id,
      head,
      subject?.cwd,
      configurable,
      online,
      dark,
      state.quotaEnabled,
      document.documentElement.lang,
    ]);
    if (shape !== layout) {
      layout = shape;
      sidebar.setAttribute("aria-label", tr("Projects"));
      inspector.setAttribute("aria-label", tr("Activity"));
      brand.replaceChildren(
        icon("wind"),
        el("strong", "", "Aeolus"),
        spacer(),
        tool("new", tr("New project"), () => {
          close();
          newProject(last.ctx);
        }),
        control("left", tr("Hide sidebar")),
      );
      home.replaceChildren(
        current(
          btn(tr("Console"), () => ctx.open("main"), "chat", "nav-link"),
          selected === "main",
        ),
      );
      const usage =
        state.quotaEnabled &&
        current(
          btn(tr("Usage"), () => actions.go("usage"), "usage", "nav-link"),
          page === "usage",
        );
      const theme = tool(
        dark ? "sun" : "moon",
        dark ? tr("Light") : tr("Dark"),
        () => actions.theme(dark ? "light" : "dark"),
      );
      foot.replaceChildren(
        ...(usage ? [usage] : []),
        el(
          "div",
          "row",
          current(
            btn(
              tr("Settings"),
              () => actions.go("settings"),
              "settings",
              "nav-link",
            ),
            page === "settings",
          ),
          theme,
        ),
      );
      const crumb = subject?.cwd?.split("/").filter(Boolean).at(-1);
      const path = el(
        "div",
        "title",
        crumb && el("span", "crumb", cut(crumb), icon("right")),
        el("strong", "truncate", head),
      );
      path.title = subject?.cwd || head;
      const search = tool("search", tr("Search"), actions.search);
      search.classList.add("search");
      const configure =
        configurable &&
        keyed(
          tool("sliders", tr("Conversation settings"), () =>
            conversationSettings(last.ctx, id, last.online),
          ),
          "conversation",
        );
      replace(
        header,
        control("left", tr("Projects")),
        path,
        spacer(),
        online ? null : el("small", "error", tr("Offline")),
        search,
        configure,
        tool("more", tr("Actions"), actions.more),
        page === "chat" ? control("right", tr("Show activity")) : null,
      );
      sync();
    }
    const off = marks(state);
    const sign = JSON.stringify([
      shape,
      [...off],
      state.subjects.map((s) => [s.id, s.title, s.cwd]),
      groups.inbox.map((i) => [
        i.id,
        i.questionId,
        i.subject,
        i.text,
        i.needs,
        i.requiresResolution,
      ]),
      [...groups.running, ...groups.waiting].map((r) => [
        r.subject,
        r.status,
        r.nativeQuotaRetryAt,
        status(r),
        r.cancel,
      ]),
    ]);
    if (navKey !== sign) {
      navKey = sign;
      const subjects = new Map(state.subjects.map((s) => [s.id, s]));
      const target = (id) => subjects.get(id) || { id };
      const chosen =
        selected !== "main" &&
        ![...groups.running, ...groups.waiting].some(
          (r) => r.subject === selected,
        )
          ? groups.inbox.find((i) => i.subject === selected)
          : null;
      const notices = groups.inbox.map((i) =>
        sessionLine(
          target(i.subject),
          ctx,
          i === chosen ? selected : null,
          null,
          i,
          close,
          off.get(i.subject),
        ),
      );
      const runs = (items) =>
        items.map((r) =>
          sessionLine(
            target(r.subject),
            ctx,
            selected,
            r,
            null,
            close,
            off.get(r.subject),
          ),
        );
      replace(
        trees,
        group(tr("Inbox"), notices, tr("All caught up"), () =>
          actions.go("inbox"),
        ),
        group(tr("Running"), runs(groups.running), tr("No active work")),
        groups.waiting.length
          ? group(tr("Waiting"), runs(groups.waiting))
          : null,
        group(
          tr("Idle"),
          groups.idle.map((s) =>
            sessionLine(s, ctx, selected, null, null, close, off.get(s.id)),
          ),
          tr("No idle sessions"),
        ),
      );
    }
    current(trees.querySelector("button.group-heading"), page === "inbox");
    const currentRuns =
      page === "chat"
        ? groups.running.filter((r) => id === "main" || r.subject === id)
        : [];
    const signature = JSON.stringify([
      shape,
      currentRuns.map((r) => {
        const s = state.subjects.find((s) => s.id === r.subject);
        return [
          r.id,
          r.attempt,
          r.architect,
          command(r).id,
          command(r).started,
          command(r).ended,
          r.subject,
          title(r.subject),
          s?.adapter,
          s?.model,
          status(r),
          inputClosed(r),
          progressText(r),
          r.activity?.subagents,
          jobs(state, r).map((job) => [
            job.id,
            job.attempt,
            job.member?.name,
            job.category,
            job.executor,
            job.status,
            status(job),
            progressText(job),
          ]),
        ];
      }),
    ]);
    if (signature !== liveKey) {
      liveKey = signature;
      const inspect = (run) => {
        close();
        inspectActivity(run, last.ctx);
      };
      replace(
        rightHead,
        icon("pulse"),
        el("b", "", tr("Activity")),
        badge(currentRuns.length),
        spacer(),
        control("right", tr("Hide activity")),
      );
      replace(
        live,
        ...(currentRuns.length
          ? currentRuns.map((r) => liveCard(r, ctx, inspect))
          : [
              el(
                "div",
                "no-activity",
                icon("pulse"),
                small(tr("No active work")),
                btn(
                  tr("Activity history"),
                  () => {
                    close();
                    actions.history();
                  },
                  "history",
                ),
              ),
            ]),
      );
      sync();
    }
  }
  return {
    work,
    render,
    close,
    isCovered: () => !!drawer,
    tick() {
      if (
        last &&
        Array.from(live.querySelectorAll("[data-fresh-until]")).some(
          (item) => Number(item.dataset.freshUntil) <= Date.now(),
        )
      ) {
        liveKey = null;
        render(last);
      }
    },
    dispose: () => controller.abort(),
  };
}
