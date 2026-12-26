# Git workflow

## Develop a reviewable series

Start from the agreed base. Name branches for their purpose, for example
`feature/console-routing`, `fix/draft-recovery` or `docs/terminal-navigation`.
Use `refactor/`, `test/` or `poc/` for those scopes. Base a dependent branch
on its predecessor. Keep unrelated work separate.

Each commit should build and explain one reviewable change. Include its
tests and documentation. Use an imperative subject with a subsystem prefix,
then explain the problem, constraints and observable result.

```text
mainstage: keep pending exchanges out of summaries

A late answer can arrive after compaction. Stop at the first pending
exchange so the next request can still see the completed answer.
```

Review `git diff --cached` and `git diff --cached --check`. Use
`git commit -s` for the Developer Certificate of Origin sign-off under
your configured identity. Sign off only changes you can certify. Preserve
existing authorship and sign-offs. Omit assistant attribution. Cryptographic
signing uses `-S` on commits and merges and is separate from the sign-off.

For unpublished work, amend the owning tip or use `git commit --fixup`
and an interactive autosquash from the appropriate base. Check the resulting
trailers and retest. Put independent behavior in a new commit. Coordinate
any dependent branches before rewriting. Do not rewrite published history
without explicit approval.

## Integrate a stack

Use a clean, disposable rehearsal checkout first. Confirm the intended main
tip, signing key and dependency order. Save every original base and tip as
full object IDs **before** moving any branch. For a linear stack A then B,
the original base of B is the saved tip of A. Retain those IDs for inspection
and recovery. Check each range with `git log --reverse BASE..TIP`.

Repeat this sequence for one branch at a time. Set `branch`, `old_base`
and `old_tip` to the branch name and its saved IDs. The example assumes
local unpublished branches, OpenPGP signing and a linear series.

```sh
set -eu
test -z "$(git status --porcelain)"
git switch main
before=$(git rev-parse HEAD)
test "$(git rev-parse "$branch")" = "$old_tip"
git merge-base --is-ancestor "$old_base" "$old_tip"
git -c rebase.updateRefs=false rebase --no-fork-point --onto "$before" "$old_base" "$branch"
rebased=$(git rev-parse HEAD)
git merge-base --is-ancestor "$before" "$rebased"
test "$(git rev-list --count "$old_base..$old_tip")" = "$(git rev-list --count "$before..$rebased")"
git range-diff "$old_base..$old_tip" "$before..$rebased"
```

Inspect the range comparison before merging. For a pure restack check
`git diff --exit-code "$old_tip" "$rebased"` now. Continue in the same
shell only after reviewing any differences.

```sh
set -eu
test -z "$(git status --porcelain)"
test "$(git rev-parse "$branch")" = "$rebased"
git switch main
test "$(git rev-parse HEAD)" = "$before"
git -c gpg.format=openpgp merge --no-ff --no-edit -S --signoff "$branch"
test "$(git show -s --format=%P HEAD)" = "$before $rebased"
git verify-commit HEAD
git diff --exit-code "$rebased" HEAD
git show -s --format=%B HEAD
```

Check the sign-off before continuing. Stop on any
unexpected difference, missing signature, dropped commit or conflict.
Resolve or abort the current operation before continuing. Do not reset a
shared branch to recover from a failed rehearsal.

For a pure restack with no intervening content changes, compare each merged
tree with its original tip using `git diff --exit-code "$old_tip" HEAD`.
If main also changed, review the intended differences and rerun integration
tests. Use the new merge as the base of the next replay. Replaying from
the moved predecessor can accidentally include inherited commits.

## Check history

Inspect `git log --graph --oneline BASE..main` and plain
`git log --oneline BASE..main`. The first parent of each merge must be the
preceding main tip. Its second parent must contain only that branch's new
range above the same base. Check the number of merges, signatures, trailers
and final tree before publishing.

Plain logs can place adjacent merges together when committer timestamps
tie. When the plain log order matters, wait for the clock to advance beyond
the previous merge before replaying the next range. Check the actual log.
First-parent views intentionally omit branch commits. Hosting interfaces
can order by different dates. Use parent IDs to establish ancestry.

## Release separately

Only prepare a release when requested. First check that the
[README](../../README.md), its pictures and version examples,
[PLAN.md](../PLAN.md) and the description and topics of the GitHub repository
still describe the release. Commit corrections before the version change. The
description and topics are outside Git. A maintainer changes them with
`gh repo edit`.

Set `version` to the agreed exact SemVer without a leading v. Use a clean,
integrated main checkout. Run each block in order and stop on any error.
Use the same shell throughout.

```sh
set -eu
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
release_base=$(git rev-parse HEAD)
pnpm version:set "${version:?Set the approved version first}"
git add -- package.json tui/Cargo.toml tui/Cargo.lock
git diff --cached --check
git diff --cached
```

Check that only the expected package fields changed. Run the version tests,
rebuild the terminal and verify the release checks before committing.

```sh
set -eu
test "$(git branch --show-current)" = main
test "$(git rev-parse HEAD)" = "$release_base"
git diff --exit-code
git diff --cached --exit-code -- . ':!package.json' ':!tui/Cargo.toml' ':!tui/Cargo.lock'
git commit -S -s -m "release: Aeolus v$version"
release_commit=$(git rev-parse HEAD)
git verify-commit "$release_commit"
git show --stat "$release_commit"
```

## Publish a stable release

Review the signed commit. When authorized, push main to the GitHub
remote and check its CI results. If a follow-up commit is needed, review
and test the new main tip and use that commit as `release_commit`.

Prepare a Markdown file outside the checkout with a short summary, a
changelog since the last release and any upgrade steps. For state or
configuration changes, check the [compatibility evidence](compatibility.md#review-evidence)
and describe backup requirements and downgrade limits. Set `notes` to
the file path. The file becomes the signed tag annotation and the GitHub release
body. Git's default tag cleanup removes lines beginning with `#`, including
Markdown headings. Preserve the reviewed text with `--cleanup=verbatim`.

```sh
set -eu
test "$(git rev-parse HEAD)" = "$release_commit"
git verify-commit "$release_commit"
test -s "${notes:?Set the path to the reviewed release notes}"
git -c gpg.format=openpgp tag -s --cleanup=verbatim -F "$notes" "v$version" "$release_commit"
git verify-tag "v$version"
test "$(git rev-parse "v$version^{commit}")" = "$release_commit"
```

For tags, lowercase `-s` creates a signed annotated tag. Use an OpenPGP
key GitHub can verify. Publishing branches and tags requires separate
authorization. Push only the reviewed tag to the selected GitHub remote.

```sh
git push "${remote:?Set the GitHub remote name}" "refs/tags/v$version"
```

Creating a stable `vMAJOR.MINOR.PATCH` tag starts the
[release workflow](../../.github/workflows/release.yml). It first checks
that the [Android signing secrets](mobile-release.md#store-the-four-secrets)
exist, that the tagged commit is on main and that all three package versions
match. It runs the CI suites, the [Linux distribution checks](distribution.md)
and the [Android build](mobile-release.md#what-a-release-does) against that
commit, even when main already passed. After all of them succeed, it checks
the GitHub signature verification result, the signed annotation, the tested
assets and the current tag object. It publishes [exactly six files](distribution.md#stable-release-assets),
two Linux archives for each architecture, the APK and `SHA256SUMS`, with the release notes and
marks the release as latest. Existing releases are left intact.

Inspect the failed job before retrying. Rerun the workflow for a transient
failure with an unchanged tag. If a transfer expired, rerun all jobs.
If an upload left a draft, review its files and signature evidence before
taking any further action. Never move a published tag to deliver a fix.
