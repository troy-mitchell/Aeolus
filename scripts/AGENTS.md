# Release tooling

Follow [the distribution rules](distribution/AGENTS.md) for binary
builds, installation and artifact validation.

## Browser client

`build-web.sh` exports the [app](../app/AGENTS.md#browser) to `web/` or to a
given directory. Keep the result a function of the inputs that
`src/core/web-client.ts` names. Unset every variable that a tool could read as
a switch for the export. The daemon never runs a build. The command line calls
the script through `src/cli/web-build.ts`.

- Decide and build under the lock on `.web.lock`. Look again after waiting for
  it. The kernel holds the lock, so never judge its age or delete the file.
  Close its descriptor for every tool.
- Replace only an earlier build or an empty directory, by renaming and only
  after the new one is complete. A failure, a signal and a killed script keep
  the earlier one or leave it where the next run restores it.
- Remove temporary directories of dead builds beside `web/` only. Another
  output directory can belong to a build of another checkout.
- Record nothing if the inputs changed meanwhile, and end with status 75.
- Keep one line for each step on standard output and the reason of a failure
  as the last line of standard error. The helper shows both.

## Version maintenance

Keep release metadata consistent across the Node and Rust packages.

- Validate the requested SemVer against Cargo's numeric limits.
- Check all three target matches before writing any file.
- Edit only the project entries in package.json, tui/Cargo.toml and tui/Cargo.lock.
- Keep release selection, commits and signing outside the setter.

## Verification

Run `node --test tests/set-version.test.ts tests/version.test.ts`.
Check malformed targets, repeated values and an unchanged dependency graph
in a disposable checkout. Leave the working version intact.
Run `node --test tests/web-build.test.ts tests/web-client.test.ts` and
`node app/tests/build.mjs EMPTY_DIRECTORY` after changing the web build.

See the [related guide](../docs/development/git-workflow.md) and [repository rules](../AGENTS.md).
