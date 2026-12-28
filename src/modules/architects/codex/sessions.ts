import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
  NativeSession,
  SessionAccess,
  SessionScope,
  VisibleMessage,
} from "../../../contracts/session.ts";
import { displayTitle, excerpt } from "../../../contracts/work.ts";
import { content, digest, identity, nativeId } from "../history.ts";
import { query } from "../probe.ts";
import {
  locatePanes,
  lookupEnv,
  rejectOccupied,
  terminal,
} from "../terminal.ts";
import { writers } from "./writers.ts";
import { codexEnv, codexHome } from "./profile.ts";
import { initialized, initialize, request } from "./protocol.ts";

const sources = ["cli", "vscode", "exec", "appServer"];

export async function rpc(scope: SessionScope, method: string, params: object) {
  const result = await query<{ value?: any }>(
    scope.cfg,
    "codex",
    ["app-server", "--listen", "stdio://"],
    6000,
    initialize(),
    (e) => {
      if (e?.method) return;
      if (e?.id === "init")
        return e.result
          ? initialized() + request("lookup", method, params)
          : {};
      if (e?.id === "lookup") return { value: e.result };
    },
    scope.signal,
    undefined,
    codexEnv(codexHome(scope.cfg)),
  );
  if (!result?.value) throw Error("Native session request failed");
  return result.value;
}
export function visible(turns: unknown) {
  if (
    !Array.isArray(turns) ||
    !turns.length ||
    !["completed", "failed", "interrupted"].includes(turns[0]?.status)
  )
    return;
  const messages: VisibleMessage[] = [];
  for (const turn of turns.toReversed()) {
    if (!Array.isArray(turn?.items)) continue;
    for (const item of turn.items) {
      const user = item?.type === "userMessage";
      if (
        !user &&
        (item?.type !== "agentMessage" || item.phase === "commentary")
      )
        continue;
      const text = content(user ? item.content : item.text).trim();
      if (text)
        messages.push({
          role: user ? "user" : "assistant",
          text: excerpt(text, 1200),
        });
    }
  }
  return messages.slice(-6);
}

export const sessions: SessionAccess = {
  profile: (cfg) => digest(codexHome(cfg)),
  removal: {
    description: "Ask Codex to delete only the selected thread by ID.",
    async remove(scope, id, expected) {
      const [item] = await sessions.find(scope, id);
      scope.signal.throwIfAborted();
      if (!item || item.activity || item.revision !== expected)
        throw Error("Codex thread changed or busy");
      const result = await rpc(scope, "thread/delete", { threadId: id });
      if (typeof result !== "object" || Array.isArray(result))
        throw Error("Unconfirmed thread deletion");
    },
    // The list omits archived threads and those of another account.
    remains: (_, id, cfg) =>
      nativeId.test(id) &&
      ["sessions", "archived_sessions"].some((name) => {
        const root = join(codexHome(cfg), name);
        return (
          existsSync(root) &&
          readdirSync(root, { recursive: true }).some((path) =>
            String(path).includes(id),
          )
        );
      })
        ? "session"
        : undefined,
  },
  async find(scope, session) {
    if (session !== undefined && !nativeId.test(session)) return [];
    const { data } = await rpc(scope, "thread/list", {
      cwd: scope.cwd,
      useStateDbOnly: true,
      currentAccountOnly: true,
      archived: false,
      includedThreadIds: session ? [session] : undefined,
      modelProviders: [],
      sourceKinds: sources,
      sortKey: "updated_at",
      limit: 32,
    });
    if (!Array.isArray(data)) throw Error("Invalid session list");
    const found: NativeSession[] = [];
    const root = join(codexHome(scope.cfg), "sessions");
    const candidates = data.slice(0, 32).flatMap((thread) => {
      if (
        thread?.cwd !== scope.cwd ||
        thread.ephemeral ||
        thread.parentThreadId ||
        thread.attachedToThreadId ||
        !sources.includes(thread.source) ||
        !["notLoaded", "idle", "active"].includes(thread.status?.type) ||
        !nativeId.test(thread.id) ||
        (session && thread.id !== session) ||
        typeof thread.path !== "string" ||
        !thread.path.endsWith("-" + thread.id + ".jsonl")
      )
        return [];
      const meta = identity(root, thread.path);
      return meta ? [{ thread, meta }] : [];
    });
    const env = lookupEnv(scope.cfg);
    const open = await writers(
      candidates.map(({ thread }) => thread.path),
      env,
      scope.signal,
    );
    for (const { thread, meta } of candidates) {
      const busy = thread.status.type === "active";
      const pid = open.get(thread.path);
      let messages: VisibleMessage[] | undefined;
      if (session) {
        if (busy || pid !== undefined)
          return rejectOccupied(scope, env, busy ? "busy" : "open", pid);
        const turns = await rpc(scope, "thread/turns/list", {
          threadId: session,
          limit: 4,
          sortDirection: "desc",
          itemsView: "summary",
        });
        if (turns.data?.[0]?.status === "inProgress")
          return rejectOccupied(scope, env, "busy");
        messages = visible(turns.data);
        if (
          !messages?.length ||
          identity(root, thread.path)?.revision !== meta.revision
        )
          continue;
      }
      found.push({
        id: thread.id,
        title: displayTitle(thread.name) || displayTitle(thread.preview),
        updatedAt: meta.updatedAt,
        revision: meta.revision,
        backing: meta.backing,
        activity:
          busy || pid !== undefined
            ? {
                status: busy ? "busy" : "open",
                terminal: terminal(pid, scope.cwd),
              }
            : undefined,
        messages,
      });
    }
    await locatePanes(found, env, scope.signal);
    return found;
  },
};
