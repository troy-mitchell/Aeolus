# Linux distribution

Build on an x86_64 Linux host with the development dependencies, Rust's
`x86_64-unknown-linux-musl` target, Bash, Python 3, curl, GNU tar, xz,
gzip and binutils. Docker is needed for the isolated smoke test.

```sh
pnpm install --frozen-lockfile --ignore-scripts
rustup component add rustfmt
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
client, translations and license. The optional Pi archive has its own
lockfile and runtime so changing Aeolus cannot switch a pinned executor.
The native Copilot quota reader and the local topic table are part of
the main build.

`scripts/build-web.sh` exports the browser client from `app/` into the archive's
`web/`. It installs the app's own lockfile in the checkout, without lifecycle
scripts. The packages inside the exported script are in no `node_modules` of
the archive. The build reads their names from the bundle's source map, puts
their license texts into `notices/browser/` and lists them in
`THIRD-PARTY-NOTICES`. It fails for a package without a license text. The
source map stays out of the archive.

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
native modules, Pi help, vector table, worker, daemon lifecycle, the
browser client's page with its script, their cache rules and notices, the
authorization boundary and license. The private Pi runs a routed
job and a revision against an in-container loopback server. Check that
its instruction and test tools load, activity and completion evidence
arrive, and the second turn includes the first reply. No live inference
is involved.
Project tools, native architect CLIs, credentials and optional sandbox
support still belong to the user.

## Stable release assets

The [release workflow](git-workflow.md#publish-a-stable-release) calls the
same read-only build on the tag. Only that caller asks for an artifact.
It passes the upload ID and the SHA-256 of `SHA256SUMS` to the publish
job. The job has no checkout. It checks the fixed file list, hashes, tag,
commit, installer descriptor and signed notes before uploading any files.
It never executes the incoming installer. The tag signs the annotation
and identifies the source commit. The checksums cover the release files
and are not a separate maintainer signature.

| File | Purpose |
| --- | --- |
| `aeolus-linux-x86_64.tar.gz` | CLI, daemon, TUI, browser and runtime |
| `aeolus-pi-linux-x86_64.tar.gz` | Optional private Pi and runtime |
| `install.sh` | Bootstrap pinned to this version and both archive hashes |
| `release.txt` | Version, commit, both hashes, Pi version and two space estimates in KiB |
| `SHA256SUMS` | Checksums for the other four files |

The release also carries the [mobile files](mobile-release.md#what-a-release-does)
with their own `SHA256SUMS-mobile`. The installer does not read them.

See [maintenance](../guide/maintenance.md) for offline installation,
upgrades and rollback. No additional Aeolus source bundle is built.
