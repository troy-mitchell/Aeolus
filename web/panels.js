import {
  el,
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
import { duration, remaining, timeRows, jobAction } from "./model.js";

function checks(api) {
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
      summary.textContent = tr("Checks unavailable");
      body.replaceChildren(small("aeolus doctor"));
    });
  return card;
}

export function settings({ state, api, preferences, redraw, logout }) {
  const change = (key) => (value) => {
    localStorage.setItem("aeolus." + key, value);
    redraw();
  };
  const about = el("article", "", heading("Aeolus"));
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
    })
    .catch(() => about.append(tr("Offline")));
  return [
    heading(tr("Preferences")),
    el(
      "article",
      "",
      row(
        tr("Appearance"),
        select(
          tr("Appearance"),
          [
            ["system", tr("System")],
            ["light", tr("Light")],
            ["dark", tr("Dark")],
          ],
          preferences.theme,
          change("theme"),
        ),
      ),
      row(
        tr("Language"),
        select(
          tr("Language"),
          [
            ["default", tr("Daemon default")],
            ["en", "English"],
            ["zh-CN", "简体中文"],
          ],
          preferences.language,
          change("language"),
        ),
      ),
    ),
    ...(state?.features?.environment?.includes("checks")
      ? [heading(tr("Environment")), checks(api)]
      : []),
    heading(tr("About")),
    about,
    ...(logout ? [btn(tr("Sign out"), logout)] : []),
  ];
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
  const d = dialog(
    item.kind === "confirmation" ? tr("Confirm") : tr("Question"),
    prompt,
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
    custom.placeholder = tr("Answer");
    custom.oninput = () => sessionStorage.setItem(key, custom.value);
    d.append(custom);
  }
  async function answer(body) {
    const live = ctx
      .current()
      .inbox.find((i) => i.id === item.id && i.questionId === item.questionId);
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
      const view = () => open(item.subject, item.id);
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
      if (index !== 2) {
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
function serialLabel(reason) {
  switch (reason) {
    case "single_outcome":
      return tr("One outcome");
    case "dependency":
      return tr("Prerequisite required");
    case "shared_state":
      return tr("Shared writes");
    case "isolation_unavailable":
      return tr("Isolation unavailable");
    case "user_requested":
      return tr("Requested by user");
    case "revision":
      return tr("Focused revision");
  }
}

function workerSummary(run) {
  const p = run.parallel;
  if (!p?.limits) return;
  const { global, project } = p.limits;
  const node = el("div", "worker-counts");
  node.dataset.workers = run.id;
  node.append(
    el(
      "b",
      "",
      tr("Workers") +
        " " +
        number(p.running) +
        "/" +
        number(Math.min(global, project)),
    ),
  );
  for (const [key, label] of [
    ["peak", tr("Peak")],
    ["queued", tr("Queued")],
    ["quota", tr("Waiting for quota")],
    ["uncertain", tr("Uncertain")],
    ["reviews", tr("Awaiting review")],
  ]) {
    if (p[key]) node.append(small(label + " " + number(p[key])));
  }
  if (p.consecutiveSerial) {
    const reason = serialLabel(p.serialReason);
    node.append(
      small(
        tr("Serial") +
          " ×" +
          number(p.consecutiveSerial) +
          (reason ? " · " + reason : ""),
      ),
    );
  }
  return node;
}

function jobLabels(run) {
  const wait = {
    dependencies: tr("Waiting for prerequisites"),
    resources: tr("Waiting for shared resource"),
    capacity: tr("Waiting for worker slot"),
    account: tr("Waiting for account slot"),
    review: tr("Waiting for review"),
    workspace: tr("Waiting for workspace"),
  };
  const review = {
    pending: tr("Awaiting review"),
    reviewing: tr("Reviewing"),
    accepted: tr("Accepted"),
    revised: tr("Revision requested"),
    rejected: tr("Not accepted"),
  };
  const isolation = {
    creating: tr("Creating worktree"),
    ready: tr("Isolated worktree"),
    retained: tr("Worktree retained"),
    transferred: tr("Transferred to revision"),
    releasing: tr("Removing worktree"),
    released: tr("Worktree removed"),
  };
  return [
    run.member.verificationOnly && tr("Verification only"),
    wait[run.member.blocked],
    review[run.member.review],
    isolation[run.isolation?.state],
  ].filter(Boolean);
}

function jobInfo(section, run, ctx) {
  const { state, submit } = ctx;
  const member = run.member;
  section.dataset.job = run.id;
  section.append(
    row(el("b", "", member.name), small(run.category)),
    el("p", "job-goal", run.text),
    small(jobLabels(run).join(" · ")),
  );
  if (run.dependencies?.length)
    section.append(
      row(
        tr("Depends on"),
        small(
          run.dependencies
            .map((j) => (j.accepted ? "✓ " : "") + (j.name || j.id.slice(0, 8)))
            .join(", "),
        ),
      ),
    );
  if (member.replaces)
    section.append(row(tr("Revision of"), small(member.replaces.slice(0, 8))));
  if (member.resources?.length)
    section.append(
      row(tr("Exclusive resources"), small(member.resources.join(", "))),
    );
  for (const { resource, name, job } of run.resourceHolders || [])
    section.append(
      row(
        tr("Blocked by"),
        small([resource, name, job.slice(0, 8)].filter(Boolean).join(" · ")),
      ),
    );
  const actions = row();
  for (const action of ["amend", "redirect", "cancel"]) {
    const request = jobAction(state, run, action);
    if (!request) continue;
    const label =
      action === "cancel"
        ? tr("Cancel job")
        : action === "amend"
          ? tr("Amend job")
          : tr("Redirect job");
    actions.append(
      btn(
        label,
        () => {
          if (action === "cancel") {
            if (confirm(label + " · " + member.name + "?"))
              void submit(...request);
            return;
          }
          const text = el("textarea", "question");
          text.setAttribute("aria-label", label);
          text.maxLength = action === "amend" ? 2000 : 8000;
          const d = dialog(
            label + " · " + member.name,
            small(
              action === "amend"
                ? tr("Add instructions before this job starts.")
                : tr("The architect may stop this job."),
            ),
            text,
            btn(tr("Send"), async () => {
              if (!text.value.trim()) return;
              const [path, body] = request;
              if (await submit(path, { ...body, text: text.value.trim() }))
                d.close();
            }),
          );
          text.focus();
        },
        null,
        action === "cancel" ? "danger" : "",
      ),
    );
  }
  if (actions.childElementCount) section.append(actions);
}
function clientRetry(run) {
  const at = run?.nativeQuotaRetryAt;
  if (
    Number.isSafeInteger(at) &&
    at > Date.now() &&
    at <= 8640000000000000 &&
    run.status === "running" &&
    run.attempt &&
    !run.parent &&
    !run.cancel &&
    run.ended == null
  )
    return at;
}

function retryLine(run) {
  const at = clientRetry(run);
  if (at)
    return el(
      "div",
      "row native-retry",
      tr("Client retry at"),
      small(date(at, true)),
    );
}

export function status(run) {
  if (run.status === "failed" && run.interruption) return tr("Interrupted");
  if (run.cancel && ["running", "delegated"].includes(run.status))
    return tr("Cancelling");
  if (run.directing) return tr("Architect deciding");
  if (clientRetry(run)) return tr("Client quota wait");
  if (run.status === "queued") {
    if (run.blockedReason === "session") return tr("Waiting for session");
    if (run.blockedReason === "uncertain")
      return tr("Waiting for worker recovery");
    if (run.blockedBy?.length) return tr("Waiting for workspace");
  }
  if (run.status === "queued" || run.status === "waiting_quota") {
    if (run.slotWait === "account") return tr("Waiting for account slot");
    if (run.slotWait === "capacity") return tr("Waiting for worker slot");
  }
  if (
    run.status === "running" &&
    run.externalWait?.attempt === run.attempt &&
    run.externalWait
  )
    return tr("Waiting externally");
  if (run.status === "running" && (run.reviewing ?? run.review))
    return tr("Reviewing");
  return (
    {
      queued: tr("Queued"),
      running: tr("Running"),
      delegated: tr("Delegating"),
      waiting: tr("Waiting for reply"),
      waiting_quota: tr("Waiting for quota"),
      uncertain: tr("Needs review"),
      cancelled: tr("Cancelled"),
      failed: tr("Failed"),
      completed: tr("Completed"),
    }[run.status] || run.status
  );
}
function executionInfo(node, run, details = false) {
  const target = run.executorTarget;
  if (target?.modelId) node.append(row(tr("Model"), small(target.modelId)));
  const tier = new Map([
    ["routine", tr("Routine")],
    ["standard", tr("Standard")],
    ["complex", tr("Complex")],
  ]).get(run.complexity);
  if (target?.effort || tier)
    node.append(
      row(
        target?.effort ? tr("Effort") : tr("Task complexity"),
        small([target?.effort, tier].filter(Boolean).join(" · ")),
      ),
    );
  if (run.recoveryOf)
    node.append(row(tr("Follows job"), small(run.recoveryOf.slice(0, 8))));
  const stop = run.interruption;
  if (stop) {
    const reason =
      stop.cause === "output_limit" ? tr("Output limit") : stop.cause;
    node.append(
      row(
        tr("Interrupted"),
        small(
          [reason, stop.unknownEffects && tr("unknown effects")]
            .filter(Boolean)
            .join(" · "),
        ),
      ),
    );
    const action = new Map([
      ["review", tr("Architect review")],
      ["narrow", tr("Smaller checkpoint")],
      ["take_over", tr("Architect takeover")],
    ]).get(stop.recovery?.action);
    const change = new Map([
      ["changed", tr("Workspace changed")],
      ["unchanged", tr("No workspace change")],
      ["unknown", tr("Workspace comparison unavailable")],
    ]).get(stop.recovery?.change);
    if (action)
      node.append(small([action, change].filter(Boolean).join(" · ")));
  }
  if (!details) return;
  const a = run.activity,
    t = a?.timing;
  if (!t) return;
  const count = (label, value) => {
    if (Number.isSafeInteger(value) && value >= 0)
      node.append(row(label, small(number(value) + " " + tr("tokens"))));
  };
  if (a.gap) node.append(small(tr("Activity incomplete · gap recorded")));
  count(tr("Context"), t.tokens?.context);
  count(tr("Cache read"), t.tokens?.cacheRead);
  count(tr("Output"), t.tokens?.output);
  count(tr("Reasoning used"), t.tokens?.reasoning);
  if (!a.gap) {
    count(tr("Last response output"), t.lastUsage?.output);
    count(tr("Last response reasoning"), t.lastUsage?.reasoning);
  }
}

// A native helper belongs to the current architect attempt. It has no
// executor identity, independent usage charge or job controls.
function subagents(run) {
  if (run.parent || (!run.activity?.subagents && run.status !== "running"))
    return;
  const list = el("section", "subagents");
  list.dataset.nativeRun = run.id;
  list.dataset.attempt = run.attempt ?? "";
  renderChildren(list, run);
  return list;
}

function renderChildren(list, run) {
  const group = run?.activity?.subagents;
  const children = Array.isArray(group?.items)
    ? group.items
        .slice(0, 64)
        .filter(
          (item) =>
            Number.isInteger(item?.slot) && item.slot >= 1 && item.slot <= 64,
        )
    : [];
  list.replaceChildren();
  list.hidden = !children.length;
  if (list.hidden) return;
  const live = run.status === "running" && run.ended == null;
  const running = children.filter((r) => r.status === "running").length;
  const total =
    number(children.length) +
    (group.truncated || group.items.length > 64 ? "+" : "");
  list.append(
    row(
      el("b", "", tr("Subagents") + " " + total),
      live && small(tr("Running") + " " + number(running)),
    ),
  );
  const roles = new Map([
    ["explore", tr("Explore")],
    ["plan", tr("Plan")],
    ["review", tr("Review")],
    ["worker", tr("Worker")],
    ["general", tr("General")],
  ]);
  const steps = new Map([
    ["read", tr("Reading")],
    ["write", tr("Writing")],
    ["edit", tr("Editing")],
    ["search", tr("Searching")],
    ["command", tr("Running command")],
    ["tool", tr("Running tool")],
    ["reply", tr("Replying")],
    ["wait", tr("Waiting")],
  ]);
  const states = new Map([
    ["completed", tr("Completed")],
    ["failed", tr("Failed")],
    ["stopped", tr("Stopped")],
  ]);
  const count = (n) =>
    Number.isSafeInteger(n) && n >= 0 ? number(n) : undefined;
  for (const child of children) {
    const active = live && child.status === "running";
    const phase = active
      ? (steps.get(child.step) ?? tr("Running"))
      : (states.get(child.status) ?? tr("Unconfirmed"));
    const tokens = (count(child.tokens) ?? "—") + " " + tr("tokens");
    const tools = count(child.tools);
    const role = roles.get(child.role);
    const resumed = child.resumed === true;
    const meta = [
      resumed && tr("Resumed"),
      role,
      tools && tr("Tools") + " " + tools,
    ]
      .filter(Boolean)
      .join(" · ");
    const label = "#" + child.slot;
    const line = el(
      "div",
      "native-child",
      el("b", "", label),
      el(
        "span",
        active ? "current" : child.status === "failed" ? "error" : "",
        resumed ? "↻ " + phase : phase,
      ),
      small(meta),
      small(tokens),
    );
    line.title = [label, phase, meta, tokens].filter(Boolean).join(" · ");
    if (resumed) line.setAttribute("aria-label", line.title);
    list.append(line);
  }
}

// Conversation cards are redrawn on a snapshot. Keep open Activity
// dialogs current too, without moving focus or replaying a history fetch.
export function refreshSubagents(state) {
  const lists = document.querySelectorAll("dialog[open] [data-native-run]");
  if (!lists.length) return;
  const runs = new Map(state.runs.map((r) => [r.id, r]));
  for (const list of lists) {
    const latest = runs.get(list.dataset.nativeRun);
    const run =
      !latest?.parent && (latest?.attempt ?? "") === list.dataset.attempt
        ? latest
        : undefined;
    renderChildren(list, run);
    list.parentElement.querySelector(":scope > .native-retry")?.remove();
    const retry = retryLine(run);
    if (retry) list.before(retry);
    const heading = list.parentElement.querySelector(
      ":scope > h2 .attempt-status",
    );
    if (heading) heading.textContent = run ? status(run) : tr("Unconfirmed");
    const counts = list.parentElement.querySelector(
      ":scope > .row .tool-counts",
    );
    if (counts && run?.activity) counts.textContent = toolCounts(run.activity);
  }
}

function toolCounts(a) {
  return (
    tr("Completed") +
    " " +
    number(a.completed ?? 0) +
    " · " +
    tr("Failed") +
    " " +
    number(a.failed ?? 0)
  );
}

export function activity(run, ctx, compact = false) {
  const { state, api, current, title, submit } = ctx;
  const p = state.subjects.find((s) => s.id === run.subject);
  const a = run.activity || {},
    task = run.parent
      ? run.executor || tr("Executor")
      : run.architect || p?.adapter || tr("Architect");
  const head = btn(task + " · " + status(run), details, "pulse", "activity");
  if (run.started) {
    const clock = small(duration((run.ended || Date.now()) - run.started));
    if (!run.ended) clock.dataset.since = run.started;
    head.append(clock);
  }
  const takeover = {
    finishing:
      tr("Finishing executor jobs") + " " + number(run.parallel?.running ?? 0),
    review: tr("Executor review"),
    pending: tr("Takeover pending"),
    resumed: tr("Architect resumed"),
  }[run.takeover];
  if (takeover) head.append(small(tr("Delegation off") + " · " + takeover));
  if (compact) {
    const card = el("article", "job brief", head);
    if (
      run.status === "running" &&
      run.externalWait &&
      run.externalWait.attempt === run.attempt
    )
      card.append(
        small(
          run.externalWait.reason +
            " · " +
            date(run.externalWait.deadline, true),
        ),
      );
    else if (run.status === "waiting_quota" && run.quotaWait?.checkAt)
      card.append(
        small(
          tr("Next quota check") + " · " + date(run.quotaWait.checkAt, true),
        ),
      );
    else if (run.status === "delegated") card.append(workerSummary(run));
    return card;
  }
  const section = el(
    "article",
    "job",
    head,
    workerSummary(run),
    retryLine(run),
    subagents(run),
  );
  if (run.parent) executionInfo(section, run);
  if (run.group)
    section.append(row(tr("Open jobs"), small(number(run.group.jobs.length))));
  if (run.member) jobInfo(section, run, ctx);
  if (
    a.current &&
    (a.current.tool !== "subagent" || !a.subagents?.items?.length)
  )
    section.append(row(a.current.tool, small(a.current.label)));
  if (
    run.status === "running" &&
    !a.current &&
    a.requestStartedAt &&
    !clientRetry(run)
  ) {
    const elapsed = small(duration(Date.now() - a.requestStartedAt));
    elapsed.dataset.since = a.requestStartedAt;
    section.append(row(tr("Waiting for model"), elapsed));
  }
  for (const { label, ms, since, partial } of timeRows(run)) {
    const clock = small(
      duration(ms + (since ? Math.max(0, Date.now() - since) : 0)),
    );
    if (since) {
      clock.dataset.since = String(since);
      clock.dataset.elapsed = String(ms);
    }
    const line = row(tr(label) + (partial ? tr(" (partial)") : ""), clock);
    if (label === "Beyond idle limit" && !ms && since) {
      line.dataset.after = String(since);
      line.hidden = since > Date.now();
    }
    section.append(line);
  }
  if (a.completed || a.failed)
    section.append(
      row(
        tr("Tool calls"),
        small(
          number(a.completed + a.failed) +
            " · " +
            tr("Failed") +
            " " +
            number(a.failed),
        ),
      ),
    );
  if (a.lastProgressAt)
    section.append(
      row(tr("Last progress"), small(date(a.lastProgressAt, true))),
    );
  if (
    run.externalWait &&
    run.externalWait.attempt === run.attempt &&
    run.status === "running"
  )
    section.append(
      el("p", "", run.externalWait.reason),
      row(tr("Deadline"), small(date(run.externalWait.deadline, true))),
    );
  if (run.blockedBy?.length && !run.member?.blocked)
    section.append(small(tr("Waiting for workspace")));
  if (run.quotaWait?.checkAt)
    section.append(
      row(tr("Next quota check"), small(date(run.quotaWait.checkAt, true))),
    );
  if (run.supervision?.checkAt)
    section.append(
      row(tr("Next check"), small(date(run.supervision.checkAt, true))),
    );
  if (run.supervision?.reason) section.append(small(run.supervision.reason));
  const line = run.interruptTimeline;
  if (
    run.status === "running" &&
    !run.cancel &&
    line?.attempt === run.attempt &&
    line?.preview?.text &&
    line.segments?.at(-1)?.id === line.preview.id
  )
    section.append(small(tr("Reply preview")), markdown(line.preview.text));
  async function details() {
    const d = dialog(
      title(run.subject),
      el("h2", "", task + " · ", el("span", "attempt-status", status(run))),
      el("p", "question", run.text),
      small(run.category),
      small(run.id),
      retryLine(run),
      subagents(run),
    );
    if (run.parent) executionInfo(d, run, true);
    const limits = run.parallel?.limits;
    if (limits) {
      d.append(
        row(
          tr("Limits (global/project/account)"),
          small(
            [limits.global, limits.project, limits.account]
              .map(number)
              .join("/"),
          ),
        ),
      );
    }
    const reason = serialLabel(run.serialReason);
    if (reason) d.append(row(tr("Serial"), small(reason)));
    if (run.member) {
      if (run.isolation)
        d.append(
          small(run.isolation.branch + " · " + run.isolation.base.slice(0, 12)),
        );
      if (run.member.evidence)
        d.append(
          heading(tr("Review evidence")),
          el("p", "question", run.member.evidence),
        );
    }
    if (run.result) d.append(markdown(run.result));
    try {
      const data = await api("runs/" + run.id + "/activity");
      const latest = current().runs.find((r) => r.id === run.id);
      if (
        !latest ||
        latest.attempt !== run.attempt ||
        data.attempt !== run.attempt
      )
        throw Error();
      if (data.summary) {
        d.append(
          row(
            tr("Tool calls"),
            el("small", "tool-counts", toolCounts(data.summary)),
          ),
        );
      }
      const closed = new Set(
        data.tail.flatMap((e) => (e.startedSeq == null ? [] : [e.startedSeq])),
      );
      for (const entry of data.tail) {
        if (entry.kind === "tool.started" && closed.has(entry.seq)) continue;
        d.append(
          row(
            small(date(entry.at)),
            el(
              "span",
              "",
              entry.tool === "subagent"
                ? tr("Subagent")
                : entry.label || entry.tool || entry.kind,
            ),
            small(
              entry.kind === "tool.started"
                ? tr("Started")
                : entry.outcome === "failed"
                  ? tr("Failed")
                  : entry.outcome === "succeeded"
                    ? tr("Completed")
                    : entry.error || entry.outcome,
            ),
          ),
        );
      }
      if (!data.tail.length && !d.querySelector(".subagents"))
        d.append(small(tr("No activity")));
    } catch {
      d.append(small(tr("Activity details unavailable")));
    }
  }
  if (run.status === "uncertain")
    section.append(
      btn(tr("Review interrupted run"), () => {
        if (
          confirm(
            [
              run.result,
              tr("Confirm only after all related processes have stopped."),
              tr("Confirming marks the run failed and releases the workspace."),
            ].join("\n"),
          )
        )
          submit("runs/" + run.id + "/resolve", {
            confirmStopped: true,
            expectedAttempt: run.attempt ?? null,
            expectedIssue: run.issue ?? null,
          });
      }),
    );
  else if (
    !run.parent &&
    !run.cancel &&
    ["running", "waiting", "queued", "waiting_quota", "delegated"].includes(
      run.status,
    )
  )
    section.append(
      btn(
        tr("Cancel run"),
        () => {
          if (confirm(tr("Cancel run") + "?"))
            submit("runs/" + run.id + "/cancel", {
              expectedAttempt: run.attempt ?? null,
              expectedStatus: run.status,
            });
        },
        null,
        "danger",
      ),
    );
  return section;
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
    const node = el("article", "quota", row(heading(title), b));
    panels.push(node);
    return node;
  }
  function meter(node, label, left, total, note) {
    const ratio =
      Number.isFinite(left) && total > 0
        ? Math.max(0, Math.min(1, left / total))
        : null;
    node.append(
      row(
        label,
        small(
          ratio === null
            ? tr("unavailable")
            : number(Math.round(100 * ratio)) + "% " + tr("left"),
        ),
      ),
    );
    if (ratio !== null) {
      const p = el("progress", "");
      p.value = ratio;
      p.max = 1;
      p.setAttribute("aria-label", label);
      node.append(p);
    }
    if (note) node.append(small(note));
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
        adapter + (q.name ? " · " + q.name : ""),
        "architect=" + adapter,
        q,
      );
      const windows = q.windows || [];
      const stale = !q.checkedAt || Date.now() - q.checkedAt > 60000;
      node.append(
        small(
          windows.some((w) => w.resetsAt * 1000 <= Date.now())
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
          w.minutes % 1440 === 0
            ? w.minutes / 1440 + "d"
            : w.minutes % 60 === 0
              ? w.minutes / 60 + "h"
              : w.minutes + "m",
          Number.isFinite(w.usedPercent) ? 100 - w.usedPercent : null,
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
