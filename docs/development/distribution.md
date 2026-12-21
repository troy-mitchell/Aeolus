# Linux distribution

Build on an x86_64 Linux host with the development dependencies, Rust's
`x86_64-unknown-linux-musl` target, Bash, Python 3, curl, GNU tar, xz,
gzip and binutils. Docker is needed for the isolated smoke test.

```sh
pnpm install --frozen-lockfile
rustup target add x86_64-unknown-linux-musl
out=$(mktemp -d)
scripts/distribution/build.sh "$out"
scripts/distribution/smoke.sh "$out"
```

Both archives contain a static launcher, a private Node executable and
its musl interpreter and C++ libraries. The launcher resolves its own
installation directory. It never adds these libraries to the user's
shell or puts a private Node or Pi on PATH. The main archive adds the
static terminal, emitted JavaScript, production dependencies, browser
assets, translations and license. The optional Pi archive has its own
lockfile and runtime so changing Aeolus cannot switch a pinned executor.
The native Copilot quota reader and the local topic table are part of
the main build.

Review `scripts/distribution/inputs.tsv` when changing runtime versions.
The Linux musl Node build comes from the Node.js unofficial-builds project.
Confirm its checksum against the release, review the exact Alpine packages,
and update the license inputs with the binaries. A populated
`AEOLUS_BUILD_CACHE` avoids downloading those files. The build verifies
every file before use. Store only reviewed inputs there. Use separate
Cargo and pnpm caches for offline builds. Both npm dependency graphs are
locked, installed for musl with lifecycle scripts disabled and staged
outside the checkout. Keep the Pi compatibility checks synchronized with
the flags used by the adapter.

The distribution job runs on pull requests and pushes to main. The smoke
test checks ELF interpreters, runs the terminal in a PTY, then starts an
unprivileged container with an empty root, no network and only the two
read-only packages and a temporary home. It checks the manifest, CLI,
native modules, Pi help, vector table, worker, daemon lifecycle, Web UI
assets, authorization boundary and license. It performs no live inference.
Project tools, native architect CLIs, credentials and optional sandbox
support still belong to the user.
