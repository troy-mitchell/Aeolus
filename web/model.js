export function merge(previous, response) {
  if (!response.base && response.entryTextRefs === 1) {
    const { state, revision } = response;
    // Resolve only one hop within this response. Keep the materialized
    // strings even if a later patch removes or reorders the source rows.
    function restore(rows, fields) {
      return rows.map((row) => {
        let restored = row;
        for (const field of fields) {
          const i = row[field];
          if (typeof i !== "number") continue;
          const text = state.entries[i]?.text;
          if (!Number.isSafeInteger(i) || typeof text !== "string")
            throw Error("Invalid text reference");
          restored = { ...restored, [field]: text };
        }
        return restored;
      });
    }
    return {
      revision,
      state: {
        ...state,
        entries: restore(state.entries, ["text"]),
        runs: restore(state.runs, ["text", "result"]),
        exchanges: restore(state.exchanges, ["text", "answer"]),
      },
    };
  }
  if (!response.base) return response;
  if (response.base !== previous?.revision) throw Error("Stale update");
  const state = { ...previous.state, ...response.state };
  for (const [key, { length, edits }] of Object.entries(response.patch)) {
    const next = state[key].slice(0, length);
    for (const [index, row] of edits) next[index] = row;
    state[key] = next;
  }
  return { revision: response.revision, state };
}

// An update requested during a read must wait for a later read. In particular,
// a POST receipt can arrive while a pre-command snapshot is in flight.
export function coalesce(read) {
  let current, next;
  function update() {
    if (current) {
      next ??= current.then(() => {
        next = undefined;
        return update();
      });
      return next;
    }
    current = read().finally(() => {
      current = undefined;
    });
    return current;
  }
  return update;
}

export function connection(token, render, offline, logout, loading) {
  let snapshot,
    socket,
    retry,
    closed = false,
    delay = 500,
    watch,
    reconnect;
  async function api(path, body) {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    if (path === "snapshot" || path.startsWith("snapshot?"))
      headers["X-Aeolus-Text-Refs"] = "1";
    const request = {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(path.startsWith("quota") ? 70000 : 16000),
    };
    if (body) {
      request.method = "POST";
      headers["Content-Type"] = "application/json";
      request.body = JSON.stringify(body);
    }
    const res = await fetch("/v1/" + path, request);
    if (res.status === 401) {
      if (!closed) {
        close();
        logout();
      }
      throw Error("Invalid access token");
    }
    if (!res.ok) {
      const error = new Error(
        (await res.json().catch(() => null))?.error || res.statusText,
      );
      error.rejected = res.status === 409;
      throw error;
    }
    if (!closed && path === "snapshot") loading?.();
    return res.json();
  }
  const update = coalesce(async () => {
    if (closed) return;
    try {
      const response = await api(
        "snapshot" + (snapshot ? "?since=" + snapshot.revision : ""),
      );
      if (closed) return;
      snapshot = merge(snapshot, response);
      await render(snapshot.state);
      // The initial HTTP read also authenticates the connection. Subscribe
      // after it succeeds and compare the first sequence to cover the gap.
      if (!closed && !socket) connect();
    } catch (e) {
      if (!closed) {
        offline(e);
        clearTimeout(retry);
        if (!closed) retry = setTimeout(update, 2000);
      }
    }
  });
  function connect(resuming = false) {
    if (closed) return;
    const path = token.startsWith("device.") ? "/v1/events" : "/events";
    socket = new WebSocket("ws://" + location.host + path);
    const current = socket;
    const arm = () => {
      clearTimeout(watch);
      watch = setTimeout(() => current.close(), 36000);
    };
    arm();
    if (token) current.onopen = () => current.send(token);
    let initial = true;
    current.onmessage = (e) => {
      if (closed || current !== socket) return;
      arm();
      delay = 500;
      if (
        (initial && resuming) ||
        Number(e.data) !== snapshot?.state.throughSeq
      )
        void update();
      else if (!initial && snapshot) render(snapshot.state);
      initial = false;
    };
    current.onclose = (event) => {
      clearTimeout(watch);
      if (!closed) {
        offline();
        if (event.code === 4001) void update();
        reconnect = setTimeout(() => connect(true), delay);
        delay = Math.min(10000, delay * 2);
      }
    };
  }
  function resume() {
    if (!document.hidden) void update();
  }
  function close() {
    closed = true;
    clearTimeout(watch);
    clearTimeout(retry);
    clearTimeout(reconnect);
    socket?.close();
    document.removeEventListener("visibilitychange", resume);
  }
  document.addEventListener("visibilitychange", resume);
  void update();
  return { api, update, close };
}
export function active(state, id) {
  return state.runs.find(
    (r) =>
      r.subject === id &&
      !r.parent &&
      [
        "queued",
        "running",
        "delegated",
        "waiting_quota",
        "waiting",
        "uncertain",
      ].includes(r.status),
  );
}
export function jobs(state, parent) {
  if (!parent || parent.parent) return [];
  const selected = parent.group?.jobs;
  const byId = new Map(
    state.runs
      .filter((r) => r.subject === parent.subject && r.parent === parent.id)
      .map((r) => [r.id, r]),
  );
  if (selected) return selected.map((id) => byId.get(id)).filter(Boolean);
  const job = byId.get(parent.child);
  return job && (parent.status === "delegated" || job.status === "uncertain")
    ? [job]
    : [];
}
export function jobAction(state, run, action, text) {
  const parent = active(state, run.subject);
  if (
    !run.member ||
    run.cancel ||
    !parent ||
    parent.cancel ||
    parent.id !== run.parent ||
    !parent.group?.jobs.includes(run.id) ||
    !state.features?.jobs?.includes(action) ||
    run.member.review
  )
    return;
  if (
    action === "redirect" &&
    (parent.status === "delegated" ||
      (parent.status === "running" &&
        parent.group.reviewing &&
        parent.group.reviewing === parent.child &&
        parent.group.reviewing !== run.id)) &&
    parent.attempt &&
    run.status === "running" &&
    run.attempt &&
    run.canDirectJob
  )
    return [
      "subjects/" + run.subject + "/send",
      redirectBody(text, parent, run.id, run.attempt),
    ];
  const guard = {
    expectedParent: run.parent,
    expectedStatus: run.status,
    expectedAttempt: run.attempt ?? null,
    expectedRevision: run.member.revision ?? 0,
  };
  if (action === "amend" && run.canAmend && run.status === "queued")
    return ["runs/" + run.id + "/amend", { ...guard, text }];
  if (
    action === "cancel" &&
    ["queued", "running", "waiting_quota"].includes(run.status)
  )
    return ["runs/" + run.id + "/cancel", guard];
}
export function working(state) {
  const blocked = new Set(
    state.runs
      .filter(
        (r) =>
          ["waiting", "uncertain", "waiting_quota"].includes(r.status) ||
          (r.status === "queued" &&
            (r.slotWait || r.member?.blocked || r.blockedBy?.length)),
      )
      .map((r) => r.subject),
  );
  return state.runs.filter(
    (r) =>
      !r.parent &&
      (r.group
        ? r.status === "running" ||
          jobs(state, r).some((j) => j.status === "running") ||
          (r.status === "delegated" && !blocked.has(r.subject))
        : ["running", "delegated"].includes(r.status) &&
          !blocked.has(r.subject)),
  );
}
export function attention(state) {
  const items = state.inbox.filter((i) => !i.muted);
  return [
    items.filter((i) => i.needs),
    items.filter((i) => !i.needs),
    working(state),
  ];
}
function activeArchitect(run) {
  return (
    run?.status === "running" &&
    !run.parent &&
    !run.cancel &&
    run.ended == null &&
    typeof run.attempt === "string" &&
    !!run.attempt
  );
}
export function inputClosed(run) {
  return activeArchitect(run) && run.inputClosed === true;
}
export function waitingForClientExit(run) {
  return (
    inputClosed(run) &&
    (run.canStopAndSend === true ||
      run.stoppingForInput === true ||
      run.endingForInput === true)
  );
}
export function backgroundCommands(run) {
  const count = run?.activity?.backgroundCommands;
  if (
    activeArchitect(run) &&
    !run.activity?.gap &&
    Number.isSafeInteger(count) &&
    count > 0 &&
    count <= 16
  )
    return count;
}
export function quietReview(run) {
  const notice = run?.quietReview;
  if (
    activeArchitect(run) &&
    notice?.attempt === run.attempt &&
    notice.subject === run.subject &&
    typeof notice.id === "string" &&
    typeof notice.text === "string"
  )
    return notice;
}
export function modes(state, run) {
  if (
    !run?.attempt ||
    run.cancel ||
    !(run.status === "running" || run.queueAfterReview)
  )
    return [];
  const allowed = (state.features?.send ?? []).filter(
    (m) =>
      m === "queue" ||
      (m === "interrupt" &&
        ((!run.inputClosed && run.canInterrupt) ||
          (run.status === "delegated" && run.directionTarget?.attempt))),
  );
  if (
    run.status === "running" &&
    run.inputClosed &&
    !run.stoppingForInput &&
    !run.endingForInput &&
    allowed.includes("queue")
  ) {
    // Prefer a proven stop. Ending the turn can also stop unfinished work.
    if (run.canStopAndSend) allowed.unshift("stopAndSend");
    else if (run.canEndAndSend) allowed.unshift("endAndSend");
  }
  return allowed;
}
// Held turns keep their delivery order in the snapshot. Only the first can
// run next when the user ends the current turn without a new message.
export function releasable(state, run) {
  if (
    !inputClosed(run) ||
    run.canEndAndSend !== true ||
    run.stoppingForInput ||
    run.endingForInput ||
    !state.features?.send?.includes("queue")
  )
    return;
  const held = new Set(
    state.inputs.filter((i) => i.status === "held").map((i) => i.id),
  );
  return state.entries.find(
    (e) => e.subject === run.subject && e.run === run.id && held.has(e.inputId),
  )?.inputId;
}
function redirectBody(text, parent, expectedJob, expectedJobAttempt) {
  return {
    text,
    mode: "redirect",
    expectedRun: parent.id,
    expectedAttempt: parent.attempt,
    expectedJob,
    expectedJobAttempt,
  };
}
export function sendBody(text, mode, run) {
  if (!mode) return { text };
  const bound = {
    text,
    mode,
    expectedRun: run.id,
    expectedAttempt: run.attempt,
  };
  if (mode === "interrupt" && run.status === "delegated")
    return redirectBody(
      text,
      run,
      run.directionTarget.job,
      run.directionTarget.attempt,
    );
  return bound;
}
function segments(run) {
  const line = run?.interruptTimeline;
  return !run?.parent &&
    run?.attempt &&
    line?.attempt === run.attempt &&
    Array.isArray(line.segments)
    ? line.segments
    : [];
}
export function command(run) {
  const current = segments(run).at(-1);
  if (!Number.isSafeInteger(current?.started)) return run;
  const line = run.interruptTimeline;
  const answered =
    line.preview && line.preview.id === current.id
      ? line.preview.at
      : line.answeredAt;
  return {
    id: current.id || run.id,
    started: current.started,
    ended: answered ?? run.ended,
  };
}
function previous(run, index) {
  const parts = segments(run);
  const before = index === 0 ? run : parts[index - 1],
    after = parts[index];
  if (
    !before?.id ||
    !after ||
    !Number.isSafeInteger(before.started) ||
    !Number.isSafeInteger(after.started)
  )
    return;
  return {
    id: "previous:" + run.id + ":" + before.id,
    previous: {
      actor: run.architect,
      id: before.id,
      superseded: after.superseded === true,
      elapsed: Math.max(0, after.started - before.started),
    },
  };
}
function progressRow(run) {
  const current = command(run);
  return {
    id: "progress:" + run.id + (current === run ? "" : ":" + current.id),
    progress: run,
  };
}
// A turn refers to the same snapshot's entries. Keep IDs on the original
// rows so opening a reply and acknowledging it never depend on its title.
function consoleMessages(state, toggles) {
  const prompts = new Map(),
    originals = new Map();
  for (const e of state.entries) {
    if (e.subject !== "main") {
      if (e.id) originals.set(e.id, e);
    } else if (e.role === "You" && e.run && !prompts.has(e.run))
      prompts.set(e.run, e);
  }
  const rows = [];
  for (const turn of state.timeline) {
    const x = state.exchanges[turn.exchange],
      target = state.entries[turn.target],
      run = state.runs[turn.run];
    const key = x
      ? "exchange:" + x.id
      : target?.id
        ? "entry:" + target.id
        : null;
    const folded = !!key && (!x && !!target) !== toggles.has(key);
    const group = { turn: key, folded };
    const project = target?.subject ?? x?.subject;
    if (x) {
      const prompt = prompts.get(x.id);
      rows.push({
        ...prompt,
        ...group,
        first: true,
        id: prompt?.id ?? x.id,
        role: "You",
        text: x.text,
        inputId: x.inputId,
        stage: ["failed", "interrupted"].includes(x.kind) ? x.kind : x.status,
        link: project,
        source: target?.id,
      });
      if (!turn.entries.length && x.answer && !x.inputId)
        rows.push({
          ...group,
          id: "answer:" + x.id,
          role: "Console",
          text: x.answer,
          link: project,
          source: target?.id,
        });
    }
    for (const i of turn.entries) {
      const e = state.entries[i];
      if (!e) continue;
      const original = originals.get(e.id);
      const match =
        original &&
        original.run === e.run &&
        original.text === e.text &&
        (!project || project === original.subject);
      const source = match ? original : target;
      rows.push({
        ...e,
        ...group,
        first: !x && i === turn.target,
        link: source?.subject ?? project,
        source: source?.id,
        mirror: e.subject === "main" && !!match,
      });
    }
    if (turn.previous) {
      const old = previous(
        state.runs[turn.previous.run],
        turn.previous.segment,
      );
      if (old) rows.push({ ...group, ...old });
    }
    if (run && !run.parent) rows.push({ ...group, ...progressRow(run) });
  }
  return rows;
}
export function readable(state, e, notice) {
  if (
    !e?.run ||
    e.folded ||
    e.pendingAnswer ||
    typeof e.text !== "string" ||
    !notice ||
    notice.needs ||
    notice.muted ||
    notice.kind !== "unread" ||
    !notice.id ||
    notice.id !== e.id
  )
    return false;
  if (notice.subject === "main")
    return (
      e.subject === "main" &&
      notice.source === e.run &&
      state.exchanges.some(
        (x) =>
          x.id === e.run &&
          x.kind === "direct" &&
          x.status === "done" &&
          x.answer === e.text,
      )
    );
  return (
    (notice.source === e.run || notice.source === e.id) &&
    (e.subject === notice.subject || (e.mirror && e.link === notice.subject))
  );
}
function projectMessages(state, id, entries) {
  if (!state.runs) return entries;
  const live = active(state, id);
  const runs = new Map(
    state.runs
      .filter((r) => r.subject === id && (r === live || segments(r).length))
      .map((r) => [r.id, r]),
  );
  if (!runs.size) return entries;
  const rows = [],
    queued = [],
    held = new Set(
      (state.inputs ?? []).filter((i) => i.status === "held").map((i) => i.id),
    );
  let placed = false;
  for (const entry of entries) {
    const run = runs.get(entry.run);
    if (live && run === live && held.has(entry.inputId)) {
      queued.push(entry);
      continue;
    }
    const parts = segments(run);
    const index =
      entry.role === "You" && entry.inputId
        ? parts.findIndex((s) => s.id === entry.inputId)
        : -1;
    if (index >= 0) {
      const old = previous(run, index);
      if (old) rows.push(old);
    }
    rows.push(entry);
    if (index >= 0 && index === parts.length - 1 && (run !== live || !placed)) {
      rows.push(progressRow(run));
      if (run === live) placed = true;
    }
  }
  if (live && !placed) rows.push(progressRow(live));
  return rows.concat(queued);
}
export function messages(state, id, toggles = new Set()) {
  if (id === "main" && Array.isArray(state.timeline))
    return consoleMessages(state, toggles);
  const entries = state.entries.filter((e) => e.subject === id);
  if (id !== "main") return projectMessages(state, id, entries);
  const byId = new Map(
    state.exchanges.map((x) => [x.id, { x, replies: [], after: [] }]),
  );
  const head = [];
  let after = head;
  for (const entry of entries) {
    const group = byId.get(entry.run);
    if (!group) after.push(entry);
    else if (entry.role === "You") {
      group.prompt = entry;
      after = group.after;
    } else group.replies.push(entry);
  }
  return head.concat(
    [...byId.values()].flatMap(({ x, prompt, replies, after }) => [
      {
        ...prompt,
        id: prompt?.id ?? x.id,
        role: "You",
        text: x.text,
        inputId: x.inputId,
        stage: x.status,
      },
      ...(replies.length
        ? replies
        : x.answer
          ? [{ role: "Console", text: x.answer }]
          : []
      ).map((e) => ({ ...e, link: x.subject })),
      ...after,
    ]),
  );
}
export function duration(ms) {
  let s = Math.max(0, Math.floor(ms / 1000));
  return [
    [86400, "d"],
    [3600, "h"],
    [60, "m"],
    [1, "s"],
  ]
    .map(([unit, label]) => {
      const n = Math.floor(s / unit);
      s %= unit;
      return n || unit === 1 ? n + label : "";
    })
    .filter(Boolean)
    .join(" ");
}
export function remaining(item) {
  if (
    item.type === "subscription" &&
    ["USD", "CNY"].includes(item.unit) &&
    item.total > 0 &&
    item.remaining >= 0 &&
    item.remaining < 0.005
  )
    return 0;
  return item.remaining;
}

export function timeRows(run) {
  const rows = [],
    a = run.activity,
    t = a?.timing,
    live = run.status === "running" && !run.ended;
  if (t) {
    const since = live && !a.gap ? a.lastActivityAt : undefined;
    rows.push(
      {
        label: "Model time",
        ms: t.modelMs,
        partial: a.gap,
        since: !a.current && a.requestStartedAt ? since : undefined,
      },
      {
        label: "Tool time",
        ms: t.toolMs,
        partial: a.gap,
        since: a.current ? since : undefined,
      },
    );
  }
  const q =
    run.status === "waiting_quota" && !run.quotaWait?.selector
      ? run.quotaWait?.since
      : undefined;
  if (q || run.quotaWaitMs)
    rows.push({ label: "Quota wait", ms: run.quotaWaitMs || 0, since: q });
  const s = run.supervision;
  if (s?.attempt && s.attempt === run.attempt && s.quietThreshold) {
    const ms =
      (s.excessMs || 0) +
      (run.ended ? Math.max(0, run.ended - s.quietThreshold) : 0);
    if (live || ms)
      rows.push({
        label: "Beyond idle limit",
        ms,
        since: live ? s.quietThreshold : undefined,
      });
  }
  return rows;
}
// Keep direct inbox targets separate from the set of executing subjects.
// A waiting turn is reachable even if its notice was muted.
export function workspaceGroups(state) {
  const [needs, unread, running] = attention(state);
  const busy = new Set(running.map((r) => r.subject));
  const pending = new Set(needs.map((i) => i.subject));
  const waiting = new Map();
  for (const r of state.runs) {
    if (
      r.parent ||
      busy.has(r.subject) ||
      ![
        "waiting",
        "waiting_quota",
        "uncertain",
        "queued",
        "delegated",
      ].includes(r.status)
    )
      continue;
    waiting.set(r.subject, r);
  }
  const inbox = [...needs, ...unread];
  const linked = new Set(inbox.map((i) => i.subject));
  const idle = state.subjects
    .filter((s) => !busy.has(s.id) && !waiting.has(s.id) && !linked.has(s.id))
    .reverse();
  return {
    inbox,
    needs,
    unread,
    running: [...running].reverse(),
    waiting: [...waiting.values()]
      .filter((r) => !pending.has(r.subject))
      .reverse(),
    idle,
  };
}
