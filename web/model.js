export function merge(previous, response) {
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

export function connection(token, render, offline, logout) {
  let snapshot,
    socket,
    retry,
    busy = false,
    again = false,
    closed = false,
    delay = 500,
    watch;
  async function api(path, body) {
    const headers = { Authorization: "Bearer " + token };
    const request = {
      headers,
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
    return res.json();
  }
  async function update() {
    if (closed) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      const response = await api(
        "snapshot" + (snapshot ? "?since=" + snapshot.revision : ""),
      );
      if (closed) return;
      snapshot = merge(snapshot, response);
      render(snapshot.state);
    } catch (e) {
      if (!closed) {
        offline(e);
        clearTimeout(retry);
        retry = setTimeout(update, 2000);
      }
    } finally {
      busy = false;
      if (again) {
        again = false;
        void update();
      }
    }
  }
  function connect() {
    if (closed) return;
    socket = new WebSocket("ws://" + location.host + "/events");
    const current = socket;
    const arm = () => {
      clearTimeout(watch);
      watch = setTimeout(() => current.close(), 36000);
    };
    arm();
    current.onopen = () => current.send(token);
    current.onmessage = (e) => {
      arm();
      delay = 500;
      if (Number(e.data) !== snapshot?.state.throughSeq) void update();
      else if (snapshot) render(snapshot.state);
    };
    current.onclose = () => {
      clearTimeout(watch);
      if (!closed) {
        offline();
        setTimeout(connect, delay);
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
    socket?.close();
    document.removeEventListener("visibilitychange", resume);
  }
  document.addEventListener("visibilitychange", resume);
  void update();
  connect();
  return { api, update, close };
}
