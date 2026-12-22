import { agentIcon, agentName } from "./icons.js";
import {
  subagents,
  liveInfo,
  refreshLive,
  followActivity,
  activityHead,
  line,
} from "./progress.js";
import {
  el,
  icon,
  row,
  small,
  heading,
  tr,
  btn,
  dialog,
  select,
  date,
  number,
  markdown,
} from "./render.js";
import { remaining, quietReview } from "../client/model.js";
import { period } from "../client/progress.js";
import { details } from "../client/activity.js";
import { withText } from "../client/job.js";
import { status, card } from "../client/run.js";
export { status };

function checks(api, onIssue) {
  const card = el("article", "readiness");
  const summary = el("summary", "", tr("Checking local settings…"));
  const body = el("div", "");
  const section = el("details", "", summary, body);
  card.append(section);
  const roles = {
    fast: tr("Fast model"),
    architect: tr("Architect"),
    executor: tr("Executor"),
    delegation: tr("Delegation"),
    web: tr("Web UI"),
    pi: "Pi",
    state: tr("State directory"),
  };
  const issues = {
    disabled: tr("Off"),
    missing: tr("Not installed"),
    sandbox: tr("Sandbox unavailable"),
    profile: tr("Check profile"),
    credential: tr("Credential missing"),
    unconfigured: tr("Not configured"),
    permissions: tr("Check permissions"),
    invalid: tr("Invalid settings"),
    unused: tr("Not assigned"),
    unavailable: tr("Unavailable"),
  };
  api("environment")
    .then(({ ready, checks }) => {
      summary.textContent = ready
        ? tr("Local requirements met")
        : tr("Setup required");
      section.open = !ready;
      if (!ready) onIssue();
      for (const check of checks) {
        const [role, alias] = check.id.split(".");
        const title = [roles[role] ?? role, alias].filter(Boolean).join(" · ");
        const status = check.issue
          ? (issues[check.issue] ?? check.issue)
          : tr("Ready");
        const value = small(status);
        if (check.level === "required") value.className = "error";
        body.append(row(el("span", "", title), value));
        if (check.action) body.append(el("code", "", tr(check.action)));
      }
      body.append(small(tr("These checks do not verify sign-in or quota.")));
    })
    .catch(() => {
      onIssue();
      summary.textContent = tr("Checks unavailable");
      body.replaceChildren(small("aeolus doctor"));
    });
  return card;
}

function deviceSettings(api) {
  const list = el("div", "devices");
  api("web/devices")
    .then(({ devices }) => {
      if (!devices?.length) return;
      list.append(heading(tr("Remembered devices")));
      for (const { current, id, createdAt, expiresAt } of devices) {
        const label =
          (current ? tr("This browser") + " · " : "") + id.slice(0, 8);
        const info = el(
          "div",
          "",
          el("b", "", label),
          small(
            date(createdAt, true) +
              " · " +
              tr("Expires") +
              " " +
              date(expiresAt, true),
          ),
        );
        if (current) {
          list.append(
            info,
            small(tr("Sign in with your token to manage other devices.")),
          );
          continue;
        }
        const remove = btn(tr("Revoke"), async () => {
          if (!confirm(tr("Revoke access for this device?") + " " + label))
            return;
          remove.disabled = true;
          try {
            await api("web/devices", { action: "revoke", id });
            entry.remove();
            if (!list.querySelector("button")) list.replaceChildren();
          } catch {
            remove.disabled = false;
            remove.textContent = tr("Retry");
          }
        });
        const entry = row(info, remove);
        list.append(entry);
      }
    })
    .catch(() => list.append(small(tr("Device list unavailable"))));
  return list;
}

export function settings({
  state,
  api,
  preferences,
  redraw,
  logout,
  section = "general",
  choose,
}) {
  const change = (key) => (value) => {
    localStorage.setItem("aeolus." + key, value);
    redraw();
  };
  const about = el("article", "about", heading("Aeolus"));
  api("health")
    .then((info) => {
      const repo = el("a", "", tr("Source repository"));
      repo.href = "https://github.com/TroyMitchell911/Aeolus";
      if (!info.dirty && /^[a-f0-9]{7,40}$/.test(info.commit))
        repo.href += "/tree/" + info.commit;
      repo.target = "_blank";
      repo.rel = "noopener noreferrer";
      about.append(
        row(tr("Version"), small(info.version)),
        row(
          tr("Git commit"),
          small((info.commit || "—") + (info.dirty ? "-dirty" : "")),
        ),
        btn(tr("Open source license"), async () => {
          const d = dialog(tr("Open source license"));
          try {
            const result = await fetch("/license");
            if (!result.ok) throw Error();
            d.append(el("pre", "license", await result.text()));
          } catch {
            d.append(tr("unavailable"));
          }
        }),
        repo,
      );
      const credits = el(
        "details",
        "attribution",
        el("summary", "", tr("Fonts and icons")),
      );
      for (const [name, file] of [
        ["Geist", "geist"],
        ["Geist Mono", "mono"],
        ["Lucide", "lucide"],
      ]) {
        const link = el("a", "", name);
        link.href = "/" + file + "-license.txt";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        credits.append(link);
      }
      about.append(credits);
    })
    .catch(() => about.append(tr("Offline")));
  const tabs = el("div", "settings-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", tr("Settings"));
  const panels = [];
  function selectPanel(key) {
    for (const item of tabs.children) {
      const selected = item.dataset.panel === key;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.id !== "prefs-" + key;
    choose?.(key);
  }
  function tab(key, label, content) {
    const button = btn(label, () => selectPanel(key));
    button.id = "tab-" + key;
    button.dataset.panel = key;
    button.setAttribute("role", "tab");
    content.id = "prefs-" + key;
    button.setAttribute("aria-controls", content.id);
    content.setAttribute("role", "tabpanel");
    content.setAttribute("aria-labelledby", button.id);
    tabs.append(button);
    panels.push(content);
    return button;
  }
  tabs.onkeydown = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = Array.from(tabs.children);
    const next = all[(all.indexOf(e.target) + step + all.length) % all.length];
    next.focus();
    next.click();
  };
  const set = (key, value, label, cls, glyph) => {
    const b = btn(
      label,
      () => {
        change(key)(value);
        document.getElementById(b.id)?.focus({ preventScroll: true });
      },
      glyph,
      cls,
    );
    b.id = "choose-" + key + "-" + value;
    b.setAttribute("aria-pressed", String(value === preferences[key]));
    return b;
  };
  const theme = (key, label, glyph) => {
    const card = set("theme", key, label, "sample " + key, glyph);
    const illustration = el(
      "span",
      "mini",
      el("span", ""),
      el("span", ""),
      el("span", ""),
    );
    illustration.setAttribute("aria-hidden", "true");
    const caption = el("span", "caption", ...card.childNodes);
    if (key === preferences.theme) caption.append(icon("check"));
    card.replaceChildren(illustration, caption);
    return card;
  };
  const general = el(
    "div",
    "general",
    row(
      heading(tr("Appearance")),
      set("theme", "system", tr("System"), "option"),
    ),
    el(
      "div",
      "samples",
      theme("light", tr("Light"), "sun"),
      theme("dark", tr("Dark"), "moon"),
    ),
    row(
      heading(tr("Language")),
      el(
        "div",
        "languages",
        set("language", "default", tr("Daemon default"), "option"),
        set("language", "en", "English", "option"),
        set("language", "zh-CN", "简体中文", "option"),
      ),
    ),
    logout &&
      el(
        "section",
        "session-settings",
        heading(tr("Session")),
        btn(tr("Sign out"), logout, "logout"),
        deviceSettings(api),
      ),
  );
  tab("general", tr("General"), general);
  if (state?.features?.environment?.includes("checks")) {
    const health = tab(
      "environment",
      tr("Environment"),
      checks(api, () => health.classList.add("issue")),
    );
  }
  tab("about", tr("About"), about);
  selectPanel(
    panels.some((p) => p.id === "prefs-" + section) ? section : "general",
  );
  return [tabs, ...panels];
}

export function newProject({ state, submit, open }) {
  if (
    state.mainstage === false &&
    state.features?.environment?.includes("requiresConsole")
  )
    return dialog(
      tr("Setup required"),
      small(tr("Console disabled · Run aeolus setup console")),
    );
  const cwd = el("input", ""),
    title = el("input", ""),
    text = el("textarea", ""),
    levels = el("div", ""),
    error = el("small", "error");
  const profile = select(
    tr("Architect"),
    state.profiles.map((p) => [
      p.adapter,
      p.adapter + " · " + (p.model || tr("Default model")),
    ]),
    state.profiles.find((p) => p.preferred)?.adapter,
    update,
  );
  let level;
  function update() {
    const p = state.profiles.find((p) => p.adapter === profile.value);
    level = select(
      tr("Reasoning"),
      [["", p.effort || tr("Default")], ...p.levels.map((v) => [v, v])],
      "",
      () => {},
    );
    levels.replaceChildren(el("label", "", tr("Reasoning"), level));
  }
  update();
  cwd.placeholder = "~/project";
  text.rows = 4;
  const create = btn(
    tr("Create and send"),
    async () => {
      if (!cwd.value.trim() || !text.value.trim()) {
        error.textContent = tr("Enter a directory and a message");
        return;
      }
      const payload = {
        cwd: cwd.value.trim(),
        text: text.value,
        title: title.value,
        profile: profile.value,
        level: level.value || undefined,
      };
      const out = await submit("projects/create", payload);
      if (out) {
        d.close();
        open(out.subjectId);
      } else error.textContent = tr("Check your directory and connection");
    },
    null,
    "primary",
  );
  const d = dialog(
    tr("New project"),
    el("label", "", tr("Directory"), cwd),
    el("label", "", tr("Title (optional)"), title),
    el("label", "", tr("Architect"), profile),
    levels,
    el("label", "", tr("First message"), text),
    error,
    create,
  );
}

export function decision(item, ctx) {
  const { state, submit } = ctx;
  const entry = state.entries.find((e) => e.id === item.id);
  if (item.kind === "confirmation" && !entry) {
    dialog(tr("Confirm"), tr("Full confirmation unavailable. Esc to close."));
    return;
  }
  const prompt = el(
    "div",
    "question",
    entry?.text ??
      state.exchanges.find((x) => x.id === item.source)?.answer ??
      item.text,
  );
  const form = item.form,
    custom = el("textarea", ""),
    actions = row(),
    error = el("small", "error");
  const subject = state.subjects.find((s) => s.id === item.subject);
  const label = item.kind === "confirmation" ? tr("Confirm") : tr("Question");
  const d = dialog(
    subject?.title || label,
    subject &&
      el(
        "div",
        "row source",
        agentIcon(subject.adapter),
        small(
          [
            agentName(subject.adapter),
            subject.cwd?.split("/").filter(Boolean).at(-1),
            label,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
    prompt,
  );
  d.classList.add("decision");
  if (subject)
    actions.append(
      btn(tr("Open conversation"), () => {
        d.close();
        ctx.open(item.subject, item.id);
      }),
    );
  const choices = (form?.choices || []).map((name, i) => {
    const input = el("input", "");
    input.type = form.multiple ? "checkbox" : "radio";
    input.value = i;
    input.name = "answer";
    d.append(el("label", "choice", input, name));
    return input;
  });
  const key = "aeolus.answer." + item.id + "." + item.questionId;
  if (item.kind === "question" && (!form || form.custom)) {
    custom.value = sessionStorage.getItem(key) ?? "";
    custom.placeholder = tr("Or write your own answer…");
    custom.setAttribute("aria-label", tr("Answer"));
    custom.oninput = () => sessionStorage.setItem(key, custom.value);
    d.append(custom);
  }
  async function answer(body) {
    const live = ctx
      .current()
      ?.inbox.find(
        (i) =>
          i.id === item.id &&
          i.subject === item.subject &&
          i.questionId === item.questionId,
      );
    if (!live) {
      error.textContent = tr("Question changed. Esc to close.");
      return;
    }
    if (
      await submit("inbox/" + item.id + "/answer", {
        questionId: item.questionId,
        ...body,
      })
    ) {
      sessionStorage.removeItem(key);
      d.close();
    } else error.textContent = tr("Response not confirmed");
  }
  if (
    item.subject === "main" ||
    /^(inspection|direction|architect-wait):/.test(item.source)
  )
    actions.append(btn(tr("Decline"), () => answer({ decision: "decline" })));
  if (item.kind === "confirmation")
    actions.append(
      btn(
        tr("Approve"),
        () => answer({ decision: "approve" }),
        null,
        "primary",
      ),
    );
  else {
    function send(mode) {
      const selected = choices.filter((c) => c.checked).map((c) => +c.value);
      if (!!selected.length === !!custom.value.trim()) {
        error.textContent = tr("Choose an option or enter an answer");
        return;
      }
      answer(
        selected.length
          ? { choices: selected, mode }
          : { text: custom.value, mode },
      );
    }
    if (item.replyOptions)
      actions.append(
        btn(tr("Clarify"), () => send("clarify")),
        btn(tr("Supplement"), () => send("supplement")),
      );
    actions.append(btn(tr("Send"), () => send(), null, "primary"));
  }
  d.append(error, actions);
}

export function inbox(ctx, groups) {
  const { state, title, open, submit } = ctx;
  const muted = state.inbox.filter((i) => i.muted);
  return [...groups, muted].flatMap((items, index) => {
    if (index === 3 && !items.length) return [];
    const section = el(
      "article",
      "group",
      heading(
        [tr("Needs you"), tr("Unread"), tr("Running"), tr("Ignored")][index] +
          " · " +
          items.length,
      ),
    );
    if (!items.length)
      section.append(
        small(
          [
            tr("No pending items"),
            tr("No unread replies"),
            tr("No active work"),
          ][index],
        ),
      );
    for (const item of items) {
      const warning = index === 2 ? quietReview(item) : undefined;
      const view = () => open(item.subject, warning?.id ?? item.id);
      const primary = btn(
        title(item.subject),
        item.questionId && !item.requiresResolution
          ? () => decision(item, ctx)
          : view,
        null,
        "summary",
      );
      primary.append(
        small(item.text),
        small(date(item.at || item.started, true)),
      );
      const actions = row();
      if (warning) {
        primary.append(small(tr("Quiet") + " · " + warning.text));
        actions.append(
          btn(tr("Dismiss reminder"), () =>
            submit("inbox/" + warning.id + "/read", {}),
          ),
        );
      } else if (index !== 2) {
        if (!item.needs)
          actions.append(
            btn(tr("Mark read"), () =>
              submit("inbox/" + item.id + "/read", {}),
            ),
          );
        else if (item.questionId) {
          actions.append(btn(tr("Open"), view));
          const action = item.muted ? "restore" : "ignore";
          if (state.features.inbox.includes(action))
            actions.append(
              btn(item.muted ? tr("Restore") : tr("Ignore"), () =>
                submit("inbox/" + item.id + "/" + action, {
                  questionId: item.questionId,
                }),
              ),
            );
        }
      }
      section.append(el("section", "item", primary, actions));
    }
    return [section];
  });
}

function workerSummary(run, { total, notes }) {
  const node = el(
    "div",
    "worker-counts",
    el("b", "", total),
    ...notes.map(line),
  );
  node.dataset.workers = run.id;
  return node;
}

function actionButton(action, submit) {
  const { label, input, request } = action;
  return btn(
    label,
    () => {
      if (!input) {
        if (confirm(action.confirm)) void submit(request.path, request.body);
        return;
      }
      const text = el("textarea", "question");
      text.setAttribute("aria-label", label);
      text.maxLength = input.limit;
      const d = dialog(
        input.title,
        small(input.hint),
        text,
        btn(tr("Send"), async () => {
          const message = withText(action, text.value);
          if (message && (await submit(message.path, message.body))) d.close();
        }),
      );
      text.focus();
    },
    null,
    action.danger ? "danger" : "",
  );
}

export { refreshLive as refreshSubagents };

export function inspectActivity(run, ctx) {
  const view = details(ctx.current(), run);
  if (view.notice) {
    dialog(view.title, small(view.notice));
    return;
  }
  const d = dialog(
    view.title,
    el("h2", "", view.agent + " · ", el("span", "attempt-status", view.status)),
    el("p", "question", view.text),
    small(view.category),
    small(view.command),
    liveInfo(run, view.live),
    subagents(run, view.children),
    ...view.facts.map(line),
  );
  if (view.evidence)
    d.append(
      heading(view.evidence.label),
      el("p", "question", view.evidence.text),
    );
  if (view.result) d.append(markdown(view.result));
  followActivity(d, run, ctx);
}

export function activity(run, ctx, compact = false) {
  const { submit } = ctx;
  const view = card(ctx.state, run, compact);
  const workers = view.workers && workerSummary(run, view.workers);
  const head = activityHead(view.head, () => inspectActivity(run, ctx));
  const live = liveInfo(run, view.live, compact);
  const lines = view.lines.map(line);
  if (compact) return el("article", "job brief", head, live, ...lines, workers);
  const section = el(
    "article",
    "job",
    head,
    workers,
    live,
    subagents(run, view.children),
    ...view.facts.map(line),
  );
  const { job, preview, action } = view;
  if (job) {
    section.dataset.job = run.id;
    section.append(
      row(el("b", "", job.name), small(job.category)),
      el("p", "job-goal", job.goal),
      small(job.state),
      ...job.facts.map(line),
    );
    if (job.actions.length)
      section.append(row(...job.actions.map((a) => actionButton(a, submit))));
  }
  for (const [i, { key, text, after }] of view.lines.entries()) {
    const node = key === "wait" ? el("p", "", text) : lines[i];
    if (after) {
      node.dataset.after = String(after);
      node.hidden = after > Date.now();
    }
    section.append(node);
  }
  if (preview) section.append(small(preview.label), markdown(preview.text));
  if (action) section.append(actionButton(action, submit));
  return section;
}

function quotaPercent(ratio) {
  const pct = ratio * 100;
  if (pct > 0 && pct < 0.01) return "<" + number(0.01);
  if (pct > 99.99 && pct < 100) return ">" + number(99.99);
  return number(Math.round(pct * 100) / 100);
}

export function usage(ctx, quota, pending, refresh) {
  const panels = [];
  function card(title, target, q) {
    const busy =
      pending === "all" ||
      pending === target ||
      (pending === "poll=1" && target.startsWith("architect="));
    const b = btn(
      busy
        ? tr("Refreshing")
        : q.checkedAt
          ? tr("Updated") + " " + date(q.checkedAt)
          : tr("Refresh"),
      () => refresh(target),
      "refresh",
    );
    b.disabled = !!pending;
    const head = heading(title);
    if (target.startsWith("architect="))
      head.prepend(agentIcon(target.slice("architect=".length)));
    const node = el("article", "quota", row(head, b));
    panels.push(node);
    return node;
  }
  function meter(node, label, left, total, note) {
    const ratio =
      Number.isFinite(left) && total > 0
        ? Math.max(0, Math.min(1, left / total))
        : null;
    const display =
      ratio === null
        ? tr("unavailable")
        : quotaPercent(ratio) + "% " + tr("left");
    node.append(
      el(
        "div",
        "row meter",
        el("span", "", label),
        note && small(note),
        el("b", "", display),
      ),
    );
    if (ratio !== null) {
      const p = el("progress", "");
      p.value = ratio;
      p.max = 1;
      if (ratio <= 0.2) p.className = "low";
      p.setAttribute("aria-label", label);
      node.append(p);
    }
  }
  const all = btn(
    pending === "all" ? tr("Refreshing") : tr("Refresh all"),
    () => refresh("all"),
    "refresh",
  );
  all.disabled = !!pending;
  panels.push(row(heading(tr("Architects")), all));
  for (const { adapter } of ctx.state.profiles) {
    const value = quota[adapter] || {};
    for (const q of value.groups?.length ? value.groups : [value]) {
      const node = card(
        agentName(adapter) + (q.name ? " · " + q.name : ""),
        "architect=" + adapter,
        q,
      );
      const periods = (q.windows || []).filter(
        (w) => !w.cached || !w.resetsAt || w.resetsAt * 1000 > Date.now(),
      );
      const expired = (w) => w.resetsAt && w.resetsAt * 1000 <= Date.now();
      const windows = periods.filter((w) => !expired(w));
      const stale = !q.checkedAt || Date.now() - q.checkedAt > 60000;
      node.append(
        small(
          periods.some(expired)
            ? tr("reset · refresh")
            : q.pendingConfirmation
              ? tr("confirming")
              : stale && windows.length
                ? tr("cached")
                : ["available", "exhausted"].includes(q.state)
                  ? tr(q.state)
                  : tr("no current data"),
        ),
      );
      for (const w of windows)
        meter(
          node,
          (period(w.minutes) || "—") +
            (w.cached ||
            (w.observedAt && !stale && Date.now() - w.observedAt >= 60000)
              ? tr(" (cached)")
              : ""),
          Number.isFinite(w.usedPercent)
            ? 100 - w.usedPercent
            : w.limited === true
              ? 0
              : null,
          100,
          w.resetsAt ? tr("Reset") + " " + date(w.resetsAt * 1000, true) : "",
        );
      if (q.usageCredits)
        node.append(row(tr("Usage credits"), small(tr(q.usageCredits.state))));
      for (const c of q.creditLimits || [])
        node.append(
          row(
            c.model,
            small(
              tr("usage credits required") +
                " " +
                date(c.resetsAt * 1000, true),
            ),
          ),
        );
    }
  }
  if (quota.executorAccounts?.length)
    panels.push(heading(tr("Executor accounts")));
  for (const q of quota.executorAccounts || []) {
    const node = card(q.id, "account=" + q.id, q);
    node.append(small(q.billing), q.failed ? small(tr("Refresh failed")) : "");
    for (const item of [...(q.budgets || []), ...(q.items || [])]) {
      const left = remaining(item),
        total = item.total ?? item.allowance;
      const label = item.name || item.id || tr("Budget");
      if (item.unlimited || item.reason === "unlimited")
        node.append(row(label, small(tr("Unlimited"))));
      else if (Number.isFinite(left) && total > 0)
        meter(
          node,
          label,
          left,
          total,
          number(left) + " / " + number(total) + " " + (item.unit || ""),
        );
      else
        node.append(
          row(
            label,
            small(
              Number.isFinite(left)
                ? number(left) + " " + (item.unit || "")
                : tr("unavailable"),
            ),
          ),
        );
      if (item.used != null || item.spent != null)
        node.append(row(tr("used"), number(item.used ?? item.spent)));
      if (item.emergencyRemaining > 0)
        node.append(
          row(tr("Emergency up to"), number(item.emergencyRemaining)),
        );
      if (item.reserved) node.append(row(tr("held"), number(item.reserved)));
      if (item.resetsAt)
        node.append(row(tr("Reset"), date(item.resetsAt * 1000, true)));
      if (item.expiresAt)
        node.append(row(tr("Expires"), date(item.expiresAt * 1000, true)));
    }
  }
  if (quota.executorPlatforms?.length) {
    const node = card(tr("Executor platforms"), "platforms=1", {});
    for (const p of quota.executorPlatforms) {
      const count = ctx.state.runs.filter(
        (r) =>
          r.parent &&
          r.status === "running" &&
          r.executorTarget?.platform === p.id,
      ).length;
      node.append(
        row(
          p.id,
          small(tr(p.blocked || p.phase || "unknown")),
          count ? small(tr("Running") + " " + count) : "",
        ),
      );
      for (const m of p.models || [])
        if (m.blocked || m.phase !== "healthy")
          node.append(row(m.id, small(tr(m.blocked || m.phase || "unknown"))));
    }
  }
  return panels;
}
