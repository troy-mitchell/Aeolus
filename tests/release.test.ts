import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "yaml";

function workflow(name: string) {
  return parse(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
}

const ci = workflow("ci");
const dist = workflow("distribution");
const mobile = workflow("mobile");
const core = "aeolus-linux-x86_64.tar.gz";
const pi = "aeolus-pi-linux-x86_64.tar.gz";
const arm = ["aeolus-linux-arm64.tar.gz", "aeolus-pi-linux-arm64.tar.gz"];
const phone = "aeolus-android.apk";
const sums = "SHA256SUMS";
const secrets = [
  "AEOLUS_ANDROID_KEYSTORE_BASE64",
  "AEOLUS_ANDROID_KEYSTORE_PASSWORD",
  "AEOLUS_ANDROID_KEY_ALIAS",
  "AEOLUS_ANDROID_KEY_PASSWORD",
];
const release = workflow("release");
const { prepare, publish } = release.jobs;
const publication = publish.steps.at(-1);
const check = prepare.steps.find(
  (step: { id?: string }) => step.id === "check",
);
const tag = "v1.12.3";
const notes =
  "Release summary.\n\n## Changelog\n\n- Keep `code` and $(touch unexpected) as text.\n";

test("only new stable tags can publish after every read-only job", () => {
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
  assert.deepEqual(release.jobs.mobile, {
    needs: "prepare",
    uses: "./.github/workflows/mobile.yml",
    with: { release: true },
    secrets: Object.fromEntries(
      secrets.map((name) => [name, "${{ secrets." + name + " }}"]),
    ),
  });
  assert.deepEqual(publish.needs, ["prepare", "ci", "distribution", "mobile"]);
  assert.equal(publish.if, undefined);
  for (const flow of [ci, dist, mobile, release]) {
    assert.deepEqual(flow.permissions, { contents: "read" });
    for (const job of Object.values(flow.jobs) as { permissions?: unknown }[]) {
      if (job !== publish) assert.equal(job.permissions, undefined);
    }
  }
  assert.deepEqual(publish.permissions, { contents: "write" });
  assert.equal(publish.steps.length, 4);
  assert.ok(publication.run);
});

test("the release consumes two distinct native Linux jobs by artifact ID and digest", () => {
  assert.deepEqual(dist.on.push, { branches: ["main"] });
  assert.ok("pull_request" in dist.on && "workflow_dispatch" in dist.on);
  assert.deepEqual(dist.on.workflow_call.inputs.upload, {
    type: "boolean",
    default: false,
  });
  for (const [id, runner, machine, prefix, index, dir] of [
    ["package", "ubuntu-latest", "x86_64", "", 0, "dist"],
    ["arm64", "ubuntu-24.04-arm", "aarch64", "arm64_", 1, "arm64"],
  ] as const) {
    const job = dist.jobs[id];
    assert.equal(job["runs-on"], runner);
    assert.equal(job.env.MACHINE, machine);
    const { steps, outputs } = job;
    const upload = steps.at(-1);
    const download = publish.steps[index];
    assert.match(steps[2].run, /test "\$\(uname -m\)" = "\$MACHINE"/);
    assert.match(
      steps[2].run,
      /rustup target add "\$MACHINE-unknown-linux-musl"/,
    );
    assert.equal(steps.at(-2).id, "verify");
    assert.match(steps.at(-2).run, /distribution\/smoke\.sh/);
    assert.equal(upload.if, "inputs.upload");
    assert.match(upload.uses, /^actions\/upload-artifact@[a-f0-9]{40}$/);
    assert.ok(upload.with.name.includes("${{ env.MACHINE }}"));
    assert.equal(upload.with["if-no-files-found"], "error");
    assert.equal(outputs.artifact, "${{ steps.upload.outputs.artifact-id }}");
    assert.equal(outputs.checksum, "${{ steps.verify.outputs.checksum }}");
    for (const key of ["artifact", "checksum"])
      assert.equal(
        dist.on.workflow_call.outputs[prefix + key].value,
        "${{ jobs." + id + ".outputs." + key + " }}",
      );
    assert.match(download.uses, /^actions\/download-artifact@[a-f0-9]{40}$/);
    assert.equal(
      download.with["artifact-ids"],
      "${{ needs.distribution.outputs." + prefix + "artifact }}",
    );
    assert.equal(download.with.path, "${{ runner.temp }}/" + dir);
    assert.equal(download.with["digest-mismatch"], "error");
    assert.equal(
      publication.env[prefix.toUpperCase() + "CHECKSUM"],
      "${{ needs.distribution.outputs." + prefix + "checksum }}",
    );
  }
});

test("the release downloads the APK its job checked and no other mobile file", () => {
  const { with: input, uses } = publish.steps[2];
  assert.equal(uses, publish.steps[0].uses);
  assert.equal(input["digest-mismatch"], "error");
  assert.equal(
    input["artifact-ids"],
    "${{ needs.mobile.outputs.android_artifact }}",
  );
  assert.equal(
    publication.env.APK_CHECKSUM,
    "${{ needs.mobile.outputs.android_checksum }}",
  );
  // The iOS code is untested, so nothing builds or publishes it.
  assert.deepEqual(Object.keys(mobile.jobs), ["android"]);
  assert.deepEqual(
    mobile.on.workflow_call.outputs,
    Object.fromEntries(
      ["artifact", "checksum"].map((key) => [
        "android_" + key,
        { value: "${{ jobs.android.outputs." + key + " }}" },
      ]),
    ),
  );
  const { steps, outputs } = mobile.jobs.android;
  assert.equal(outputs.artifact, "${{ steps.upload.outputs.artifact-id }}");
  assert.equal(outputs.checksum, "${{ steps.checksum.outputs.checksum }}");
  const ids = steps.map((step: { id?: string }) => step.id);
  assert.ok(ids.indexOf("checksum") > 0);
  assert.equal(ids.indexOf("upload"), ids.indexOf("checksum") + 1);
  const upload = steps[ids.indexOf("upload")];
  assert.equal(upload.with.path, "${{ runner.temp }}/dist/");
  assert.equal(upload.with["if-no-files-found"], "error");
});

test("only the release build of the Android job can read the signing key", () => {
  assert.deepEqual(mobile.on.push, { branches: ["test/mobile-*"] });
  assert.equal(mobile.on.pull_request, undefined);
  assert.deepEqual(mobile.on.workflow_call.inputs.release, {
    type: "boolean",
    default: false,
  });
  assert.deepEqual(Object.keys(mobile.on.workflow_call.secrets), secrets);
  const { steps } = mobile.jobs.android;
  const signing = steps.filter((step: object) =>
    JSON.stringify(step).includes("secrets."),
  );
  assert.equal(signing.length, 1);
  assert.equal(signing[0].if, "inputs.release");
  assert.deepEqual(
    Object.values(signing[0].env),
    secrets.map((name) => "${{ secrets." + name + " }}"),
  );
  const test = steps.find((step: { run?: string }) =>
    step.run?.includes("keytool"),
  );
  assert.equal(test.if, "${{ !inputs.release }}");
  // No other step or job names a secret, whatever its condition.
  const named = (part: object) =>
    JSON.stringify(part).match(/\bsecrets\b|inherit/g)?.length ?? 0;
  assert.equal(named(mobile.jobs), secrets.length);
  for (const part of [ci, dist, publish]) assert.equal(named(part), 0);
});

test("a release stops at once and names each missing signing secret", () => {
  const [first] = prepare.steps;
  assert.deepEqual(
    first.env,
    Object.fromEntries(
      secrets.map((name) => [name, "${{ secrets." + name + " != '' }}"]),
    ),
  );
  const run = (missing: string[]) =>
    spawnSync("bash", ["-e", "-c", first.run], {
      env: {
        PATH: process.env.PATH,
        ...Object.fromEntries(
          secrets.map((name) => [name, String(!missing.includes(name))]),
        ),
      },
      encoding: "utf8",
    });
  assert.equal(run([]).status, 0);
  for (const missing of [...secrets.map((name) => [name]), secrets]) {
    const result = run(missing);
    assert.equal(result.status, 1);
    assert.equal(
      result.stdout,
      `::error::Missing repository secrets: ${missing.join(" ")}. See docs/development/mobile-release.md.\n`,
    );
    assert.ok(existsSync("docs/development/mobile-release.md"));
  }
});

test("the release key exists only during the Android build, privately", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "aeolus-signing-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { steps } = workflow("mobile").jobs.android;
  const step = steps.find(
    (step: { if?: string }) => step.if === "inputs.release",
  );
  mkdirSync(join(cwd, "app/scripts"), { recursive: true });
  writeFileSync(
    join(cwd, "app/scripts/build-android.sh"),
    `#!/bin/bash
stat -c %a "$AEOLUS_ANDROID_KEYSTORE"
cat "$AEOLUS_ANDROID_KEYSTORE"
echo "/\${KEYSTORE_BASE64-unset}/$AEOLUS_ANDROID_KEY_ALIAS/$1"
exit "$RESULT"
`,
    { mode: 0o700 },
  );
  const run = (encoded: string, result = "0") => {
    const done = spawnSync("bash", ["-e", "-c", step.run], {
      cwd,
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: cwd,
        KEYSTORE_BASE64: encoded,
        AEOLUS_ANDROID_KEY_ALIAS: "example",
        RESULT: result,
      },
      encoding: "utf8",
    });
    assert.deepEqual(readdirSync(cwd), ["app"]);
    return done;
  };
  const key = Buffer.from("synthetic key").toString("base64");
  for (const result of ["0", "7"]) {
    const done = run(key, result);
    assert.equal(done.status, Number(result));
    assert.equal(done.stdout, `600\nsynthetic key/unset/example/${cwd}/dist\n`);
  }
  assert.match(run("").stdout, /Missing AEOLUS_ANDROID_KEYSTORE_BASE64/);
  const invalid = run("not base64!");
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, "");
  // A cancelled build leaves its files to a step that always runs.
  const cleanup = steps.find((step: { if?: string }) => step.if === "always()");
  assert.ok(steps.indexOf(cleanup) > steps.indexOf(step));
  for (const name of ["release.keystore", "test.keystore"])
    writeFileSync(join(cwd, name), "key");
  spawnSync("bash", ["-e", "-c", cleanup.run], {
    env: { PATH: process.env.PATH, RUNNER_TEMP: cwd },
  });
  assert.deepEqual(readdirSync(cwd), ["app"]);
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
  const hash = (path: string) =>
    createHash("sha256").update(readFileSync(path)).digest("hex");
  // The files that one of the two Linux jobs hands over.
  const linux = (
    dir: string,
    [core, pi]: string[],
    [coreSize, piSize]: number[],
  ) => {
    mkdirSync(file(dir));
    const asset = (name: string) => file(dir + "/" + name);
    // Give the archives contents that would show if anything ran them.
    writeFileSync(asset(core), `#!/bin/sh\ntouch unexpected\n# ${dir}\n`, {
      mode: 0o700,
    });
    writeFileSync(asset(pi), "pi " + dir);
    const description = `# aeolus-release 1
# version ${tag.slice(1)}
# commit ${commit}
# pi 1.9.1
# size ${core} ${coreSize}
# size ${pi} ${piSize}
${hash(asset(core))}  ${core}
${hash(asset(pi))}  ${pi}
`;
    const describe = (text = description) => {
      writeFileSync(asset(sums), text);
      return hash(asset(sums));
    };
    return { asset, describe, description, checksum: describe() };
  };
  const { asset, describe, description, checksum } = linux(
    "dist",
    [core, pi],
    [234, 123],
  );
  const arm64 = linux("arm64", arm, [345, 67]);
  mkdirSync(file("mobile"));
  writeFileSync(file("mobile/" + phone), "apk");
  const apk = hash(file("mobile/" + phone));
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
  "release create") test "$PWD" = "$HOME/release" && printf '%s\\n' "$@" > "$HOME/created" ;;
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
  const create = (
    live = object,
    exists = "no",
    digest = checksum,
    built: Record<string, string> = {},
  ) => {
    // The job moves the files, and each attempt has a runner of its own.
    for (const [name, dir] of [
      [core, "dist/"],
      [pi, "dist/"],
      ...arm.map((name) => [name, "arm64/"]),
      [phone, "mobile/"],
    ])
      if (existsSync(file("release/" + name)))
        renameSync(file("release/" + name), file(dir + name));
    rmSync(file("release"), { recursive: true, force: true });
    writeFileSync(file("response.json"), JSON.stringify(response));
    return run(publication.run, {
      GITHUB_REF_NAME: tag,
      GITHUB_REPOSITORY: "example/project",
      RUNNER_TEMP: cwd,
      COMMIT: commit,
      TAG_OBJECT: object,
      LIVE_TAG: live,
      EXISTS: exists,
      CHECKSUM: digest,
      ARM64_CHECKSUM: arm64.checksum,
      APK_CHECKSUM: apk,
      ...built,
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
    describe,
    description,
    checksum,
    arm64,
    apk,
  };
}

test("release preserves signed Markdown as data and publishes exactly six files", (t) => {
  const { file, commit, object, preflight, create, apk, ...f } = fixture(t);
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
    core,
    pi,
    ...arm,
    phone,
    sums,
  ]);
  assert.deepEqual(
    readdirSync(file("release")).sort(),
    [sums, phone, core, pi, ...arm].sort(),
  );
  // One description of the release, then the sizes and hashes of both pairs.
  const lines = (text: string) => text.trimEnd().split("\n");
  const [x86, other] = [f.description, f.arm64.description].map(lines);
  assert.deepEqual(lines(readFileSync(file("release/" + sums), "utf8")), [
    ...x86.slice(0, 6),
    ...other.slice(4, 6),
    ...x86.slice(6),
    ...other.slice(6),
    `${apk}  ${phone}`,
  ]);
  assert.equal(readFileSync(file("release.md"), "utf8"), notes);
  assert.ok(!existsSync(file("unexpected")));
  assert.ok(!existsSync(file("release/unexpected")));
});

test("publish rejects replaced, missing, extra and linked assets without executing them", (t) => {
  const { file, asset, create, describe, description, commit, apk } =
    fixture(t);
  const hash = "0".repeat(64);
  for (const [from, to] of [
    [tag.slice(1), "1.2.3"],
    [commit, "f".repeat(40)],
    [core + " 234", core + " 0"],
    [core + " 234", core + " 234 "],
    [core + " 234", core + " 10000000"],
    ["# size " + pi + " 123\n", ""],
    ["# pi 1.9.1", "# pi latest"],
    ["# pi 1.9.1\n", "# pi 1.9.1\n# pi 1.9.2\n"],
    ["# aeolus-release 1", "# aeolus-release 2"],
    ["# commit", "# channel stable\n# commit"],
    [/[0-9a-f]{64}(?=  aeolus-pi)/, hash],
    [/$/, hash + "  ../" + core + "\n"],
    [/$/, `${apk}  ${phone}\n`],
    [/\n$/, ""],
  ] as [string | RegExp, string][]) {
    const wrong = description.replace(from, to);
    assert.notEqual(wrong, description);
    const { status, stdout } = create(undefined, "no", describe(wrong));
    assert.notEqual(status, 0, wrong);
    assert.match(
      stdout,
      /does not describe the tested tag|lacks the Pi version or a size/,
    );
  }
  assert.match(create().stdout, /Unexpected checksums/);
  describe();
  writeFileSync(asset(pi), "changed archive");
  assert.match(create().stdout, /does not describe the tested tag/);
  rmSync(asset(core));
  assert.match(create().stdout, /Unexpected release files/);
  symlinkSync(asset(pi), asset(core));
  assert.match(create().stdout, /Missing or invalid asset/);
  // Files of the earlier release format are extra files now.
  for (const extra of [".hidden", "install.sh", "release.txt"]) {
    writeFileSync(asset(extra), "secret");
    assert.match(create().stdout, /Unexpected release files/);
    rmSync(asset(extra));
  }
  assert.ok(!existsSync(file("created")));
  for (const place of ["dist/", "release/", ""])
    assert.ok(!existsSync(file(place + "unexpected")));
});

test("publish rejects ARM64 files that differ from the tag, the job or the other pair", (t) => {
  const { file, create, checksum, arm64 } = fixture(t);
  const { asset, describe, description } = arm64;
  const refused = (reason: RegExp, digest = arm64.checksum) => {
    const result = create(undefined, "no", undefined, {
      ARM64_CHECKSUM: digest,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, reason);
    for (const name of ["created", "release", "unexpected"])
      assert.ok(!existsSync(file(name)), name);
  };
  refused(/Unexpected checksums/, checksum);
  refused(/Unexpected checksums/, "");
  for (const [from, to] of [
    [tag.slice(1), "1.2.3"],
    // The other architecture under the names of this one.
    [/arm64/g, "x86_64"],
    [arm[0] + " 345", arm[0] + " 0"],
  ] as [string | RegExp, string][])
    refused(
      /does not describe the tested tag|lacks the Pi version or a size/,
      describe(description.replace(from, to)),
    );
  refused(
    /contain different Pi versions/,
    describe(description.replace("# pi 1.9.1", "# pi 1.9.2")),
  );
  describe();
  const pi = readFileSync(asset(arm[1]));
  writeFileSync(asset(arm[1]), "changed Pi");
  refused(/does not describe the tested tag/);
  rmSync(asset(arm[1]));
  refused(/Unexpected release files/);
  symlinkSync(asset(arm[0]), asset(arm[1]));
  refused(/Missing or invalid asset/);
  rmSync(asset(arm[1]));
  writeFileSync(asset(arm[1]), pi);
  writeFileSync(asset(".extra"), "unexpected");
  refused(/Unexpected release files/);
  rmSync(asset(".extra"));
  assert.equal(create().status, 0);
});

test("publish rejects changed, missing, extra and linked mobile files", (t) => {
  const { file, create } = fixture(t);
  const apk = file("mobile/" + phone);
  const refused = (reason: RegExp, built?: Record<string, string>) => {
    const result = create(undefined, "no", undefined, built);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, reason);
  };
  const changed = /The APK changed after the build/;
  refused(changed, { APK_CHECKSUM: "" });
  refused(changed, { APK_CHECKSUM: "0".repeat(64) });
  writeFileSync(apk, "another key");
  refused(changed);
  writeFileSync(apk, "");
  refused(/Missing or invalid APK/);
  writeFileSync(apk, "apk");
  writeFileSync(file("mobile/.hidden"), "secret");
  refused(/Unexpected mobile files/);
  rmSync(file("mobile/.hidden"));
  rmSync(apk);
  refused(/Unexpected mobile files/);
  const other = file("mobile/aeolus-android-test.apk");
  writeFileSync(other, "disposable key");
  refused(/Missing or invalid APK/);
  rmSync(other);
  // The right contents behind a link are refused as well.
  writeFileSync(file("elsewhere"), "apk");
  symlinkSync(file("elsewhere"), apk);
  refused(/Missing or invalid APK/);
  assert.ok(!existsSync(file("created")));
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

// A former account name can be registered by anybody, who would then serve
// the installer behind each address that still uses it.
test("every address of the repository uses its current name", () => {
  const found = execFileSync(
    "git",
    [
      ...["grep", "-IoiE", "github(usercontent)?\\.com[/:][^/ ]+/aeolus"],
      // The client of v0.1.6 asks for the former name.
      ...["--", ".", ":!tests/releases.ts"],
    ],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .map((line) => line.split(/:(.*)/));
  const names = found.map(([, address]) => address.split(/[/:]/, 2)[1]);
  assert.deepEqual([...new Set(names)], ["troy-mitchell"]);
  const files = new Set(found.map(([file]) => file));
  for (const file of [
    ...["README.md", "install.sh", "client/environment.js"],
    "scripts/distribution/tree.py",
  ])
    assert(files.has(file), file);
});

// A phone installs an update only over the same ID.
test("the app, its build checks and its scenarios use the one published ID", () => {
  const id = "io.github.troymitchell.aeolus";
  const app = createRequire(import.meta.url)("../app/app.config.js");
  assert.equal(app.android.package, id);
  assert.equal(app.ios.bundleIdentifier, id);
  const found = execFileSync(
    "git",
    ["grep", "-IoiE", "io\\.github\\.[a-z0-9_.-]+\\.aeolus"],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .map((line) => line.split(":", 2));
  assert.deepEqual([...new Set(found.map(([, name]) => name))], [id]);
  const files = new Set(found.map(([file]) => file));
  for (const file of [
    ...["app/scripts/build-android.sh", "app/scripts/build-ios.sh"],
    ...["app/tests/emulator.mjs", "app/tests/flow.yaml"],
  ])
    assert(files.has(file), file);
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
