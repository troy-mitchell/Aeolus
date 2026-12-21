import { lstatSync, opendirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "./index.ts";

type Target = { cwd: string; key: string };

// Only on an explicit tool call, off the dispatcher path. An enclosing
// subject can contain several repositories and linked worktrees. Never
// choose one from its name, branch or recency alone.
function candidates(root: string) {
  const found: { name: string; modified: number }[] = [];
  const directories = [""];
  let budget = 512;
  for (const prefix of directories) {
    if (!budget) break;
    const path = join(root, prefix);
    let dir;
    try {
      if (realpathSync(path) !== path) continue;
      dir = opendirSync(path);
      while (budget) {
        const entry = dir.readSync();
        if (!entry) break;
        budget--;
        if (!entry.isDirectory() || !/^[\w-][\w.-]*$/.test(entry.name))
          continue;
        const name = join(prefix, entry.name);
        if (name.length > 256) continue;
        const marker = lstatSync(join(root, name, ".git"), {
          throwIfNoEntry: false,
        });
        if (marker?.isFile() || marker?.isDirectory())
          found.push({ name, modified: marker.mtimeMs });
        else if (!prefix && !marker && directories.length < 48)
          directories.push(name);
      }
    } catch {
      // An unreadable or removed directory does not invalidate its peers.
    } finally {
      dir?.closeSync();
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

function describe(target: Target, repository: string) {
  const { state, source, branch } = inspect(target, repository);
  return {
    repository,
    state,
    branch: branch?.replace(/^refs\/heads\//, "").slice(0, 128),
    base: source?.base.slice(0, 12),
  };
}

export function inspectWorkspace(
  target: Target,
  repository?: string,
  keyword?: string,
) {
  if (repository && keyword) throw Error("Choose a directory or a filter");
  const current = describe(target, repository ?? ".");
  if (current.state !== "plain" || repository) return { current };
  const nested = [];
  const deadline = performance.now() + 1500;
  const match = keyword?.toLowerCase() ?? "";
  const options = candidates(target.cwd).filter(({ name }) =>
    name.toLowerCase().includes(match),
  );
  for (const candidate of options.slice(0, 12)) {
    if (performance.now() >= deadline || nested.length === 6) break;
    try {
      nested.push(describe(target, candidate.name));
    } catch {
      // Unregistered checkouts and aliases are never suggested.
    }
  }
  return { current, nested, partial: true };
}
