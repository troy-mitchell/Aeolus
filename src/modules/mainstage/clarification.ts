import { accessSync, constants } from "node:fs";
import type { Exchange, Store } from "../../core/db.ts";
import type { Notice } from "../../core/inbox.ts";
import { workspace } from "../../core/config.ts";
import { directoryReply, pathEvidence } from "./paths.ts";

export function checkedDirectory(path: string) {
  const { cwd } = workspace(path);
  accessSync(cwd, constants.R_OK | constants.X_OK);
  return cwd;
}

// A full request is independent of the linked directory answer flow. Never
// compile the old request into this job. Only its reminder may be obsolete.
export function replacement(
  exchanges: Exchange[],
  notices: Notice[],
  current: Exchange,
  literal: string,
) {
  const text = current.text.trim();
  if (current.respondingTo || !pathEvidence(text, literal)) return;
  const open = new Map(notices.map((n) => [n.source, n]));
  const matching = exchanges.filter((p) => {
    if (
      p.status !== "done" ||
      p.kind !== "clarify" ||
      p.clarify !== "project" ||
      p.subject ||
      p.run ||
      p.prior ||
      p.respondingTo ||
      p.sources?.length !== 1 ||
      p.sources[0] !== p.id ||
      !open.has(p.id)
    )
      return false;
    const request = p.text.trim();
    // A directory that was unavailable at the first attempt can become
    // usable. The entire instruction must be present on this turn.
    if (request === text) return !directoryReply(text, literal);
    if (!request || !pathEvidence(request)) return false;
    const suffix = text.slice(request.length);
    const prefix = text.slice(0, -request.length);
    return (
      (text.startsWith(request) &&
        /^\s/u.test(suffix) &&
        directoryReply(suffix.trim(), literal)) ||
      (text.endsWith(request) &&
        /\s$/u.test(prefix) &&
        directoryReply(prefix.trim(), literal))
    );
  });
  if (matching.length !== 1) return;
  const [source] = matching;
  const item = open.get(source.id)!;
  if (
    source.seq >= current.seq ||
    item.kind !== "question" ||
    item.subject !== "main" ||
    item.action ||
    item.questionId !== source.id
  )
    return;
  return {
    source: source.id,
    item: item.id,
    literal,
    text: current.text,
    original: source.text,
  };
}

export type Replacement = NonNullable<ReturnType<typeof replacement>>;

// Recheck inside the dispatch transaction. A second client can answer,
// replace or duplicate the request while the proposal is being prepared.
export function checkReplacement(
  db: Store,
  current: Exchange,
  expected: Replacement,
  cwd?: string,
) {
  const now = replacement(
    db.all<Exchange>("exchanges"),
    db.pendingNotices(true),
    current,
    expected.literal,
  );
  if (
    !now ||
    now.source !== expected.source ||
    now.item !== expected.item ||
    now.text !== expected.text ||
    now.original !== expected.original ||
    workspace(expected.literal).cwd !== cwd ||
    !db.db
      .prepare(
        `SELECT 1 FROM entries WHERE json_extract(body,'$.id')=?
        AND json_extract(body,'$.subject')='main' AND json_extract(body,'$.run')=?`,
      )
      .get(expected.item, expected.source)
  )
    throw Error(
      "Project request changed or already accepted. Check the inbox.",
    );
}
