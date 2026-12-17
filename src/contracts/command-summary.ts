import { excerpt } from "./work.ts";

// Only these command names and operations can cross the activity channel.
// Never try to strip arbitrary argument values from a reconstructed command.
const operations: Record<string, string> = {
  git: "add bisect branch checkout cherry-pick clone commit diff fetch grep log merge pull push rebase reset restore rev-parse show status submodule switch tag worktree",
  cargo: "bench build check clippy fmt metadata run test update",
  go: "build fmt generate list mod run test vet",
  npm: "ci install run test",
  pnpm: "build install run test",
  yarn: "build install run test",
  docker: "build compose exec pull run",
  kubectl: "apply describe get logs rollout",
  cmake: "",
  make: "",
  ninja: "",
  pytest: "",
  python: "",
  python3: "",
  node: "",
  bun: "run test",
  curl: "",
  wget: "",
  ssh: "",
  rsync: "",
  scp: "",
  rg: "",
  grep: "",
  find: "",
  ls: "",
  cat: "",
  sed: "",
  awk: "",
  sleep: "",
  tar: "",
  unzip: "",
};

export function commandSummary(raw: unknown): string | undefined {
  if (typeof raw !== "string") return;
  // Avoid scanning arbitrary native payloads. A shell may wrap the first
  // line in a login shell invocation. We never expand it or parse output.
  const line = raw.slice(0, 2048).split(/[\r\n]/, 1)[0];
  if (/[\p{Cc}\p{Cf}]/u.test(line.replaceAll("\t", ""))) return;
  let command = excerpt(line).trim();
  const shell =
    /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh) -(?:l?c|cl) (['"])(.*)\1$/.exec(
      command,
    );
  if (shell) command = shell[2].trim();
  const words = command.split(/[ \t]+/, 3);
  const name = words[0].replace(/^\/(?:usr\/)?bin\//, "");
  if (!Object.hasOwn(operations, name)) return;
  const known = words[1] && operations[name].split(" ").includes(words[1]);
  const summary = name + (known ? " " + words[1] : "");
  const omitted = words.length > (known ? 2 : 1) || raw.length > line.length;
  return (summary + (omitted ? " …" : "")).slice(0, 120);
}
