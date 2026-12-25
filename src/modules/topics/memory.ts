import { basename } from "node:path";
import { excerpt } from "../../contracts/work.ts";

export type Passage = Readonly<{
  role: "project" | "title" | "request" | "reply";
  text: string;
}>;

export type Memory = Readonly<{
  id: string;
  title: Passage;
  project: Passage;
  goal?: Passage;
  request?: Passage;
  reply?: Passage;
  history: readonly Passage[];
}>;

// Normalize visible prose before splitting it. In particular, a credential
// straddling a passage boundary must not become two separate search terms.
// A mask and its label say nothing about the topic. Records of older versions
// have `[redacted]` in their place.
export function prose(text: string) {
  const normalized = text.normalize("NFKC");
  return excerpt(normalized, normalized.length)
    .replace(/<context-data\b[^>]*>[\s\S]*?(?:<\/context-data\s*>|$)/gi, " ")
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/gu, " ")
    .replace(/(?:https?:\/\/|~?\/)[^\s]+/giu, " ")
    .replace(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/giu, " ")
    .replace(/(?:(?<![\w.-])[\w.-]{1,64}["']?[=:]\s?["']?)?\*{3}/gu, " ")
    .replace(/\[redacted\]|(?<!\S)\S+@\S+|[\w-]{40,}/gu, " ")
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .trim();
}

export function describe(id: string, title: string, cwd: string): Memory {
  return {
    id,
    title: { role: "title", text: prose(title) },
    project: { role: "project", text: prose(basename(cwd)) },
    history: [],
  };
}

export function summary(memory: Memory) {
  const { title, goal, request, reply } = memory;
  const parts = [title.text, goal?.text, request?.text, reply?.text];
  return [...new Set(parts.filter(Boolean))].join(" ");
}

export type Message = Pick<Passage, "text"> & { role: "request" | "reply" };

// Keep separate passages so a later change of topic cannot dilute earlier
// evidence. The first request and the latest request/reply are an extractive
// summary. Never infer a completion from a request.
export function append(memory: Memory, messages: Iterable<Message>): Memory {
  let { goal, request, reply } = memory;
  const added: Passage[] = [];
  for (const { role, text } of messages) {
    const body = prose(text);
    if (!body) continue;
    const chunks = body.match(/.{1,192}(?:\s|$)|.{1,192}/gu)!;
    for (const chunk of chunks) {
      added.push({ role, text: chunk.trim() });
    }
    const first = added[added.length - chunks.length];
    if (role === "request") {
      goal ??= first;
      request = first;
    } else reply = first;
  }
  if (!added.length) return memory;
  return {
    ...memory,
    goal,
    request,
    reply,
    history: [...memory.history, ...added],
  };
}

// Match whole labels without requiring whitespace in unspaced scripts.
export function word(text: string, name: string) {
  if (!name || !text.toLowerCase().includes(name.toLowerCase())) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    "(?<![a-zA-Z0-9_-])" + escaped + "(?![a-zA-Z0-9_-])",
    "i",
  ).test(text);
}
