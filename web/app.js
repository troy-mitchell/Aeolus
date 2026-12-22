import { expireCaptions } from "./progress.js";
import { connection } from "./model.js";
const tailnet = document.documentElement.hasAttribute("data-tailnet");
const login = document.querySelector("#login"),
  field = document.querySelector("#token"),
  workspace = document.querySelector("#workspace"),
  toast = document.querySelector("#toast");
let client, notice;
function flash(text) {
  clearTimeout(notice);
  toast.textContent = text;
  toast.hidden = false;
  notice = setTimeout(() => (toast.hidden = true), 5000);
}
import {
  attention,
  jobs,
  active,
  modes,
  sendBody,
  messages,
  readable,
  duration,
} from "./model.js";
import {
  el,
  row,
  small,
  btn,
  icon,
  tr,
  language,
  markdown,
  date,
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
  sidebar,
  header,
  dock,
  composer,
  recipient;
let limit = 36,
  jump,
  view = "",
  reading,
  refreshAt = 0,
  rendered = new Map();
const toggles = new Set();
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
const title = (key) =>
  key === "main"
    ? tr("Console")
    : (state.subjects.find((s) => s.id === key)?.title ?? tr("Subject"));
function context() {
  return {
    state,
    title,
    open,
    preferences,
    logout: tailnet ? null : logout,
    redraw: () => draw(true),
    api: client.api,
    current: () => state,
    submit,
  };
}
function logout() {
  client?.close();
  stopObserving();
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith("aeolus.")) sessionStorage.removeItem(key);
  for (const d of document.querySelectorAll("dialog")) d.remove();
  state = null;
  toggles.clear();
  view = "";
  rendered.clear();
  quota = {};
  id = "main";
  page = "chat";
  pending = "";
  online = false;
  workspace.replaceChildren();
  workspace.hidden = true;
  login.hidden = false;
  field.focus();
}
function start(token) {
  client?.close();
  client = connection(
    token,
    (next) => {
      if (token) sessionStorage.setItem("aeolus.token", token);
      const first = !state,
        changed = next !== state || !online;
      if (!online) toast.hidden = true;
      state = next;
      online = true;
      login.hidden = true;
      workspace.hidden = false;
      if (changed) {
        draw(first);
        refreshSubagents(state);
      }
    },
    () => {
      if (online) {
        online = false;
        draw();
      }
      flash(tr("Offline"));
    },
    () => {
      logout();
      flash(tr("Invalid access token"));
    },
  );
}
login.onsubmit = (e) => {
  e.preventDefault();
  start(field.value.trim());
  field.value = "";
};
const inFlight = new Set();
async function submit(path, data) {
  if (!online) {
    flash(tr("Offline. Draft kept."));
    return;
  }
  const target = client;
  if (inFlight.has(path)) return;
  const key = "aeolus.retry." + path,
    old = sessionStorage.getItem(key);
  const saved = old ? JSON.parse(old) : null;
  if (
    saved &&
    JSON.stringify(saved.data) !== JSON.stringify(data) &&
    !confirm(
      tr(
        "Previous send unconfirmed. Check the turn before editing this draft.",
      ),
    )
  )
    return;
  const requestId =
    saved && JSON.stringify(saved.data) === JSON.stringify(data)
      ? saved.requestId
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
  sessionStorage.setItem(key, JSON.stringify({ requestId, data }));
  inFlight.add(path);
  try {
    const result = await client.api(path, { requestId, ...data });
    if (target !== client || !state) return;
    sessionStorage.removeItem(key);
    await target.update();
    return result;
  } catch (e) {
    if (e.rejected) sessionStorage.removeItem(key);
    flash(e.rejected ? e.message : tr("Response not confirmed"));
  } finally {
    inFlight.delete(path);
  }
}
function go(name) {
  page = name;
  draw(true);
  if (name === "usage" && !pending) void refresh("poll=1");
}
function open(key, entry) {
  if (key !== "main" && !state.subjects.some((s) => s.id === key)) return;
  id = key;
  jump = entry;
  go("chat");
}
function navigation(mobile) {
  const groups = attention(state);
  const nav = el("nav", mobile ? "dock" : "");
  for (const [name, label, image] of [
    ["chat", tr("Console"), "chat"],
    ["inbox", tr("Inbox"), "inbox"],
    ["usage", tr("Usage"), "usage"],
    ["settings", tr("Settings"), "settings"],
  ]) {
    if (name === "usage" && !state.quotaEnabled) continue;
    const selected = name === page && (name !== "chat" || id === "main");
    const b = btn(
      label,
      () => (name === "chat" ? open("main") : go(name)),
      image,
      selected ? "selected" : "",
    );
    if (name === "inbox" && groups[0].length + groups[1].length)
      b.append(el("b", "badge", groups[0].length + groups[1].length));
    nav.append(b);
  }
  return nav;
}
function projects(close = () => {}) {
  const list = el("div", "projects");
  for (const s of [...state.subjects].reverse()) {
    const b = btn(
      "",
      () => {
        close();
        open(s.id);
      },
      "project",
      s.id === id && page === "chat" ? "active" : "",
    );
    b.title = s.cwd;
    b.setAttribute("aria-label", s.title);
    const count = state.inbox.filter(
      (i) => i.subject === s.id && !i.muted,
    ).length;
    b.append(
      el("span", "truncate", s.title),
      count
        ? el("b", "badge", count)
        : active(state, s.id)
          ? el("i", "dot")
          : "",
    );
    list.append(b);
  }
  return list;
}
function picker() {
  const d = dialog(tr("Projects"));
  const search = el("input", "");
  search.placeholder = tr("Search projects");
  const list = projects(() => d.close());
  search.oninput = () => {
    for (const b of list.children)
      b.hidden = !(b.title + " " + b.textContent)
        .toLowerCase()
        .includes(search.value.toLowerCase());
  };
  d.append(
    search,
    list,
    btn(
      tr("New project"),
      () => {
        d.close();
        newProject(context());
      },
      "add",
    ),
  );
  search.focus();
}
function refreshNav() {
  const previous = sidebar.querySelector(".projects")?.scrollTop || 0;
  const brand = row(el("b", "logo", icon("wind")), el("strong", "", "Aeolus"));
  sidebar.replaceChildren(
    brand,
    navigation(false),
    row(
      small(tr("Projects")),
      btn(tr("New project"), () => newProject(context()), "add", "round"),
    ),
    projects(),
    btn(
      tr("Settings"),
      () => go("settings"),
      "settings",
      page === "settings" ? "selected" : "",
    ),
  );
  sidebar.querySelector(".projects").scrollTop = previous;
  dock.replaceChildren(navigation(true));
  const groups = attention(state);
  const head =
    page === "chat"
      ? title(id)
      : { settings: tr("Settings"), inbox: tr("Inbox"), usage: tr("Usage") }[
          page
        ];
  const more = btn(
    tr("Actions"),
    () => {
      const d = dialog(head);
      const action = (text, fn) =>
        d.append(
          btn(text, () => {
            d.close();
            fn();
          }),
        );
      action(tr("New project"), () => newProject(context()));
      action(tr("Activity"), () => historyDialog());
      if (id !== "main" && page === "chat") {
        const subject = state.subjects.find((s) => s.id === id);
        d.append(
          small(subject.cwd),
          small([subject.adapter, subject.model].filter(Boolean).join(" · ")),
        );
        action(tr("Rotate session"), () => {
          if (confirm(tr("Rotate this session at the next idle point?")))
            submit("subjects/" + subject.id + "/rotate", {});
        });
      }
      action(tr("Settings"), () => go("settings"));
    },
    "more",
    "round",
  );
  const stats = btn("", () => go("inbox"), null, "stats");
  stats.setAttribute("aria-label", tr("Inbox"));
  stats.append(
    ...[tr("Needs you"), tr("Unread"), tr("Running")].map((v, i) =>
      el("span", "", v + " " + groups[i].length),
    ),
  );
  header.replaceChildren(
    btn(tr("Projects"), picker, "menu", "round glass"),
    el("strong", "truncate", head),
    online ? stats : el("small", "error", tr("Offline")),
    el(
      "div",
      "glass row tools",
      btn(tr("Search"), searchMessages, "search", "round"),
      more,
    ),
  );
}
function historyDialog() {
  const d = dialog(tr("Activity"));
  const runs = state.runs.filter(
    (r) => page !== "chat" || id === "main" || r.subject === id,
  );
  for (const r of runs.reverse())
    d.append(small(title(r.subject)), activity(r, context()));
  if (!runs.length) d.append(tr("No activity"));
}
function searchMessages() {
  const d = dialog(tr("Search")),
    q = el("input", ""),
    results = el("div", "projects");
  q.placeholder = tr("Search messages");
  d.append(q, results);
  q.focus();
  q.oninput = () => {
    const query = q.value.trim().toLowerCase();
    results.replaceChildren();
    if (query)
      for (const e of [...state.entries]
        .reverse()
        .filter((e) => e.text.toLowerCase().includes(query))
        .slice(0, 60)) {
        const b = btn(
          title(e.subject),
          () => {
            d.close();
            open(e.subject, e.id);
          },
          null,
          "summary",
        );
        b.append(small(e.text.slice(0, 140)));
        results.append(b);
      }
  };
}
function turnControls(e) {
  const toggle = btn(
    e.folded ? tr("Expand turn") : tr("Fold turn"),
    () => {
      if (!toggles.delete(e.turn)) toggles.add(e.turn);
      feed(false, e.id);
      const node = rendered.get(e.id)?.node;
      node?.querySelector(".fold")?.focus({ preventScroll: true });
      if (node && e.folded) {
        const top =
          node.getBoundingClientRect().top - stream.getBoundingClientRect().top;
        if (top > stream.clientHeight / 3 || top < 0)
          node.scrollIntoView({ block: "start" });
      }
    },
    null,
    "fold",
  );
  toggle.setAttribute("aria-expanded", String(!e.folded));
  const tools = el("div", "row turn-tools", toggle);
  if (e.link)
    tools.append(
      btn(
        title(e.link),
        () => open(e.link, e.source),
        "project",
        "turn-source",
      ),
    );
  return tools;
}
function excerpt(text) {
  const prefix = Array.from(text.slice(0, 400)).slice(0, 180).join("");
  return (
    prefix.replace(/\s+/g, " ").trim() +
    (text.length > prefix.length ? "…" : "")
  );
}
function consoleReceipt(stage) {
  if (stage === "queued") return tr("Console · Received");
  if (stage === "running") return tr("Console · Processing…");
  if (stage === "interrupted") return tr("Interrupted");
  if (stage === "failed") return tr("Failed");
  return stage && stage !== "done" ? tr(stage) : "";
}
function item(e) {
  const mine = e.role === "You" && !e.architect && !e.mirror,
    input = state.inputs.find((i) => i.id === e.inputId);
  const notice = state.inbox.find((i) => i.id === e.id && !i.muted);
  const who = mine
    ? tr("You")
    : e.architect ||
      (e.mirror && e.role === "You" ? tr("Architect") : "") ||
      (id === "main" && e.run && state.runs.some((r) => r.id === e.run)
        ? e.role
        : tr(e.role));
  const receipt = e.pendingAnswer
    ? tr("receipt pending")
    : input
      ? {
          held: tr("Waiting for this turn to finish"),
          rejected: tr("Not delivered"),
          unknown: tr("Response not confirmed"),
          completed: tr("Processed"),
          started: tr("Running"),
          sending: tr("Sending"),
          queued: tr("CLI queued"),
        }[input.status] || input.status
      : consoleReceipt(e.stage);
  const box = el(
    "section",
    e.folded ? "message folded" : mine ? "mine message" : "message",
  );
  if (e.first) box.append(turnControls(e));
  if (e.folded) {
    const preview = el(
      "div",
      "excerpt",
      el("b", "", who),
      el("span", "truncate", excerpt(e.text)),
    );
    preview.title = date(e.at, true);
    if (notice && !notice.needs) preview.append(small(tr("Unread")));
    box.append(preview);
    if (receipt) box.append(small(receipt));
  } else {
    box.append(
      row(
        el("b", "", who),
        small(date(e.at, true)),
        small(receipt),
        btn(tr("Copy"), () => copy(e.text), "copy", "round copy"),
      ),
      mine ? el("div", "bubble", e.text) : markdown(e.text),
    );
  }
  if (e.id) box.dataset.entry = e.id;
  if (input?.reason) box.append(small(input.reason));
  if (e.link && !e.first && (!e.turn || (!e.folded && e.source)))
    box.append(
      btn(
        title(e.link),
        () => open(e.link, e.source),
        "project",
        "turn-source",
      ),
    );
  if (notice?.questionId)
    box.append(
      btn(tr("Answer"), () => decision(notice, context()), null, "primary"),
    );
  if (notice && !notice.needs && !e.folded)
    box.append(
      btn(tr("Mark read"), () => submit("inbox/" + notice.id + "/read", {})),
    );
  return box;
}
function feed(force, anchor) {
  let rows = messages(state, id, toggles);
  const near =
    stream.scrollHeight - stream.scrollTop - stream.clientHeight < 60;
  const prior = stream.scrollTop;
  // Keep the first visible message mounted when new entries arrive above the fold.
  if (!near && !force && rendered.size) {
    const first = rows.findIndex((e) => rendered.has(e.id));
    if (first >= 0) limit = Math.max(limit, rows.length - first);
  }
  if (jump) {
    const index = rows.findIndex((e) => e.id === jump);
    if (index >= 0) {
      limit = Math.max(limit, rows.length - index);
      if (rows[index].folded) {
        const key = rows[index].turn;
        if (!toggles.delete(key)) toggles.add(key);
        rows = messages(state, id, toggles);
      }
    }
  }
  // Include a whole request at the page boundary. In particular never
  // leave a progress card without its prompt and expand control.
  while (
    rows.length > limit &&
    rows.at(-limit)?.turn &&
    rows.at(-limit - 1)?.turn === rows.at(-limit).turn
  )
    limit++;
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
  if (rows.length > limit)
    nodes.push(
      btn(
        tr("Earlier messages"),
        () => {
          const old = stream.scrollHeight;
          limit += 36;
          feed(false);
          stream.scrollTop = prior + stream.scrollHeight - old;
        },
        null,
        "earlier",
      ),
    );
  for (const [index, e] of rows.slice(-limit).entries()) {
    const key = e.id || "row" + index;
    const last = rendered.get(key);
    if (e.progress) {
      const r = e.progress;
      const compact =
        e.folded || ["completed", "cancelled", "failed"].includes(r.status);
      const children = compact ? [] : jobs(state, r);
      const sig = JSON.stringify([
        r,
        compact,
        children,
        title(r.subject),
        online,
      ]);
      const node =
        last?.sig === sig
          ? last.node
          : el(
              "div",
              "turn-progress",
              activity(r, context(), compact),
              ...children.map((c) => activity(c, context())),
            );
      node.dataset.progress = r.id;
      next.set(key, { sig, node });
      nodes.push(node);
      continue;
    }
    const sig = JSON.stringify([
      e,
      e.link && title(e.link),
      state.inputs.find((i) => i.id === e.inputId),
      state.inbox.find((n) => n.id === e.id),
    ]);
    const node = last?.sig === sig ? last.node : item(e);
    next.set(key, { sig, node, entry: e });
    nodes.push(node);
  }
  rendered = next;
  if (!rows.length)
    nodes.push(
      el(
        "section",
        "empty",
        el("b", "logo", icon("wind")),
        el("h1", "", tr("Console")),
        small(
          state.mainstage
            ? tr("What would you like to work on?")
            : tr("Console disabled · Run aeolus setup console"),
        ),
        btn(tr("New project"), () => newProject(context()), "add"),
      ),
    );
  const live =
    id === "main" && Array.isArray(state.timeline)
      ? []
      : state.runs.filter(
          (r) =>
            !r.parent &&
            (id === "main" || id === r.subject) &&
            active(state, r.subject)?.id === r.id,
        );
  for (const r of live) {
    if (id === "main")
      nodes.push(btn(title(r.subject), () => open(r.subject), "project"));
    nodes.push(activity(r, context()));
    for (const child of jobs(state, r)) nodes.push(activity(child, context()));
  }
  for (let i = 0; i < nodes.length; i++)
    if (thread.children[i] !== nodes[i])
      thread.insertBefore(nodes[i], thread.children[i] || null);
  while (thread.children.length > nodes.length) thread.lastChild.remove();
  if (jump && next.has(jump)) {
    const target = next.get(jump).node;
    target.scrollIntoView({ block: "center" });
    target.classList.add("highlight");
  } else if (offset !== undefined && next.has(anchor))
    stream.scrollTop +=
      next.get(anchor).node.getBoundingClientRect().top - offset;
  else if (force || near) stream.scrollTop = stream.scrollHeight;
  else stream.scrollTop = prior;
  jump = null;
  observe();
}
function stopObserving() {
  reading?.disconnect();
  reading = null;
}
function observe() {
  if (!online || document.hidden || !document.hasFocus())
    return stopObserving();
  // A different project can stream activity several times per second.
  // Keep the dwell timer only for identical, still-mounted message nodes.
  if (reading) return reading.update();
  const targets = new Set();
  const observing = new WeakMap();
  const seen = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        observing.set(e.target, e);
        if (e.intersectionRatio >= 0.995) {
          const node = e.target,
            key = node.dataset.entry;
          setTimeout(() => {
            if (
              !state ||
              !online ||
              seen !== reading?.observer ||
              !targets.has(node) ||
              observing.get(node) !== e ||
              document.hidden ||
              !document.hasFocus() ||
              document.querySelector("dialog[open]") ||
              !getSelection().isCollapsed ||
              !node.isConnected
            )
              return;
            const a = node.getBoundingClientRect(),
              b = stream.getBoundingClientRect();
            if (
              a.top >= b.top - 1 &&
              a.bottom <= b.bottom + 1 &&
              state.inbox.some(
                (i) =>
                  i.id === key && readable(state, rendered.get(key)?.entry, i),
              )
            )
              void submit("inbox/" + key + "/read", {});
          }, 900);
        }
      }
    },
    { root: stream, threshold: 0.995 },
  );
  reading = {
    observer: seen,
    disconnect: () => seen.disconnect(),
    update() {
      const next = new Set();
      for (const i of state.inbox) {
        const row = rendered.get(i.id);
        if (readable(state, row?.entry, i)) next.add(row.node);
      }
      for (const node of targets)
        if (!next.has(node)) {
          targets.delete(node);
          observing.delete(node);
          seen.unobserve(node);
        }
      for (const node of next)
        if (!targets.has(node)) {
          targets.add(node);
          seen.observe(node);
        }
    },
  };
  reading.update();
}
function answerAddress() {
  const question = state.inbox.find(
    (i) => i.subject === id && i.questionId && !i.muted,
  );
  return question ? JSON.stringify([question.id, question.questionId]) : "";
}
function editor() {
  const key = "aeolus.draft." + id;
  draft = el("textarea", "");
  const stored = JSON.parse(sessionStorage.getItem(key) || "null");
  draft.value = stored?.text ?? "";
  if (stored) draft.dataset.address = stored.address;
  draft.rows = 2;
  draft.placeholder = tr("Message") + " " + title(id) + "…";
  draft.setAttribute("aria-label", tr("Message"));
  draft.oninput = () => {
    if (!draft.value) {
      delete draft.dataset.address;
      sessionStorage.removeItem(key);
      return;
    }
    draft.dataset.address ??= answerAddress();
    sessionStorage.setItem(
      key,
      JSON.stringify({ text: draft.value, address: draft.dataset.address }),
    );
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
      send("");
    }
    if (
      e.ctrlKey &&
      ["x", "e"].includes(e.key) &&
      draft.value.trim() &&
      draft.selectionStart === draft.selectionEnd
    ) {
      const offered = modes(state, active(state, id));
      const mode =
        e.key === "x"
          ? offered.includes("stopAndSend")
            ? "stopAndSend"
            : "interrupt"
          : "queue";
      if (offered.includes(mode)) {
        e.preventDefault();
        send(mode);
      }
    }
  };
  recipient = row();
  composer.replaceChildren(draft, recipient);
}
function controls() {
  const sub = state.subjects.find((s) => s.id === id),
    run = active(state, id),
    profile = state.profiles.find((p) => p.adapter === sub?.adapter);
  const effort =
    sub?.effortPreference && sub.effortPreference.adapter === sub.adapter
      ? sub?.effortPreference?.level
      : profile?.effort;
  const controls = [
    btn(tr("New project"), () => newProject(context()), "add", "round"),
    small(
      sub
        ? [
            sub.adapter,
            sub.model,
            effort,
            sub.workspacePeers > 0 &&
              tr("Other active sessions") + " " + sub.workspacePeers,
          ]
            .filter(Boolean)
            .join(" · ")
        : tr("Console"),
    ),
  ];
  const question = state.inbox.find(
    (i) => i.subject === id && i.questionId && !i.muted,
  );
  if (question)
    controls.push(btn(tr("Answer"), () => decision(question, context())));
  for (const mode of modes(state, run))
    controls.push(
      btn(
        mode === "queue"
          ? tr("Queue")
          : mode === "stopAndSend"
            ? tr("Stop and send")
            : tr("Interrupt"),
        () => send(mode),
      ),
    );
  const sendButton = btn(tr("Send"), () => send(""), "send", "round primary");
  const blocked =
    !state.mainstage &&
    (!sub ||
      (state.features?.environment?.includes("requiresConsole") &&
        !run &&
        !question));
  if (blocked) controls.push(small(tr("Setup required")));
  sendButton.disabled = !online || !!blocked;
  controls.push(sendButton);
  recipient.replaceChildren(...controls);
}
async function send(mode) {
  const box = draft,
    text = box.value,
    key = "aeolus.draft." + id;
  if (!text.trim()) return;
  if (box.dataset.address !== answerAddress()) {
    flash(tr("Pending question changed. Clear the draft and try again."));
    return;
  }
  const run = active(state, id);
  if (!mode && run?.status === "uncertain") {
    flash(tr("Needs review"));
    return;
  }
  const question = state.inbox.find(
    (i) => i.subject === id && i.questionId && !i.muted,
  );
  if (question && id !== "main" && !mode) {
    if (
      question.kind !== "question" ||
      (question.form && !question.form.custom)
    ) {
      decision(question, context());
      return;
    }
  }
  if (mode && !modes(state, run).includes(mode)) return;
  const answer = question && id !== "main" && !mode;
  const path = answer
    ? "inbox/" + question.id + "/answer"
    : id === "main"
      ? "mainstage/send"
      : "subjects/" + id + "/send";
  const out = await submit(
    path,
    answer
      ? { text, questionId: question.questionId }
      : sendBody(text, mode, run),
  );
  if (out && JSON.parse(sessionStorage.getItem(key) || "null")?.text === text) {
    sessionStorage.removeItem(key);
    if (box === draft) {
      draft.value = "";
      delete draft.dataset.address;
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
  language(
    preferences.language === "default" ? state.language : preferences.language,
  );
  if (id !== "main" && !state.subjects.some((s) => s.id === id)) {
    id = "main";
    force = true;
  }
  if (force || view !== page + id) {
    force = true;
    view = page + id;
    rendered.clear();
    stopObserving();
    limit = 36;
    sidebar = el("aside", "glass");
    header = el("header", "row");
    thread = el("div", page === "chat" ? "thread" : "page");
    stream = el("main", "", thread);
    composer = el("div", "glass composer");
    composer.hidden = page !== "chat";
    dock = el("footer", "");
    workspace.replaceChildren(
      sidebar,
      el("div", "work", header, stream, composer),
      dock,
    );
    if (page === "chat") editor();
  }
  refreshNav();
  if (page === "chat") {
    controls();
    feed(force);
  } else if (page === "inbox")
    thread.replaceChildren(...inbox(context(), attention(state)));
  else if (page === "settings" && force)
    thread.replaceChildren(...settings(context()));
  else if (page === "usage")
    thread.replaceChildren(...usage(context(), quota, pending, refresh));
}
setInterval(() => {
  if (!state || document.hidden) return;
  expireCaptions(state);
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
document.addEventListener("visibilitychange", () => {
  if (state && page === "chat") observe();
});
window.addEventListener("focus", () => {
  if (state && page === "chat") observe();
});
if (tailnet) {
  login.hidden = true;
  sessionStorage.removeItem("aeolus.token");
  start("");
} else if (sessionStorage.getItem("aeolus.token"))
  start(sessionStorage.getItem("aeolus.token"));
