# Release tooling

Follow [the distribution rules](distribution/AGENTS.md) for binary
builds, installation and artifact validation.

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

See the [related guide](../docs/development/git-workflow.md) and [repository rules](../AGENTS.md).
