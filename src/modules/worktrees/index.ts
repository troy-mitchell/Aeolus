import { dirname, join, relative, resolve } from "node:path";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  statfsSync,
  rmdirSync,
} from "node:fs";
import { home, id, overlaps, workspace } from "../../core/config.ts";
import type { Run, Subject } from "../../core/db.ts";
import type { Checkout, Source } from "../../contracts/checkout.ts";
import { branch, clean, common, current, git, identityOf } from "./git.ts";
import { fingerprint } from "../recovery/workspace.ts";

type Target = Pick<Subject, "cwd" | "key">;
type Job = Pick<Run, "source" | "checkout">;

export function capture(s: Target, repository?: string): Source | undefined {
  return inspect(s, repository).source;
}

export function inspect(
  s: Target,
  repository?: string,
): {
  state: "plain" | "dirty" | "detached" | "unavailable" | "protected" | "ready";
  source?: Source;
  branch?: string;
} {
  if (
    repository &&
    !/^(?:\.|[\w-][\w.-]*(?:\/[\w-][\w.-]*)*)$/.test(repository)
  )
    throw Error("Invalid repository");
  if (workspace(s.cwd).key !== s.key || realpathSync(s.cwd) !== s.cwd)
    throw Error("Workspace changed");
  const named = repository && repository !== ".";
  const root = named ? resolve(s.cwd, repository) : s.key;
  const identity = identityOf(root);
  if (named && workspace(root).key !== root)
    throw Error("Use the registered repository root");
  const marker = lstatSync(join(root, ".git"), { throwIfNoEntry: false });
  if (!marker && !named) return { state: "plain" };
  if (!marker || (!marker.isFile() && !marker.isDirectory()))
    throw Error("Unsafe repository");
  const dir = common(root);
  if (named && !dir.startsWith(s.key + "/"))
    throw Error("Repository metadata is outside the subject");
  if (relative(root, s.cwd).startsWith("..") && !named)
    throw Error("Project moved outside repository");
  try {
    const ref = branch(root);
    if (!ref.startsWith("refs/heads/")) return { state: "unavailable" };
    if (!clean(root)) return { state: "dirty", branch: ref };
    const source = {
      root,
      relative: named ? "" : relative(root, s.cwd),
      identity,
      common: dir,
      base: current(root),
      branch: ref,
    };
    return {
      state: protectedBranch(ref) ? "protected" : "ready",
      source,
      branch: ref,
    };
  } catch {
    // Distinguish a detached tip from an unborn branch or failed Git probe.
    try {
      return git(root, "rev-parse", "--abbrev-ref", "HEAD") === "HEAD"
        ? { state: "detached" }
        : { state: "unavailable" };
    } catch {
      return { state: "unavailable" };
    }
  }
}

function protectedBranch(ref: string) {
  return /^refs\/heads\/(main|master)$/.test(ref);
}

function verifySource(source: Source) {
  if (
    identityOf(source.root) !== source.identity ||
    common(source.root) !== source.common ||
    branch(source.root) !== source.branch
  )
    throw Error("Integration target changed");
}

export function reserve(
  r: Run,
  subject: Subject,
  prerequisites: Run[],
): Checkout {
  const source = r.source!;
  verifySource(source);
  if (!clean(source.root))
    throw Error("Source has local changes. Review the workspace first.");
  const base = prerequisites.length ? current(source.root) : source.base;
  git(
    source.root,
    "merge-base",
    "--is-ancestor",
    source.base,
    current(source.root),
  );
  for (const job of prerequisites) {
    if (!job.checkout?.accepted) throw Error("Integration evidence missing");
    git(
      source.root,
      "merge-base",
      "--is-ancestor",
      job.checkout.accepted,
      base,
    );
  }
  // A private sibling of state survives daemon and system restarts without
  // admitting a project inside the private state directory.
  const parent = realpathSync(dirname(home));
  const space = statfsSync(parent);
  if (space.bavail * space.bsize < 64 * 1024 * 1024)
    throw Error("Insufficient worktree space");
  const directory = mkdtempSync(join(parent, ".aeolus-work-"));
  try {
    if (overlaps(subject.key, directory))
      throw Error("Isolation overlaps project");
    const owner = identityOf(directory, true);
    return {
      job: r.id,
      directory,
      owner,
      branch: "aeolus/job-" + id(),
      base,
      state: "creating",
    };
  } catch (error) {
    rmdirSync(directory);
    throw error;
  }
}
export function pathOf(c: Checkout) {
  return join(c.directory, "tree");
}
function owned({ source, checkout }: Job) {
  if (
    !checkout ||
    !source ||
    !/^aeolus\/job-[a-f0-9-]{36}$/.test(checkout.branch) ||
    identityOf(checkout.directory, true) !== checkout.owner ||
    dirname(checkout.directory) !== realpathSync(dirname(home))
  )
    throw Error("Invalid worktree owner");
  return { source, checkout };
}
export function checked(r: Job) {
  const { source: s, checkout: c } = owned(r);
  const path = pathOf(c);
  const observed = identityOf(path);
  if (
    (c.identity && observed !== c.identity) ||
    common(path) !== s.common ||
    branch(path) !== "refs/heads/" + c.branch
  )
    throw Error("Worktree identity changed");
  return observed;
}
export function execution(s: Subject, r: Run): Subject {
  const c = r.checkout;
  if (!c || !r.source) return s;
  const key = pathOf(c);
  return { ...s, key, cwd: join(key, r.source.relative) };
}
export function launchable(s: Subject, r: Run) {
  if (!r.source) {
    if (!r.revisionProof || r.revisionProof !== fingerprint(s))
      throw Error("Workspace changed after revision review");
    return;
  }
  const c = r.checkout!;
  if (c.state !== "ready" || !c.identity || checked(r) !== c.identity)
    throw Error("Worktree is not ready");
  const local = execution(s, r);
  if (
    realpathSync(local.cwd) !== local.cwd ||
    workspace(local.cwd).key !== local.key
  )
    throw Error("Invalid worker path");
  // Revisions can inherit an existing checkout or receive a clean one
  // after a proven pre-start failure. Only a transfer permits local edits.
  if (c.job !== r.id) {
    if (
      !r.member?.replaces ||
      !c.reviewProof ||
      c.reviewProof !== fingerprint(local)
    )
      throw Error("Worktree changed after revision review");
  } else if (current(local.key) !== c.base || !clean(local.key))
    throw Error("Worktree changed before launch");
}

// The daemon never merges. Verify the reviewed tip is reachable from the
// authorized integration branch. Patches and uncommitted changes stay put.
export function integrated(r: Run) {
  const source = r.source!,
    c = r.checkout!;
  verifySource(source);
  checked(r);
  const path = pathOf(c);
  const tip = current(path);
  if (c.accepted && c.accepted !== tip) throw Error("Reviewed branch changed");
  if (tip !== c.base && r.member?.verificationOnly)
    throw Error("Verification changed the checkout");
  if (tip !== c.base && protectedBranch(source.branch))
    throw Error("Protected integration branch");
  if (!clean(path) || !clean(source.root))
    throw Error("Uncommitted changes or integration conflict");
  git(path, "merge-base", "--is-ancestor", c.base, tip);
  git(source.root, "merge-base", "--is-ancestor", tip, "HEAD");
  return tip;
}

// Git removed the checkout and no other one uses its branch. What is left
// is the branch and the private directory around the checkout.
export function vacated(r: Job) {
  const { source, checkout } = owned(r);
  if (
    lstatSync(pathOf(checkout), { throwIfNoEntry: false }) ||
    identityOf(source.root) !== source.identity ||
    git(source.root, "worktree", "list", "--porcelain", "-z")
      .split("\0")
      .includes("branch refs/heads/" + checkout.branch)
  )
    throw Error("Branch retained");
  return source;
}

// The commits of an unreviewed job exist elsewhere if it made none, or if
// the branch it was meant for contains them.
function merged({ base }: Checkout, source: Source, tip: string) {
  if (tip !== base)
    git(source.root, "merge-base", "--is-ancestor", tip, source.branch);
}
function branchTip(c: Checkout, source: Source) {
  const ref = "refs/heads/" + c.branch;
  const tip = git(source.root, "for-each-ref", "--format=%(objectname)", ref);
  if (tip) merged(c, source, tip);
  return tip;
}

// What a checkout still holds after its conversation was deleted. Local
// edits, ignored files and unmerged commits are work. So is everything that
// cannot be verified. An empty directory only needs `discard`.
export function remains(r: Job): "nothing" | "empty" | "clean" | "work" {
  const c = r.checkout!;
  if (!lstatSync(c.directory, { throwIfNoEntry: false })) return "nothing";
  try {
    const path = pathOf(c);
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      branchTip(c, vacated(r));
      return readdirSync(c.directory).length ? "work" : "empty";
    }
    checked(r);
    if (!clean(path, true)) return "work";
    if (identityOf(r.source!.root) !== r.source!.identity) return "work";
    merged(c, r.source!, current(path));
    return "clean";
  } catch {
    return "work";
  }
}

// Delete the branch only at the commit that was checked.
export function discard(r: Job) {
  const c = r.checkout!;
  const source = vacated(r);
  const tip = branchTip(c, source);
  if (tip) git(source.root, "update-ref", "-d", "refs/heads/" + c.branch, tip);
  rmdirSync(c.directory);
}

export function reviewDetails(r: Run) {
  const c = r.checkout;
  if (!c && r.source)
    return "No verified checkout could be allocated. Inspect the failure before replanning.";
  if (!c)
    return "Job used the original workspace. Other conversations may also have edited it.";
  return (
    "Isolated job " +
    JSON.stringify({
      state: c.state,
      worktree: pathOf(c),
      branch: c.branch,
      base: c.base,
      source: r.source?.root,
      target: r.source?.branch,
    }) +
    ". Inspect this job only. " +
    (r.member?.verificationOnly
      ? "Verification only. Check the tested revision and evidence. Reject any edits or commits. Do not integrate changes."
      : "Integrate the exact reviewed commits into the authorized development branch only when permitted. Preserve ancestry. Never merge into main or master, push, remove a worktree or discard changes. If integration conflicts, preserve the evidence and request a focused revision or a necessary decision.") +
    " Unavailable or incomplete work must not be accepted."
  );
}
