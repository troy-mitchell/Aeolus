import { coalesce, merge } from "./snapshot.js";

/** @typedef {import("./snapshot.js").Snapshot} Snapshot */
/** @typedef {import("./snapshot.js").State} State */
/** @typedef {import("./commands.js").Receipt} Receipt */

/**
 * Why a request failed. Only "rejected" is the daemon's answer to a command.
 * After any other kind a write must keep its request ID.
 * @typedef {"unreachable" | "timeout" | "token" | "refused" | "unexpected" | "rejected"} Kind
 */
export class ConnectionError extends Error {
  /** @param {Kind} kind @param {string} [message] @param {number} [status] */
  constructor(kind, message = kind, status) {
    super(message);
    this.name = "ConnectionError";
    this.kind = kind;
    // Only an answer has one. 404 means that this daemon does not offer what
    // was asked for.
    this.status = status;
    // The daemon refused this command. Anything else leaves a write in doubt.
    this.rejected = kind === "rejected";
  }
}

/**
 * @typedef {object} Socket
 * @property {((event: any) => void) | null} onopen
 * @property {((event: any) => void) | null} onmessage
 * @property {((event: any) => void) | null} onclose
 * @property {(data: string) => void} send
 * @property {() => void} close
 *
 * The caller supplies every platform API. `visibility` receives two callbacks
 * and returns a function that stops both. A client that loses its stream in
 * the background reports `visible`: false closes the stream, true reads and
 * then resumes it. A client that keeps the stream calls `refresh` on return
 * to read once.
 * @typedef {object} Platform
 * @property {string} origin The listener's own origin, http://host:port.
 * @property {(url: string, init: any) => Promise<{ status: number, text(): Promise<string> }>} fetch
 * @property {new (url: string, protocols: string[], options: { headers: Record<string, string> }) => Socket} WebSocket
 * @property {new () => { signal: any, abort(): void }} AbortController
 * @property {{ setTimeout(run: () => void, ms: number): any, clearTimeout(id: any): void }} timers
 * @property {(visible: (visible: boolean) => void, refresh: () => void) => () => void} visibility
 *
 * @typedef {object} Handlers
 * @property {(state: State, receipts?: Record<string, Receipt>) => unknown} render
 * Also called on a heartbeat with the same state. The state has the message of
 * each of the `receipts`, which answer `requests`. Without any the daemon does
 * not know those commands so far. An older daemon leaves them out.
 * @property {() => string[]} [requests] The IDs of the commands that nobody
 * has confirmed. Every snapshot is asked about them.
 * @property {(error?: ConnectionError) => void} offline The connection keeps retrying until close().
 * @property {() => void} logout The daemon refused the token. The connection is closed.
 * @property {() => void} [loading] The daemon accepted the token and is sending the first snapshot.
 */

/** @param {unknown} error */
function asConnectionError(error) {
  return error instanceof ConnectionError
    ? error
    : new ConnectionError("unexpected", String(error));
}

/**
 * Read the snapshot, then follow the event socket. A socket message carries
 * only a sequence number, so every change arrives through a snapshot read.
 * @param {Platform} platform
 * @param {string} token
 * @param {Handlers} handlers
 */
export function connection(
  platform,
  token,
  { render, offline, logout, loading, requests },
) {
  const { origin, timers } = platform;
  /** @type {Snapshot | undefined} */
  let snapshot;
  /** @type {Socket | undefined} */
  let socket;
  /** @type {{ abort(): void } | undefined} */
  let reading;
  /** @type {any} */
  let retry;
  /** @type {any} */
  let reconnect;
  /** @type {any} */
  let watch;
  /** What the last read asked about. @type {string[]} */
  let asked = [];
  let closed = false,
    hidden = false,
    pauses = 0,
    delay = 500;

  /**
   * @param {string} path Below /v1/
   * @param {object} [body] Sends a POST
   */
  async function api(path, body) {
    const read = path === "snapshot" || path.startsWith("snapshot?");
    /** @type {Record<string, string>} */
    const headers = {};
    if (token) headers.Authorization = "Bearer " + token;
    if (read) {
      headers["X-Aeolus-Text-Refs"] = "1";
      asked = [...(requests?.() ?? [])];
      if (asked.length) headers["X-Aeolus-Requests"] = asked.join();
    }
    if (body) {
      headers["Content-Type"] = "application/json";
      // A browser sets this itself and ignores ours. Native clients send none.
      headers.Origin = origin;
    }
    const abort = new platform.AbortController();
    if (read) reading = abort;
    let expired = false;
    const timer = timers.setTimeout(
      () => {
        expired = true;
        abort.abort();
      },
      path.startsWith("quota") ? 70000 : 16000,
    );
    let status, text;
    try {
      const res = await platform.fetch(origin + "/v1/" + path, {
        method: body ? "POST" : "GET",
        headers,
        body: body && JSON.stringify(body),
        // Never follow a redirect with the token. A manual one is reported
        // with its own status, or 0 in a browser, unlike an indistinct
        // network error.
        redirect: "manual",
        signal: abort.signal,
      });
      status = res.status;
      if (status === 200 && path === "snapshot" && !closed) loading?.();
      // A refused token ends the connection whatever the body says.
      text = status === 401 ? "" : await res.text();
    } catch (e) {
      throw new ConnectionError(expired ? "timeout" : "unreachable", String(e));
    } finally {
      timers.clearTimeout(timer);
      if (reading === abort) reading = undefined;
    }
    if (status === 401) {
      if (!closed) {
        close();
        logout();
      }
      throw new ConnectionError("token");
    }
    if (status === 403) throw new ConnectionError("refused");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ConnectionError("unexpected", "HTTP " + status, status);
    }
    if (status < 200 || status > 299)
      throw new ConnectionError(
        status === 409 ? "rejected" : "unexpected",
        typeof data?.error === "string" ? data.error : "HTTP " + status,
        status,
      );
    return data;
  }

  const update = coalesce(async () => {
    if (closed || hidden) return;
    const started = pauses;
    try {
      let response;
      // A command that left during the read can be in that state already, and
      // nobody asked about it. Ask before anyone sees it twice.
      do {
        response = await api(
          "snapshot" + (snapshot ? "?since=" + snapshot.revision : ""),
        );
        if (closed) return;
        if (typeof response?.revision !== "string" || !response.state)
          throw new ConnectionError("unexpected", "Not a snapshot");
        snapshot = merge(snapshot, response);
      } while (requests?.().some((id) => !asked.includes(id)));
      await render(snapshot.state, response.receipts);
      // The initial HTTP read also authenticates the connection. Subscribe
      // after it succeeds and compare the first sequence to cover the gap.
      if (!closed && !hidden && !socket) connect();
    } catch (e) {
      // Leaving the foreground aborted this read. Coming back starts another.
      if (closed || started !== pauses) return;
      offline(asConnectionError(e));
      timers.clearTimeout(retry);
      if (!closed) retry = timers.setTimeout(update, 2000);
    }
  });

  function connect(resuming = false) {
    if (closed || hidden) return;
    const path = token.startsWith("device.") ? "/v1/events" : "/events";
    const current = new platform.WebSocket(
      origin.replace("http", "ws") + path,
      [],
      { headers: { Origin: origin } },
    );
    socket = current;
    let initial = true,
      ended = false;
    /** @param {number} [code] */
    function lost(code) {
      if (ended || closed || current !== socket) return;
      ended = true;
      timers.clearTimeout(watch);
      offline();
      if (code === 4001) void update();
      reconnect = timers.setTimeout(() => connect(true), delay);
      delay = Math.min(10000, delay * 2);
    }
    // React Native cannot close a socket that is still connecting, and a dead
    // peer delays the close event by a minute. Never wait for that event.
    function arm() {
      timers.clearTimeout(watch);
      watch = timers.setTimeout(() => {
        current.close();
        lost();
      }, 36000);
    }
    arm();
    current.onopen = () => {
      if (ended || closed || current !== socket) current.close();
      else if (token) current.send(token);
    };
    current.onmessage = (event) => {
      if (ended || closed || current !== socket) return;
      arm();
      delay = 500;
      if (
        (initial && resuming) ||
        Number(event.data) !== snapshot?.state.throughSeq
      )
        void update();
      else if (!initial && snapshot) void render(snapshot.state);
      initial = false;
    };
    current.onclose = (event) => lost(event?.code);
  }

  function pause() {
    pauses++;
    delay = 500;
    for (const timer of [watch, retry, reconnect]) timers.clearTimeout(timer);
    const current = socket;
    socket = undefined;
    current?.close();
    // A read is safe to repeat. Leave a write in flight to learn its outcome.
    reading?.abort();
  }
  const stop = platform.visibility(
    (visible) => {
      if (closed || hidden === !visible) return;
      hidden = !visible;
      if (hidden) pause();
      else void update();
    },
    () => void update(),
  );
  function close() {
    if (closed) return;
    closed = true;
    pause();
    stop();
  }

  // A user can ask to reconnect before the next retry. Retire the old
  // stream and its timers first. A snapshot already on its way can finish,
  // and no write is interrupted or repeated.
  async function reconnectNow() {
    if (closed || hidden || reading) return;
    pause();
    await update();
  }
  void update();
  return { api, update, reconnectNow, close };
}
