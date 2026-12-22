// The browser's transport until it moves to the shared connection.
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
