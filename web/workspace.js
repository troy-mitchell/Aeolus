import { command, duration } from "../client/model.js";
import {
  cards,
  header as describe,
  links,
  pending,
  sidebar as groups,
} from "../client/navigation.js";
import { btn, el, icon, number, small, tr } from "./render.js";
import { agentIcon } from "./icons.js";
import { conversationSettings } from "./conversation.js";
import { decision, inspectActivity, newProject } from "./panels.js";

const phone = matchMedia("(max-width: 800px)");
const narrow = matchMedia("(max-width: 1110px)");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const isDrawer = (side) => (side === "left" ? phone.matches : narrow.matches);
const tag = (name, text) => el("span", name, text);
const cut = (text) => tag("truncate", text);
const badge = (count) => tag("numbers", count);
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

function sessionLine(row, ctx, leave) {
  const { title, label, notice, delegation, status, question } = row;
  const b = keyed(
    btn(
      "",
      () => {
        leave();
        if (!question) return ctx.open(row.open.id, row.open.entry);
        const state = ctx.current(),
          live = state && pending(state, question);
        if (live) decision(live, { ...ctx, state });
      },
      null,
      "session" + (notice ? " notification" : ""),
    ),
    row.key,
  );
  b.title = row.hint || label;
  b.setAttribute("aria-label", label);
  if (notice) {
    const mark =
      notice.mark === "unread" ? tag("unread-dot") : icon(notice.mark);
    mark.classList.add("notice-mark");
    b.append(mark, el("span", "session-copy", cut(title), small(notice.text)));
  } else b.append(cut(title));
  if (delegation) {
    const mark = delegation.finishing
      ? tag("off-mark finishing")
      : tag("off-mark", "−");
    mark.title = delegation.label;
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", delegation.label);
    b.append(mark);
  }
  if (status) {
    const hint = tag(status.waiting ? "waiting-dot" : "spinner");
    hint.title = status.label;
    hint.setAttribute("aria-label", hint.title);
    if (status.waiting) hint.append(icon("clock"));
    b.append(hint);
  }
  return current(b, row.current);
}

function group({ label, count, rows, empty }, action) {
  const heading = action
    ? keyed(btn(label, action, null, "group-heading"), "inbox")
    : el("h2", "group-heading", label);
  heading.append(badge(count));
  if (action) heading.append(icon("right"));
  return el(
    "section",
    "nav-group",
    heading,
    ...(rows.length ? rows : [el("p", "nav-empty", empty)]),
  );
}

function step(
  { key, title, text, tail, tailLabel, label, running, run },
  inspect,
) {
  const node = keyed(
    btn("", () => inspect(run), null, "step"),
    key,
  );
  node.title = label;
  node.setAttribute("aria-label", label);
  const end = small(tail);
  if (tailLabel) end.title = tailLabel;
  node.append(
    tag(running ? "spinner" : "quiet-dot"),
    el("span", "session-copy", el("b", "truncate", title), small(text)),
    end,
  );
  return node;
}

function liveCard(view, inspect) {
  const { run, actor, title, since, elapsed, children, workers } = view;
  const line = keyed(
    btn("", () => inspect(run), null, "live-line"),
    view.key,
  );
  line.title = title;
  line.setAttribute("aria-label", view.label);
  const time = since ? Math.max(0, Date.now() - since) : elapsed;
  const clock = el("time", "", time === undefined ? "" : duration(time));
  if (since) clock.dataset.since = String(since);
  line.append(agentIcon(actor), el("b", "truncate", title), clock);
  const card = el(
    "section",
    "live-card",
    line,
    el("div", "live-caption truncate", view.caption),
    el("p", "", view.text),
  );
  card.dataset.run = run.id;
  const section = ({ label, rows }) =>
    card.append(el("h3", "", label), ...rows.map((r) => step(r, inspect)));
  if (children) section(children);
  if (view.earlier) card.append(small(view.earlier));
  if (workers) section(workers);
  return card;
}

// A press opens the attempt a card shows. The rest of a run is in its text.
const address = (key, value) =>
  key === "run" ? [value.id, value.attempt, command(value).id] : value;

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
    activity = [],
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
    const { state, preferences } = ctx;
    const head = describe(state, page, id),
      nav = links(state, page, id);
    const dark =
      preferences.theme === "dark" ||
      (preferences.theme === "system" && scheme.matches);
    const shape = JSON.stringify([
      page,
      id,
      head,
      nav,
      online,
      dark,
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
      const link = ({ key, label, icon, current: here }) =>
        current(
          btn(
            label,
            () => (key === "main" ? ctx.open(key) : actions.go(key)),
            icon,
            "nav-link",
          ),
          here,
        );
      const [main, ...rest] = nav.map(link);
      home.replaceChildren(main);
      const theme = tool(
        dark ? "sun" : "moon",
        dark ? tr("Light") : tr("Dark"),
        () => actions.theme(dark ? "light" : "dark"),
      );
      const settings = rest.pop();
      foot.replaceChildren(...rest, el("div", "row", settings, theme));
      const path = el(
        "div",
        "title",
        head.crumb && el("span", "crumb", cut(head.crumb), icon("right")),
        el("strong", "truncate", head.title),
      );
      path.title = head.hint;
      const search = tool("search", tr("Search"), actions.search);
      search.classList.add("search");
      const configure =
        head.configurable &&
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
    const list = groups(state, page, id),
      sign = JSON.stringify([shape, list]);
    if (navKey !== sign) {
      navKey = sign;
      replace(
        trees,
        ...list.map(({ key, rows, ...rest }) =>
          group(
            { ...rest, rows: rows.map((r) => sessionLine(r, ctx, close)) },
            key === "inbox" && (() => actions.go(key)),
          ),
        ),
      );
    }
    current(trees.querySelector("button.group-heading"), page === "inbox");
    activity = cards(state, page, id);
    const signature = JSON.stringify([shape, activity], address);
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
        badge(number(activity.length)),
        spacer(),
        control("right", tr("Hide activity")),
      );
      replace(
        live,
        ...(activity.length
          ? activity.map((c) => liveCard(c, inspect))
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
      if (activity.some((c) => c.until <= Date.now())) render(last);
    },
    dispose: () => controller.abort(),
  };
}
