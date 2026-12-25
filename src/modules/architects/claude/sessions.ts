import { execFile } from "node:child_process";
import { constants, realpathSync, unlinkSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  NativeSession,
  SessionAccess,
  SessionScope,
  VisibleMessage,
} from "../../../contracts/session.ts";
import { displayTitle, excerpt } from "../../../contracts/work.ts";
import { home } from "../../../core/config.ts";
import {
  locatePanes,
  lookupEnv,
  rejectOccupied,
  terminal,
} from "../terminal.ts";
import { content, digest, identity, nativeId, revision } from "../history.ts";
import { directory, profile } from "./history.ts";
import { collect, discard, remains } from "./storage.ts";

type Client = {
  sessionId: string;
  status?: string;
  pid?: number;
  cwd?: string;
  kind?: string;
  name?: string;
};
async function active({ cfg, cwd, signal }: SessionScope) {
  const env = lookupEnv(cfg);
  const { stdout } = await promisify(execFile)(
    "claude",
    ["agents", "--json", "--cwd", cwd],
    {
      cwd: home,
      env,
      signal,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 1024 * 1024,
    },
  );
  const entries = JSON.parse(stdout);
  if (
    !Array.isArray(entries) ||
    entries.some((e) => typeof e?.sessionId !== "string")
  )
    throw Error("Cannot verify active sessions");
  return {
    clients: new Map(entries.map((e: Client) => [e.sessionId, e])),
    env,
  };
}

// A project slug can collide with another directory. Check each message's
// actual directory and session, ignoring attachments, tools and sidechains.
export function visible(raw: string, cwd: string, id: string) {
  const messages: VisibleMessage[] = [];
  let title = "";
  for (const line of raw.split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.sessionId !== id || e.isSidechain || e.isMeta || e.isCompactSummary)
      continue;
    if (e.type === "custom-title") title = displayTitle(e.customTitle);
    if (
      e.cwd !== cwd ||
      !["user", "assistant"].includes(e.type) ||
      e.message?.role !== e.type
    )
      continue;
    const text = content(e.message.content).trim();
    if (text) messages.push({ role: e.type, text: excerpt(text, 1200) });
  }
  return { title, messages };
}

async function inspect(
  scope: SessionScope,
  id: string,
  meta: NonNullable<ReturnType<typeof identity>>,
  selected: boolean,
): Promise<NativeSession | undefined> {
  const dir = directory(scope.cwd);
  const path = join(dir, id + ".jsonl");
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (revision(await file.stat()) !== meta.revision) return;
    const read = async (start: number, size: number) => {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, start);
      return buffer.toString("utf8", 0, bytesRead);
    };
    const size = meta.size;
    const prefix = Math.min(size, 65536);
    const tail = Math.min(size - prefix, selected ? 512 * 1024 : 65536);
    let raw = await read(0, prefix);
    if (tail) {
      const end = await read(size - tail, tail);
      raw +=
        size === prefix + tail ? end : "\n" + end.slice(end.indexOf("\n") + 1);
    }
    if (identity(dir, path)?.revision !== meta.revision) return;
    const { messages, title } = visible(raw, scope.cwd, id);
    if (!messages.length) return;
    return {
      id,
      revision: meta.revision,
      backing: meta.backing,
      updatedAt: meta.updatedAt,
      title: title || displayTitle(messages[0].text),
      messages: selected ? messages.slice(-6) : undefined,
    };
  } finally {
    await file.close();
  }
}

export const sessions: SessionAccess = {
  profile: () => digest(profile()),
  removal: {
    description:
      "Remove the selected Claude Code session: its transcript, subagent transcripts, tool results, file snapshots, tasks, uploads, mods, environment and debug log. Keep the prompt history, temporary files, worktrees and all other sessions.",
    async remove(scope, id, expected) {
      const [item] = await sessions.find(scope, id);
      scope.signal.throwIfAborted();
      if (
        item?.activity ||
        item?.revision !== expected ||
        // A lookup without a transcript does not have to ask the client.
        (!item &&
          (remains(scope.cwd, id) !== "data" ||
            (await active(scope)).clients.has(id)))
      )
        throw Error("Claude session changed or busy");
      // The client's own purge covers a whole project, and its commands for
      // a single session keep the transcript.
      const data = await collect(scope.cwd, id, scope.signal);
      if (item) {
        const dir = directory(scope.cwd);
        const path = join(dir, id + ".jsonl");
        // Match the last inspected inode immediately before the unlink. The
        // transcript goes first, so that no client can open the rest.
        if (identity(dir, path)?.revision !== expected)
          throw Error("Claude transcript changed");
        unlinkSync(path);
      }
      await discard(data, scope.signal);
      if (remains(scope.cwd, id)) throw Error("Claude session data remains");
    },
    remains,
  },
  async find(scope, session) {
    scope.signal.throwIfAborted();
    if (session !== undefined && !nativeId.test(session)) return [];
    const dir = directory(scope.cwd);
    let entries: string[];
    try {
      if (realpathSync(dir) !== dir) return [];
      entries = session ? [session + ".jsonl"] : await readdir(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
    const { clients, env } = await active(scope);
    const current = session && clients.get(session);
    if (current)
      return rejectOccupied(
        scope,
        env,
        current.status === "busy" ? "busy" : "open",
        current.pid,
      );
    const candidates = entries
      .flatMap((name) => {
        if (!name.endsWith(".jsonl")) return [];
        const id = name.slice(0, -6);
        if (!nativeId.test(id)) return [];
        const meta = identity(dir, join(dir, name));
        return meta ? [{ id, meta }] : [];
      })
      .sort((a, b) => b.meta.updatedAt - a.meta.updatedAt);
    const found: NativeSession[] = [];
    for (const { id, meta } of candidates.slice(0, 32)) {
      scope.signal.throwIfAborted();
      const client = clients.get(id);
      if (client?.cwd !== undefined && client.cwd !== scope.cwd) continue;
      // An interactive client identifies both the project and the ID.
      // Avoid racing its writes or reading a live transcript for a title.
      const item: NativeSession | undefined =
        client?.kind === "interactive" && client.cwd === scope.cwd
          ? {
              id,
              title: displayTitle(client.name),
              revision: meta.revision,
              backing: meta.backing,
              updatedAt: meta.updatedAt,
            }
          : await inspect(scope, id, meta, session !== undefined);
      if (item && client)
        item.activity = {
          status: client.status === "busy" ? "busy" : "open",
          terminal: terminal(client.pid, scope.cwd),
        };
      if (item) found.push(item);
    }
    await locatePanes(found, env, scope.signal);
    return found;
  },
};
