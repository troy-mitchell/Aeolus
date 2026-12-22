import { mountWorkspace } from "./workspace.js";
import { conversationSettings, refreshConversation } from "./conversation.js";
import { supported } from "../client/delegation.js";
import { agentIcon, agentName } from "./icons.js";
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
import {
  attention,
  jobs,
  active,
  inputClosed,
  modes,
  sendBody,
  releasable,
  messages,
  duration,
} from "../client/model.js";
import { receipts } from "../client/reading.js";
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
  shell,
  controlsKey,
  preferenceTab,
  composer,
  recipient;
let limit = 36,
  jump,
  view = "",
  reads = receipts(),
  frame,
  pause,
  refreshAt = 0,
  rendered = new Map();
const toggles = new Set();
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
const title = (key) =>
  key === "main"
    ? tr("Console")
    : (state.subjects.find((s) => s.id === key)?.title ?? tr("Subject"));
function context() {
  return {
    state,
    title,
    open: (key, entry) => open(key, entry, true),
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
  clearTimeout(notice);
  toast.hidden = true;
  inFlight.clear();
  threadSize.disconnect();
  stopObserving();
  reads = receipts();
  for (const d of document.querySelectorAll("dialog")) d.remove();
  state = null;
  toggles.clear();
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
  client = target;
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
    if (target !== client) return;
    if (e.rejected) sessionStorage.removeItem(key);
    flash(e.rejected ? e.message : tr("Response not confirmed"));
  } finally {
    if (target === client) inFlight.delete(path);
  }
}
function go(name) {
  shell?.close();
  if (page !== name) preferenceTab = undefined;
  page = name;
  draw(true);
  if (name === "usage" && !pending) void refresh("poll=1");
}
// Only the inbox opens an entry as a visit. A source link or a search
// result shows the same message and still leaves it to be read.
function open(key, entry, visited = false) {
  if (key !== "main" && !state.subjects.some((s) => s.id === key)) return;
  id = key;
  jump = entry;
  go("chat");
  reads.visit(visited ? entry : undefined);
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
    d.append(small(title(r.subject)), activity(r, context()));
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
  q.oninput = () => {
    const query = q.value.trim().toLowerCase();
    results.replaceChildren();
    if (!query) return;
    for (const subject of [...state.subjects]
      .reverse()
      .filter((s) => (s.title + " " + s.cwd).toLowerCase().includes(query))
      .slice(0, 30)) {
      const result = btn(
        subject.title,
        () => {
          d.close();
          open(subject.id);
        },
        "project",
        "summary",
      );
      result.append(small(subject.cwd));
      results.append(result);
    }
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
    e.folded ? "right" : "down",
    "round fold",
  );
  toggle.setAttribute("aria-expanded", String(!e.folded));
  return el("div", "row turn-tools", toggle, e.link && sourceLink(e));
}
function sourceLink(e) {
  const cwd = state.subjects.find((s) => s.id === e.link)?.cwd;
  const dir = cwd?.split("/").filter(Boolean).at(-1);
  const label = [dir, title(e.link)].filter(Boolean).join(" · ");
  const link = btn("", () => open(e.link, e.source), null, "turn-source");
  link.setAttribute("aria-label", label);
  link.title = label;
  link.append(el("span", "truncate", label), icon("link"));
  return link;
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
          released: tr("Next turn"),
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
  if (e.first) {
    box.classList.add("turn-start");
    box.append(turnControls(e));
  }
  const actor =
    typeof e.architect === "string"
      ? e.architect.replace(/^architect-/i, "").toLowerCase()
      : null;
  const name =
    actor && ["claude", "codex", "agy"].includes(actor)
      ? agentName(actor)
      : who;
  if (e.folded) {
    const preview = el(
      "div",
      "excerpt",
      el("b", mine ? "author" : "", name),
      el("span", "", excerpt(e.text)),
    );
    preview.title = date(e.at, true);
    if (notice && !notice.needs) preview.append(small(tr("Unread")));
    box.append(preview);
    if (receipt) box.append(small(receipt));
  } else {
    const meta = el(
      "div",
      "row message-meta",
      !mine && agentIcon(actor),
      el("b", "", name),
      e.link && !e.first && (!e.turn || e.source) && sourceLink(e),
      el("time", "", date(e.at, true)),
      receipt && small(receipt),
      btn(tr("Copy"), () => copy(e.text), "copy", "round copy"),
    );
    box.append(meta, mine ? el("div", "bubble", e.text) : markdown(e.text));
  }
  if (e.id) box.dataset.entry = e.id;
  if (input?.reason) box.append(small(input.reason));
  const run = input?.status === "held" && heldNext(input.id);
  if (run)
    box.append(btn(tr("End turn and send now"), () => release(input.id, run)));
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
// The run that would end to let this held message go next.
function heldNext(input) {
  const run = id !== "main" && active(state, id);
  if (run && releasable(state, run) === input) return run;
}
function confirmEnd() {
  return confirm(
    tr(
      "End this turn? The client's current and background work stops. Your message runs next.",
    ),
  );
}
// Send no text. The held message keeps its identity and place in the queue.
function release(input, run) {
  if (heldNext(input)?.attempt !== run.attempt || !confirmEnd()) return;
  void submit(
    "subjects/" + run.subject + "/send",
    sendBody(undefined, "endAndSend", run),
  );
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
    if (e.previous) {
      const p = e.previous;
      const node = el(
        "div",
        "turn-progress previous-command",
        small(
          [
            agentName(p.actor),
            p.id.slice(0, 8),
            p.superseded ? tr("Superseded") : tr("Interrupted"),
            duration(p.elapsed),
          ].join(" · "),
        ),
      );
      next.set(key, { node });
      nodes.push(node);
      continue;
    }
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
    const input = state.inputs.find((i) => i.id === e.inputId);
    const sig = JSON.stringify([
      e,
      e.link && title(e.link),
      e.link && state.subjects.find((s) => s.id === e.link)?.cwd,
      input,
      state.inbox.find((n) => n.id === e.id),
      input?.status === "held" && heldNext(input.id)?.attempt,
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
        el("h1", "", title(id)),
        small(
          state.mainstage
            ? tr("What would you like to work on?")
            : tr("Console disabled · Run aeolus setup console"),
        ),
        btn(tr("New project"), () => newProject(context()), "add"),
      ),
    );
  const live =
    id !== "main" || Array.isArray(state.timeline)
      ? []
      : state.runs.filter(
          (r) => !r.parent && active(state, r.subject)?.id === r.id,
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
  if (!(await submit("inbox/" + key + "/read", {}))) reads.failed(key);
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
      const run = active(state, id);
      const offered = modes(state, run);
      const mode =
        e.key === "x"
          ? (["stopAndSend", "endAndSend"].find((m) => offered.includes(m)) ??
            "interrupt")
          : "queue";
      if (offered.includes(mode)) {
        e.preventDefault();
        send(mode);
      } else if (inputClosed(run)) {
        e.preventDefault();
        closedNotice(run);
      }
    }
  };
  controlsKey = null;
  recipient = row();
  composer.replaceChildren(draft, recipient);
}
function modeLabel(mode) {
  return mode === "queue"
    ? tr("Queue")
    : mode === "stopAndSend"
      ? tr("Stop and send")
      : mode === "endAndSend"
        ? tr("End turn and send")
        : tr("Interrupt");
}
// Name the actions that still deliver a message to this conversation.
function closedInput(offered) {
  return [
    tr("This client no longer accepts input"),
    ...offered.map(modeLabel),
  ].join(" · ");
}
function closedNotice(run) {
  flash(tr("Draft kept.") + " " + closedInput(modes(state, run)));
}
function controls() {
  const sub = state.subjects.find((s) => s.id === id),
    run = active(state, id),
    profile = state.profiles.find((p) => p.adapter === sub?.adapter);
  const effort =
    sub?.effortPreference && sub.effortPreference.adapter === sub.adapter
      ? sub?.effortPreference?.level
      : profile?.effort;
  const question = state.inbox.find(
    (i) => i.subject === id && i.questionId && !i.muted,
  );
  const offered = modes(state, run);
  const closed = inputClosed(run) && !question;
  const key = JSON.stringify([
    id,
    sub?.adapter,
    sub?.model,
    sub?.title,
    run?.id,
    run?.attempt,
    run?.directionTarget,
    sub?.workspacePeers,
    effort,
    question,
    offered,
    closed,
    online,
    state.mainstage,
    state.features?.environment,
    !!run,
    document.documentElement.lang,
  ]);
  if (controlsKey === key) return;
  controlsKey = key;
  draft.placeholder = closed
    ? closedInput(offered)
    : id === "main"
      ? tr("Ask anything across your projects…")
      : tr("Message") + " " + title(id) + "…";
  draft.setAttribute("aria-label", tr("Message"));
  const controls = [
    btn(tr("New project"), () => newProject(context()), "add", "round"),
    small(
      sub
        ? [
            agentName(sub.adapter),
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
  if (question)
    controls.push(btn(tr("Answer"), () => decision(question, context())));
  for (const mode of offered)
    controls.push(
      btn(modeLabel(mode), () => {
        if (controlsKey === key) send(mode);
      }),
    );
  const sendButton = btn(tr("Send"), () => send(""), "send", "round primary");
  const blocked =
    !state.mainstage &&
    (!sub ||
      (state.features?.environment?.includes("requiresConsole") &&
        !run &&
        !question));
  if (blocked) controls.push(small(tr("Setup required")));
  sendButton.disabled = !online || !!blocked || closed;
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
  if (mode === "endAndSend" && !confirmEnd()) return;
  const answer = question && id !== "main" && !mode;
  if (!mode && !answer && inputClosed(run)) {
    closedNotice(run);
    return;
  }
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
  const lang =
    preferences.language === "default" ? state.language : preferences.language;
  force ||= document.documentElement.lang !== lang;
  language(lang);
  if (id !== "main" && !state.subjects.some((s) => s.id === id)) {
    id = "main";
    force = true;
  }
  const first = !shell;
  const switched = view !== page + id;
  if (switched) {
    view = page + id;
    stopObserving();
    reads.leave();
    limit = 36;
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
