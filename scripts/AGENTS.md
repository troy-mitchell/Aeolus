# Release tooling

Follow [the distribution rules](distribution/AGENTS.md) for binary
builds, installation and artifact validation.

## Browser client

`build-web.sh` exports the [app](../app/AGENTS.md#browser) to `web/` or to a
given directory. Keep the result a function of the inputs that
`src/core/web-client.ts` names. Replace only an earlier build, and only after
the new one is complete. The daemon never runs a build.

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
Run `node app/tests/build.mjs EMPTY_DIRECTORY` after changing the web build.

See the [related guide](../docs/development/git-workflow.md) and [repository rules](../AGENTS.md).
