import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "yaml";

function workflow(name: string) {
  return parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
}

const ci = workflow("ci");
const release = workflow("release");
const { prepare, publish } = release.jobs;
const check = prepare.steps.find(
  (step: { id?: string }) => step.id === "check",
);
const tag = "v1.12.3";
const notes =
  "Release summary.\n\n## Changelog\n\n- Keep `code` and $(touch unexpected) as text.\n";

test("only new stable tags can publish after both read-only CI suites", () => {
  assert.deepEqual(release.on, { push: { tags: ["v[0-9]+.[0-9]+.[0-9]+"] } });
  assert.equal(
    prepare.if,
    "github.event.created && !github.event.deleted && !github.event.forced",
  );
  assert.ok("workflow_call" in ci.on);
  assert.deepEqual(ci.on.push, { branches: ["main"] });
  assert.ok("pull_request" in ci.on && "workflow_dispatch" in ci.on);
  assert.deepEqual(ci.jobs.check.strategy.matrix.suite, [
    "Runtime",
    "Terminal",
  ]);
  assert.deepEqual(release.jobs.ci, {
    needs: "prepare",
    uses: "./.github/workflows/ci.yml",
  });
  assert.deepEqual(publish.needs, ["prepare", "ci"]);
  assert.equal(publish.if, undefined);
  for (const flow of [ci, release]) {
    assert.deepEqual(flow.permissions, { contents: "read" });
    for (const job of Object.values(flow.jobs) as { permissions?: unknown }[]) {
      if (job !== publish) assert.equal(job.permissions, undefined);
    }
  }
  assert.deepEqual(publish.permissions, { contents: "write" });
  assert.equal(publish.steps.length, 1);
  assert.ok(publish.steps[0].run);
});

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-release-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (path: string) => join(cwd, path);
  const env = {
    HOME: cwd,
    PATH: cwd + ":" + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const run = (body: string, vars: Record<string, string>) =>
    spawnSync("bash", ["-c", body], {
      cwd,
      env: { ...env, ...vars },
      encoding: "utf8",
    });

  mkdirSync(file("tui"));
  mkdirSync(file("scripts"));
  for (const path of [
    "scripts/set-version.ts",
    "package.json",
    "tui/Cargo.toml",
    "tui/Cargo.lock",
  ])
    copyFileSync(path, file(path));
  execFileSync(process.execPath, ["scripts/set-version.ts", tag.slice(1)], {
    cwd,
    env,
  });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Example");
  git("config", "user.email", "test@example.org");
  git("add", ".");
  git("commit", "--no-gpg-sign", "-qm", "initial");
  const commit = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", commit);
  writeFileSync(file("notes.md"), notes);
  git("tag", "-a", "--cleanup=verbatim", tag, "-F", "notes.md");
  const object = git("rev-parse", tag);
  const preflight = (name = tag, sha = commit) =>
    run(check.run, {
      GITHUB_REF: "refs/tags/" + name,
      GITHUB_REF_NAME: name,
      GITHUB_SHA: sha,
      GITHUB_OUTPUT: file("output"),
    });

  // Keep the workflow's GitHub CLI requests inside this fixture.
  writeFileSync(
    file("gh"),
    `#!/bin/bash
set -eu
case "$1 $2" in
  "api repos/example/project/git/tags/$TAG_OBJECT") cat response.json ;;
  "api repos/example/project/git/ref/tags/$GITHUB_REF_NAME") echo "$LIVE_TAG" ;;
  "release view") test "$EXISTS" = yes ;;
  "release create") printf '%s\\n' "$@" > created ;;
  *) exit 64 ;;
esac
`,
    { mode: 0o700 },
  );
  const response = {
    tag,
    object: { type: "commit", sha: commit },
    message: notes + "-----BEGIN PGP SIGNATURE-----\nfixture",
    verification: {
      verified: true,
      signature: "-----BEGIN PGP SIGNATURE-----\nfixture",
      payload: git("cat-file", "tag", object) + "\n",
    },
  };
  const create = (live = object, exists = "no") => {
    writeFileSync(file("response.json"), JSON.stringify(response));
    return run(publish.steps[0].run, {
      GITHUB_REF_NAME: tag,
      GITHUB_REPOSITORY: "example/project",
      RUNNER_TEMP: cwd,
      COMMIT: commit,
      TAG_OBJECT: object,
      LIVE_TAG: live,
      EXISTS: exists,
    });
  };
  return { file, git, commit, object, preflight, create, response };
}

test("release preserves signed Markdown as data and publishes the tested tag", (t) => {
  const { file, commit, object, preflight, create } = fixture(t);
  const check = preflight();
  assert.equal(check.status, 0, check.stderr);
  assert.equal(
    readFileSync(file("output"), "utf8"),
    `tag=${object}\ncommit=${commit}\n`,
  );
  const result = create();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(file("created"), "utf8").trim().split("\n"), [
    "release",
    "create",
    tag,
    "--repo",
    "example/project",
    "--verify-tag",
    "--title",
    "Aeolus " + tag,
    "--notes-file",
    file("release.md"),
    "--latest",
  ]);
  assert.equal(readFileSync(file("release.md"), "utf8"), notes);
  assert.ok(!existsSync(file("unexpected")));
});

test("release refuses lightweight, prerelease, off-main and mismatched tags", (t) => {
  const { git, file, preflight, commit } = fixture(t);
  git("tag", "v1.12.4");
  assert.notEqual(preflight("v1.12.4").status, 0);
  git("tag", "-a", "v1.12.3-dev", "-m", "preview");
  assert.notEqual(preflight("v1.12.3-dev").status, 0);
  git("commit", "--no-gpg-sign", "--allow-empty", "-qm", "new work");
  const other = git("rev-parse", "HEAD");
  assert.match(preflight(tag, other).stdout, /Tag differs from the checkout/);
  git("tag", "-a", "-f", tag, "-m", "moved");
  assert.match(preflight(tag, commit).stdout, /Checkout differs from the push/);
  assert.match(
    preflight(tag, other).stdout,
    /Push the release commit to main first/,
  );
  assert.ok(!existsSync(file("output")));
});

test("every package version must agree with the release tag", (t) => {
  const { git, file, preflight } = fixture(t);
  for (const path of ["package.json", "tui/Cargo.toml", "tui/Cargo.lock"]) {
    const source = readFileSync(file(path), "utf8");
    writeFileSync(file(path), source.replace('"1.12.3"', '"1.12.3-dev"'));
    git("add", path);
    git("commit", "--no-gpg-sign", "-qm", "wrong version");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("tag", "-f", "-a", tag, "-m", "release");
    const result = preflight(tag, git("rev-parse", "HEAD"));
    assert.notEqual(result.status, 0);
    assert.ok(result.stdout.includes("diff --git a/" + path));
    assert.match(result.stdout, /tag and package versions must match/);
    git("restore", "--source=HEAD^", "--staged", "--worktree", path);
  }
  assert.ok(!existsSync(file("output")));
});

test("invalid signatures, empty notes, changed targets and existing releases never publish", (t) => {
  const { response, create, file, object } = fixture(t);
  const original = structuredClone(response);
  for (const change of [
    { tag: "v1.2.3" },
    { object: { ...response.object, sha: "different" } },
    { object: { ...response.object, type: "tag" } },
    { verification: { ...response.verification, verified: false } },
    { verification: { ...response.verification, signature: null } },
  ]) {
    Object.assign(response, original, change);
    const result = create();
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /GitHub-verified OpenPGP tag/);
  }
  response.verification = {
    ...original.verification,
    payload: "header\n\n  \n",
  };
  assert.match(create().stdout, /no release notes/);
  Object.assign(response, original);
  assert.match(create("moved").stdout, /Tag changed while CI was running/);
  assert.notEqual(create("").status, 0);
  assert.equal(create(object, "yes").status, 0);
  assert.ok(!existsSync(file("created")));
});
