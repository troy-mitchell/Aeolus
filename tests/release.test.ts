import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
const dist = workflow("distribution");
const assets = [
  "aeolus-linux-x86_64.tar.gz",
  "aeolus-pi-linux-x86_64.tar.gz",
  "release.txt",
  "install.sh",
  "SHA256SUMS",
];
const release = workflow("release");
const { prepare, publish } = release.jobs;
const check = prepare.steps.find(
  (step: { id?: string }) => step.id === "check",
);
const tag = "v1.12.3";
const notes =
  "Release summary.\n\n## Changelog\n\n- Keep `code` and $(touch unexpected) as text.\n";

test("only new stable tags can publish after the read-only CI suites", () => {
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
    "App",
  ]);
  assert.deepEqual(release.jobs.ci, {
    needs: "prepare",
    uses: "./.github/workflows/ci.yml",
  });
  assert.deepEqual(release.jobs.distribution, {
    needs: "prepare",
    uses: "./.github/workflows/distribution.yml",
    with: { upload: true },
  });
  assert.deepEqual(publish.needs, ["prepare", "ci", "distribution"]);
  assert.equal(publish.if, undefined);
  for (const flow of [ci, dist, release]) {
    assert.deepEqual(flow.permissions, { contents: "read" });
    for (const job of Object.values(flow.jobs) as { permissions?: unknown }[]) {
      if (job !== publish) assert.equal(job.permissions, undefined);
    }
  }
  assert.deepEqual(publish.permissions, { contents: "write" });
  assert.equal(publish.steps.length, 2);
  assert.ok(publish.steps[1].run);
});

test("only the release caller requests the exact tested distribution artifact", () => {
  assert.deepEqual(dist.on.push, { branches: ["main"] });
  assert.ok("pull_request" in dist.on && "workflow_dispatch" in dist.on);
  assert.deepEqual(dist.on.workflow_call.inputs.upload, {
    type: "boolean",
    default: false,
  });
  const { steps, outputs } = dist.jobs.package;
  const upload = steps.at(-1);
  const download = publish.steps[0];
  assert.equal(steps.at(-2).id, "verify");
  assert.match(steps.at(-2).run, /distribution\/smoke\.sh/);
  assert.equal(upload.if, "inputs.upload");
  assert.match(upload.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/);
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(outputs.artifact, "${{ steps.upload.outputs.artifact-id }}");
  assert.equal(outputs.checksum, "${{ steps.verify.outputs.checksum }}");
  for (const key of ["artifact", "checksum"])
    assert.equal(
      dist.on.workflow_call.outputs[key].value,
      "${{ jobs.package.outputs." + key + " }}",
    );
  assert.match(download.uses, /^actions\/download-artifact@[a-f0-9]{40}$/);
  assert.equal(
    download.with["artifact-ids"],
    "${{ needs.distribution.outputs.artifact }}",
  );
  assert.equal(download.with["digest-mismatch"], "error");
  assert.equal(
    publish.steps[1].env.CHECKSUM,
    "${{ needs.distribution.outputs.checksum }}",
  );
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
  mkdirSync(file("dist"));
  const asset = (name: string) => file("dist/" + name);
  const hash = (name: string) =>
    createHash("sha256")
      .update(readFileSync(asset(name)))
      .digest("hex");
  writeFileSync(asset(assets[0]), "app");
  writeFileSync(asset(assets[1]), "pi");
  const descriptor = [
    tag.slice(1),
    commit,
    hash(assets[0]),
    hash(assets[1]),
    "1.9.1",
    "234",
    "123",
  ].join(" ");
  writeFileSync(asset("release.txt"), descriptor + "\n");
  writeFileSync(
    asset("install.sh"),
    "  pinned='" + descriptor + "'\ntouch unexpected\n",
    { mode: 0o700 },
  );
  const seal = () => {
    writeFileSync(
      asset("SHA256SUMS"),
      assets
        .slice(0, 4)
        .map((name) => hash(name) + "  " + name + "\n")
        .join(""),
    );
    return hash("SHA256SUMS");
  };
  const checksum = seal();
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
  "api repos/example/project/git/tags/$TAG_OBJECT") cat "$HOME/response.json" ;;
  "api repos/example/project/git/ref/tags/$GITHUB_REF_NAME") echo "$LIVE_TAG" ;;
  "release view") test "$EXISTS" = yes ;;
  "release create") test "$PWD" = "$HOME/dist" && printf '%s\\n' "$@" > "$HOME/created" ;;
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
  const create = (live = object, exists = "no", digest = checksum) => {
    writeFileSync(file("response.json"), JSON.stringify(response));
    return run(publish.steps[1].run, {
      GITHUB_REF_NAME: tag,
      GITHUB_REPOSITORY: "example/project",
      RUNNER_TEMP: cwd,
      COMMIT: commit,
      TAG_OBJECT: object,
      LIVE_TAG: live,
      EXISTS: exists,
      CHECKSUM: digest,
    });
  };
  return {
    file,
    git,
    commit,
    object,
    preflight,
    create,
    response,
    asset,
    seal,
    descriptor,
  };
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
    ...assets,
  ]);
  assert.equal(readFileSync(file("release.md"), "utf8"), notes);
  assert.ok(!existsSync(file("unexpected")));
  assert.ok(!existsSync(file("dist/unexpected")));
});

test("publish rejects replaced, missing, extra and linked assets without executing them", (t) => {
  const { file, asset, create, seal, descriptor, commit } = fixture(t);
  for (const wrong of [
    descriptor.replace(tag.slice(1), "1.2.3"),
    descriptor.replace(commit, "f".repeat(40)),
    descriptor.replace(" 234 ", " 0 "),
    descriptor + "\ntrailing",
    descriptor
      .split(" ")
      .map((v, i) => (i === 3 ? "0".repeat(64) : v))
      .join(" "),
  ]) {
    writeFileSync(asset("release.txt"), wrong + "\n");
    assert.match(
      create(undefined, "no", seal()).stdout,
      /descriptor does not match/,
    );
  }
  writeFileSync(asset("release.txt"), descriptor + "\n");
  writeFileSync(asset("install.sh"), "touch unexpected\n", { mode: 0o700 });
  assert.match(
    create(undefined, "no", seal()).stdout,
    /targets another release/,
  );
  assert.match(create().stdout, /Unexpected checksums/);
  const after = seal();
  writeFileSync(asset(assets[1]), "changed archive");
  assert.match(create(undefined, "no", after).stdout, /changed after testing/);
  rmSync(asset(assets[0]));
  assert.match(create().stdout, /Unexpected release files/);
  symlinkSync(asset(assets[1]), asset(assets[0]));
  assert.match(create().stdout, /Missing or invalid asset/);
  writeFileSync(asset(".hidden"), "secret");
  assert.match(create().stdout, /Unexpected release files/);
  assert.ok(!existsSync(file("created")));
  assert.ok(!existsSync(asset("unexpected")));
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
