# Continuous integration

Keep workflow defaults and all CI jobs read-only. Run pull request checks
without repository secrets or write access. Pin external actions to reviewed
commit IDs and record the major version next to each pin.

- Keep runtime and terminal results independent. Both need the daemon's
  locked dependencies because PTY tests launch the CLI.
- Keep models and architect commands on fixtures. Exclude live tests,
  subscription probes and personal profiles.
- Only the release build of the Android job may read the
  [signing key](../docs/development/mobile-release.md). Name its four
  secrets one by one. Never inherit them, and never pass them to another
  job, a pull request or an artifact.
- Keep Gradle builds out of pull requests. The App suite checks the app's
  lockfile, types, scripts and the browser client's build. Mobile builds the
  Android app on `test/mobile-*` branches and for a release.
- The iOS code is untested. Build and publish no iOS package.
- Use the commands in the [test matrix](../docs/development/testing.md).
  Report skipped capabilities and keep builds out of the source tree.
- Reuse the CI suites, both native Linux archive checks and the Android
  build for stable tags. Keep the x86_64 and ARM64 uploads separate until
  the publish job has checked each one.
  Transfer the tested assets by artifact ID and validate the checksums
  and the description in them before publishing exactly four archives, the
  APK and one checksum file. Only the final release job may
  request `contents: write`. Keep repository code, checkouts and package
  installation out of that job. Treat signed release notes as data.
- Expect every server to refuse for a while. Give each download a tool setting
  or `retry.sh` that outlasts it. Never repeat a build or a test this way.

## Verification

For workflow changes, run actionlint and exercise the suites with act in
a disposable checkout. Check job conditions, test discovery and runner
prerequisites. Confirm the new cases actually ran and investigate unexpected
skips. Distinguish local runner limitations from results on GitHub-hosted
runners. Exercise publication with a stub GitHub CLI and no token.
See the [repository rules](../AGENTS.md).
