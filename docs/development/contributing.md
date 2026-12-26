# Contributing to Aeolus

Read the [repository rules](../../AGENTS.md) and local instructions on each
affected path. Use the [architecture map](../ARCHITECTURE.md) to find the
owner of the behavior and the relevant interface specification.

## Local setup

Use Linux, Git, Node.js 24.12 or later, pnpm and a Rust toolchain supporting
edition 2024. Run the following from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
cargo build --locked --manifest-path tui/Cargo.toml
./bin/aeolus --version
```

A daemon with Web access enabled gets its browser client
[built before it starts](../guide/web.md#build-the-client-in-a-checkout). Restart
it after changing `app/`, `client/` or `ui/`. The browser suite needs
`pnpm build:web` first, and the Node tests need no build.

For a browser or Android change, start with the
[shared design](client-design.md). Compare the rendered screens at
phone and desktop widths, then check native input and system navigation
with the [Android scenarios](testing.md#mobile-client).

The default tests use fixtures. See [getting started](../guide/getting-started.md)
before launching a configured client. Use disposable directories for
integration work. Running a project architect may modify files with the
permissions of the signed-in user.

## Change one behavior

1. State what a caller observes today, what should change and which existing
   behavior must survive. Check the [regression guide](regression-guide.md).
2. Trace the entry point, owner, persisted data and consumers. Review the
   current spec and tests before changing an interface. For persistent
   data and settings, record the [compatibility decision](compatibility.md#review-evidence).
   Resolve conflicts explicitly and keep the agreed scope small.
3. Reproduce failures locally. Change the owner and add a test that checks
   the outcome and failure path. For a module, verify registration, missing
   dependencies, disabled operation and disposal. For a client, inspect
   process lifetime and the permissions granted by its launch options.
4. Follow nearby formatting and types. Keep unrelated formatting out of the
   diff. Document the reason for a constraint close to its implementation.
5. Select checks from the [test matrix](testing.md). Update relevant guides,
   specs, help and local instructions with the behavior they describe.
   Keep a single source for each command, setting and interaction rule.

## Review

Review the staged diff and the entire branch against the base. Look for
stale adapters, unused options, accidental disclosure, changed defaults,
uncovered failure paths and duplicate actions. For independent review,
provide the base, scope, acceptance criteria and test evidence so a reviewer
can reproduce the findings without prior conversation.

Address findings in the owning change and repeat affected checks. Summarize
observable effects, tests, skipped cases and limitations. Follow the
[Git workflow](git-workflow.md) for submission and integration.
