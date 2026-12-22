import { mountWorkspace } from "./workspace.js";
import {
  conversationSettings,
  refreshConversation,
  requestId,
} from "./conversation.js";
import { supported } from "../client/delegation.js";
import { agentIcon } from "./icons.js";
import { expireCaptions } from "./progress.js";
export { tr } from "./render.js";
const workspace = document.querySelector("#workspace"),
  toast = document.querySelector("#toast");
let client, notice;
function flash(text) {
  clearTimeout(notice);
  toast.textContent = text;
  toast.hidden = false;
  notice = setTimeout(() => (toast.hidden = true), 5000);
}
import { attention, duration, known, title } from "../client/model.js";
import { commands } from "../client/commands.js";
import {
  compose,
  delivered,
  draftKey,
  edit,
  prepare,
  release,
  shortcut,
} from "../client/compose.js";
import { receipts } from "../client/reading.js";
import { search } from "../client/search.js";
import { read, transcript } from "../client/transcript.js";
import {
  el,
  row,
  small,
  btn,
  icon,
  tr,
  language,
  markdown,
  dialog,
  copy,
} from "./render.js";
import {
  settings,
  newProject,
  decision,
  inbox,
  activity,
  refreshSubagents,
  usage,
} from "./panels.js";

let state,
  online = false,
  page = "chat",
  id = "main",
  quota = {},
  pending = "",
  draft,
  thread,
  stream,
  shell,
  controlsKey,
  preferenceTab,
  composer,
  recipient,
  sender;
let pages = transcript(),
  jump,
  view = "",
  reads = receipts(),
  frame,
  pause,
  refreshAt = 0,
  rendered = new Map();
// Reflowing the same messages after a font, drawer or viewport change can
// move the last reply below the composer. Only follow an existing end position.
let lastEnd;
const threadSize = new ResizeObserver(() => {
  if (page !== "chat" || !stream?.isConnected) return;
  const atEnd = Math.abs(stream.scrollTop - lastEnd) < 2;
  lastEnd = Math.max(0, stream.scrollHeight - stream.clientHeight);
  if (atEnd) stream.scrollTop = lastEnd;
  observe();
});
const preferences = {
  get theme() {
    return localStorage.getItem("aeolus.theme") || "system";
  },
  get language() {
    return localStorage.getItem("aeolus.language") || "default";
  },
};
const applyTheme = () =>
  (document.documentElement.dataset.theme = preferences.theme);
applyTheme();
if (preferences.language === "zh-CN") language("zh-CN");
function context() {
  return {
    state,
    title: (key) => title(state, key),
    open: (id, entry) => open({ id, entry, visit: true }),
    preferences,
    logout: client.logout,
    redraw: () => draw(true),
    api: client.api,
    current: () => state,
    submit,
  };
}
export function reset() {
  client = undefined;
  sender?.abandon();
  clearTimeout(notice);
  toast.hidden = true;
  threadSize.disconnect();
  stopObserving();
  reads = receipts();
  for (const d of document.querySelectorAll("dialog")) d.remove();
  state = null;
  pages = transcript();
  view = "";
  rendered.clear();
  quota = {};
  id = "main";
  page = "chat";
  preferenceTab = undefined;
  pending = "";
  online = false;
  shell?.dispose();
  shell = stream = composer = draft = recipient = thread = undefined;
  workspace.replaceChildren();
  workspace.hidden = true;
}
export function render(target, next) {
  if (client !== target) {
    client = target;
    sender = commands({
      api: target.api,
      update: target.update,
      store: {
        get: (key) => sessionStorage.getItem(key),
        set: (key, value) => sessionStorage.setItem(key, value),
        remove: (key) => sessionStorage.removeItem(key),
      },
      newId: requestId,
    });
  }
  const first = !state,
    changed = next !== state || !online;
  if (!online) toast.hidden = true;
  state = next;
  online = true;
  workspace.hidden = false;
  if (changed) {
    draw(first);
    refreshSubagents(state);
  }
}
export function offline() {
  if (online) {
    online = false;
    draw();
    flash(tr("Offline"));
  }
}
async function submit(path, body) {
  if (!online) {
    flash(tr("Offline. Draft kept."));
    return;
  }
  const target = sender;
  let out = await target.submit(path, body);
  if (out.confirm && confirm(out.confirm))
    out = await target.submit(path, body, true);
  if (out.note) flash(out.note);
  return out.result;
}
async function perform(request) {
  if (!request.confirm || confirm(request.confirm))
    return submit(request.path, request.body);
}
function go(name) {
  shell?.close();
  if (page !== name) preferenceTab = undefined;
  page = name;
  draw(true);
  if (name === "usage" && !pending) void refresh("poll=1");
}
function open({ id: key, entry, visit }) {
  if (!known(state, key)) return;
  id = key;
  jump = entry;
  go("chat");
  reads.visit(visit ? entry : undefined);
}
function more() {
  const d = dialog(tr("Actions"));
  const action = (label, glyph, fn) =>
    d.append(
      btn(
        label,
        () => {
          d.close();
          fn();
        },
        glyph,
      ),
    );
  action(tr("New project"), "new", () => newProject(context()));
  action(tr("Search"), "search", searchMessages);
  action(tr("Inbox"), "inbox", () => go("inbox"));
  action(tr("Activity history"), "history", historyDialog);
  if (id !== "main" && page === "chat") {
    const subject = state.subjects.find((s) => s.id === id);
    d.append(
      small(subject.cwd),
      small([subject.adapter, subject.model].filter(Boolean).join(" · ")),
    );
    if (supported(state))
      action(tr("Conversation settings"), "sliders", () =>
        conversationSettings(context(), subject.id, online),
      );
    action(tr("Rotate session"), "rotate", () => {
      if (confirm(tr("Rotate this session at the next idle point?")))
        submit("subjects/" + subject.id + "/rotate", {});
    });
  }
  action(tr("Settings"), "settings", () => go("settings"));
}
function historyDialog() {
  const d = dialog(tr("Activity"));
  const runs = state.runs.filter(
    (r) => page !== "chat" || id === "main" || r.subject === id,
  );
  for (const r of runs.reverse())
    d.append(small(title(state, r.subject)), activity(r, context()));
  if (!runs.length) d.append(tr("No activity"));
}
function searchMessages() {
  const d = dialog(tr("Search")),
    q = el("input", ""),
    results = el("div", "projects");
  q.placeholder = tr("Search messages");
  q.setAttribute("aria-label", tr("Search"));
  d.append(q, results);
  q.focus();
  q.oninput = () =>
    results.replaceChildren(
      ...search(state, q.value).map(({ kind, title, text, open: place }) => {
        const result = btn(
          title,
          () => {
            d.close();
            open(place);
          },
          kind === "project" ? "project" : null,
          "summary",
        );
        result.append(small(text));
        return result;
      }),
    );
}
function turnControls({ key, folded, turn, source }) {
  const toggle = btn(
    turn.label,
    () => {
      pages.toggle(turn.key);
      feed(false, key);
      const node = rendered.get(key)?.node;
      node?.querySelector(".fold")?.focus({ preventScroll: true });
      if (node && folded) {
        const top =
          node.getBoundingClientRect().top - stream.getBoundingClientRect().top;
        if (top > stream.clientHeight / 3 || top < 0)
          node.scrollIntoView({ block: "start" });
      }
    },
    folded ? "right" : "down",
    "round fold",
  );
  toggle.setAttribute("aria-expanded", String(!folded));
  return el("div", "row turn-tools", toggle, source && sourceLink(source));
}
function sourceLink({ label, open: place }) {
  const link = btn("", () => open(place), null, "turn-source");
  link.setAttribute("aria-label", label);
  link.title = label;
  link.append(el("span", "truncate", label), icon("link"));
  return link;
}
function item(e) {
  const box = el(
    "section",
    e.folded ? "message folded" : e.mine ? "mine message" : "message",
  );
  if (e.turn) {
    box.classList.add("turn-start");
    box.append(turnControls(e));
  }
  if (e.folded) {
    const preview = el(
      "div",
      "excerpt",
      el("b", e.mine ? "author" : "", e.name),
      el("span", "", e.excerpt),
    );
    preview.title = e.time;
    if (e.unread) preview.append(small(e.unread));
    box.append(preview);
    if (e.receipt) box.append(small(e.receipt));
  } else {
    const meta = el(
      "div",
      "row message-meta",
      !e.mine && agentIcon(e.actor),
      el("b", "", e.name),
      !e.turn && e.source && sourceLink(e.source),
      el("time", "", e.time),
      e.receipt && small(e.receipt),
      btn(tr("Copy"), () => copy(e.text), "copy", "round copy"),
    );
    box.append(meta, e.mine ? el("div", "bubble", e.text) : markdown(e.text));
  }
  if (e.entry.id) box.dataset.entry = e.entry.id;
  if (e.reason) box.append(small(e.reason));
  for (const action of e.actions)
    box.append(
      btn(
        action.label,
        () => act(action),
        null,
        action.question ? "primary" : "",
      ),
    );
  return box;
}
function act({ question, input, request }) {
  if (question) return decision(question, context());
  // Another message may be the next one since this row was drawn.
  const now = input ? release(state, id, input, request) : request;
  if (now) void perform(now);
}
function feed(force, anchor) {
  const near =
    stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60;
  const prior = stream.scrollTop;
  if (jump) pages.show(state, id, jump);
  // Keep the first visible message mounted when new entries arrive above the fold.
  const { rows, more, empty } = pages.view(
    state,
    id,
    !near && !force && rendered.size ? rendered : undefined,
  );
  if (!force && !near && !anchor) {
    const top = stream.getBoundingClientRect().top;
    for (const [key, { node }] of rendered) {
      if (node.getBoundingClientRect().bottom > top) {
        anchor = key;
        break;
      }
    }
  }
  const offset = rendered.get(anchor)?.node.getBoundingClientRect().top;
  const next = new Map(),
    nodes = [];
  if (more)
    nodes.push(
      btn(
        tr("Earlier messages"),
        () => {
          const old = stream.scrollHeight;
          pages.earlier();
          feed(false);
          stream.scrollTop = prior + stream.scrollHeight - old;
        },
        null,
        "earlier",
      ),
    );
  if (empty)
    nodes.push(
      el(
        "section",
        "empty",
        el("b", "logo", icon("wind")),
        el("h1", "", empty.title),
        small(empty.text),
        btn(tr("New project"), () => newProject(context()), "add"),
      ),
    );
  for (const r of rows) {
    const last = rendered.get(r.key);
    if (r.kind === "previous") {
      const node = el("div", "turn-progress previous-command", small(r.text));
      next.set(r.key, { node });
      nodes.push(node);
      continue;
    }
    if (r.kind === "progress") {
      const { run, compact, children, source } = r;
      const cards = () => [
        activity(run, context(), compact),
        ...children.map((c) => activity(c, context())),
      ];
      if (source) {
        nodes.push(
          btn(source.label, () => open(source.open), "project"),
          ...cards(),
        );
        continue;
      }
      const sig = JSON.stringify([r, title(state, run.subject), online]);
      const node =
        last?.sig === sig ? last.node : el("div", "turn-progress", ...cards());
      node.dataset.progress = run.id;
      next.set(r.key, { sig, node });
      nodes.push(node);
      continue;
    }
    const { entry, ...shown } = r;
    const sig = JSON.stringify(shown);
    const node = last?.sig === sig ? last.node : item(r);
    next.set(r.key, { sig, node, entry });
    nodes.push(node);
  }
  rendered = next;
  for (let i = 0; i < nodes.length; i++)
    if (thread.children[i] !== nodes[i])
      thread.insertBefore(nodes[i], thread.children[i] || null);
  while (thread.children.length > nodes.length) thread.lastChild.remove();
  if (jump && next.has(jump)) {
    const target = next.get(jump).node;
    // Centering a message taller than the reader would hide its heading.
    target.scrollIntoView({
      block: target.offsetHeight > stream.clientHeight ? "start" : "center",
    });
    target.classList.add("highlight");
  } else if (offset !== undefined && next.has(anchor))
    stream.scrollTop +=
      next.get(anchor).node.getBoundingClientRect().top - offset;
  else if (force || near) stream.scrollTop = stream.scrollHeight;
  else stream.scrollTop = prior;
  jump = null;
  lastEnd = Math.max(0, stream.scrollHeight - stream.clientHeight);
  observe();
}
function foreground() {
  return (
    online &&
    !shell?.isCovered() &&
    !document.querySelector("dialog[open]") &&
    !document.hidden &&
    document.hasFocus() &&
    getSelection().isCollapsed
  );
}
function stopObserving() {
  cancelAnimationFrame(frame);
  clearTimeout(pause);
  frame = undefined;
  reads.observe([], false);
}
// Scrolling, reflow and snapshots can all arrive within one frame. Measure
// once and leave the decision to the reading rules.
function observe() {
  if (!foreground()) return stopObserving();
  frame ??= requestAnimationFrame(measure);
}
function measure() {
  if (!foreground()) return stopObserving();
  clearTimeout(pause);
  frame = undefined;
  const box = stream.getBoundingClientRect(),
    exposures = [];
  for (const key of reads.targets(state, (key) => rendered.get(key)?.entry)) {
    const { top, height } = rendered.get(key).node.getBoundingClientRect();
    const first = Math.max(0, box.top - top),
      end = Math.min(height, box.bottom - top);
    if (end > first) exposures.push({ id: key, first, end, total: height });
  }
  const { read, wait } = reads.observe(exposures, true, performance.now());
  for (const key of read) void acknowledge(key);
  if (wait !== undefined) pause = setTimeout(observe, wait);
}
async function acknowledge(key) {
  if (!(await perform(read(key)))) reads.failed(key);
}
const stored = (key) => JSON.parse(sessionStorage.getItem(key) || "null");
function editor() {
  const key = draftKey(id);
  draft = el("textarea", "");
  draft.value = stored(key)?.text ?? "";
  draft.rows = 2;
  draft.oninput = () => {
    const next = edit(state, id, stored(key), draft.value);
    if (next) sessionStorage.setItem(key, JSON.stringify(next));
    else sessionStorage.removeItem(key);
  };
  draft.onkeydown = (e) => {
    if (e.isComposing) return;
    if (
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.altKey &&
      !matchMedia("(pointer:coarse)").matches
    ) {
      e.preventDefault();
      send();
    }
    if (
      e.ctrlKey &&
      ["x", "e"].includes(e.key) &&
      draft.value.trim() &&
      draft.selectionStart === draft.selectionEnd
    ) {
      const { mode, note } = shortcut(state, id, e.key);
      if (mode || note) e.preventDefault();
      if (mode) send(mode);
      if (note) flash(note);
    }
  };
  controlsKey = null;
  recipient = row();
  composer.replaceChildren(draft, recipient);
}
function controls() {
  const now = compose(state, id, online),
    { question } = now;
  const key = JSON.stringify([id, now, document.documentElement.lang]);
  if (controlsKey === key) return;
  controlsKey = key;
  draft.placeholder = now.placeholder;
  draft.setAttribute("aria-label", tr("Message"));
  const sendButton = btn(tr("Send"), () => send(), "send", "round primary");
  sendButton.disabled = !now.enabled;
  recipient.replaceChildren(
    btn(tr("New project"), () => newProject(context()), "add", "round"),
    small(now.recipient),
    ...(question
      ? [btn(tr("Answer"), () => decision(question, context()))]
      : []),
    ...now.modes.map((mode) => btn(mode.label, () => send(mode))),
    ...(now.note ? [small(now.note)] : []),
    sendButton,
  );
}
async function send(mode) {
  const box = draft,
    key = draftKey(id),
    sent = stored(key);
  const { request, question, note } = prepare(state, id, sent, mode);
  if (note) flash(note);
  if (question) decision(question, context());
  if (request && (await perform(request)) && delivered(stored(key), sent)) {
    sessionStorage.removeItem(key);
    if (box === draft) {
      draft.value = "";
      stream.scrollTop = stream.scrollHeight;
      draft.focus();
    }
  }
}
async function refresh(target) {
  if (pending || !online) return;
  pending = target;
  refreshAt = Date.now();
  const original = client;
  draw();
  try {
    const value = await client.api(
      "quota" + (target === "all" ? "" : "?" + target),
    );
    if (original === client) quota = value;
  } catch {
    flash(tr("Refresh failed"));
  } finally {
    if (original === client) {
      pending = "";
      if (state && page === "usage") draw();
    }
  }
}
function draw(force = false) {
  if (!state) return;
  applyTheme();
  const lang =
    preferences.language === "default" ? state.language : preferences.language;
  force ||= document.documentElement.lang !== lang;
  language(lang);
  if (!known(state, id)) {
    id = "main";
    force = true;
  }
  const first = !shell;
  const switched = view !== page + id;
  if (switched) {
    view = page + id;
    stopObserving();
    reads.leave();
    pages.leave();
  }
  shell ??= mountWorkspace(workspace, {
    go,
    search: searchMessages,
    more,
    history: historyDialog,
    theme(value) {
      localStorage.setItem("aeolus.theme", value);
      draw(page === "settings");
    },
    cover(covered) {
      if (covered) stopObserving();
      else if (state && stream && page === "chat") observe();
    },
  });
  if (switched) {
    threadSize.disconnect();
    stream?.remove();
    composer?.remove();
    thread = el("div", page === "chat" ? "thread" : "page " + page);
    stream = el("main", first ? "" : "arriving", thread);
    stream.addEventListener("animationend", (e) => {
      if (e.target === e.currentTarget)
        e.currentTarget.classList.remove("arriving");
    });
    composer = el("footer", "composer");
    composer.hidden = page !== "chat";
    shell.work.append(stream, composer);
    if (page === "chat") {
      editor();
      stream.addEventListener("scroll", observe, { passive: true });
      threadSize.observe(stream);
      threadSize.observe(thread);
    }
  }
  force ||= switched;
  if (force) rendered.clear();
  shell.render({ ctx: context(), page, id, online });
  refreshConversation(state, online);
  if (page === "chat") {
    controls();
    feed(force);
  } else if (page === "inbox")
    thread.replaceChildren(...inbox(context(), attention(state)));
  else if (page === "settings" && force)
    thread.replaceChildren(
      ...settings({
        ...context(),
        section: preferenceTab,
        choose: (k) => {
          preferenceTab = k;
        },
      }),
    );
  else if (page === "usage")
    thread.replaceChildren(...usage(context(), quota, pending, refresh));
}
setInterval(() => {
  if (!state || document.hidden) return;
  expireCaptions(state);
  shell.tick();
  for (const item of document.querySelectorAll("[data-after]"))
    item.hidden = Date.now() < Number(item.dataset.after);
  for (const clock of document.querySelectorAll("[data-since]"))
    clock.textContent = duration(
      Math.max(0, Date.now() - Number(clock.dataset.since)) +
        Number(clock.dataset.elapsed || 0),
    );
  if (page === "usage" && Date.now() - refreshAt > 30000)
    void refresh("poll=1");
}, 1000);
window.addEventListener("blur", stopObserving);
document.addEventListener("aeolus-modal", () => {
  if (state && page === "chat") observe();
});
document.addEventListener("visibilitychange", () => {
  if (state && page === "chat") observe();
});
document.addEventListener("selectionchange", () => {
  if (state && page === "chat") observe();
});
window.addEventListener("focus", () => {
  if (state && page === "chat") observe();
});
