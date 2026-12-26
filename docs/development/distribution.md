# Linux distribution

Build on Linux x86_64 or ARM64 with the development dependencies,
the matching Rust musl target, Bash, Python 3, curl, GNU tar, xz,
gzip and binutils. Docker is needed for the isolated smoke test.

```sh
pnpm install --frozen-lockfile --ignore-scripts
rustup component add rustfmt
rustup target add "$(uname -m)-unknown-linux-musl"
out=$(mktemp -d)
scripts/distribution/build.sh "$out"
scripts/distribution/smoke.sh "$out"
```

The default target matches the host. For a cross-build, install the other
Rust target and pass `arm64` or `x86_64` after the output path. ARM64 uses
`aarch64-unknown-linux-musl` in Rust and `arm64` in Node and archive names.
The build uses Rust's bundled linker and checks the architecture of each
ELF file. Run the smoke test on the target architecture before release.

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

Some source in this repository has a license of its own: the Markdown renderer
of the terminal and the masking rules in `src/contracts/redact.ts`. Their
license texts are next to the source. The build copies them into `notices/`
and lists them in `THIRD-PARTY-NOTICES`, because the emitted JavaScript has no
comments. It fails when one of them is missing.

Review `scripts/distribution/inputs.tsv` when changing runtime versions.
The Linux musl Node build comes from the Node.js unofficial-builds project.
Confirm its checksum against the release, review the exact Alpine packages,
and update the license inputs with the binaries. A populated
`AEOLUS_BUILD_CACHE` uses separate `x86_64/` and `aarch64/` directories
because Alpine packages share filenames across targets. The build verifies
every file before use. Store only reviewed inputs there.

`scripts/distribution/fetch.sh` fills the cache. It repeats a refused or
interrupted download for about four minutes and keeps only a file with the
expected checksum. The license texts are in `scripts/distribution/licenses/`,
so a build never waits for them. Their rows in `inputs.tsv` name the origin.
Replace both together. The workflows repeat the toolchain and package downloads
as well. Never repeat a build or a test to hide its failure.

Use separate Cargo and pnpm caches for offline builds. Both npm
dependency graphs are locked, installed for musl with lifecycle scripts
disabled and staged outside the checkout. Keep the Pi compatibility
checks synchronized with the flags used by the adapter.

The distribution workflow runs two independent jobs on pull requests
and pushes to main. Each job checks its runner architecture, builds
natively and runs the archives on the same machine. The smoke test
checks ELF interpreters, runs the terminal in a PTY, then starts an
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
same read-only builds on the tag. Only that caller asks for artifacts.
Each of the two jobs passes its own upload ID and the SHA-256 of its
`SHA256SUMS` to the publish job. That job has no checkout. It downloads both
into separate directories and checks each fixed file list, the hashes, tag,
commit, release description and signed notes before uploading any files.
Both builds must contain the same Pi version. It never executes an incoming file. The tag signs the annotation
and identifies the source commit. The checksums cover the release files
and are not a separate maintainer signature.

A release has exactly these six files:

| File | Purpose |
| --- | --- |
| `aeolus-linux-x86_64.tar.gz` | CLI, daemon, TUI, browser and runtime |
| `aeolus-pi-linux-x86_64.tar.gz` | Optional private Pi and runtime |
| `aeolus-linux-arm64.tar.gz` | The same as the first one for ARM64 |
| `aeolus-pi-linux-arm64.tar.gz` | The same as the second one for ARM64 |
| `aeolus-android.apk` | [Android app](mobile-release.md#what-a-release-does). The installer never downloads it |
| `SHA256SUMS` | Description of the release and the checksums of the other five files |

The comments at the start of `SHA256SUMS` describe the release. `sha256sum`
skips them.

```text
# aeolus-release 1
# version X.Y.Z
# commit <40 hexadecimal digits>
# pi X.Y.Z
# size aeolus-linux-x86_64.tar.gz <KiB>
# size aeolus-pi-linux-x86_64.tar.gz <KiB>
# size aeolus-linux-arm64.tar.gz <KiB>
# size aeolus-pi-linux-arm64.tar.gz <KiB>
<sha256>  aeolus-linux-x86_64.tar.gz
<sha256>  aeolus-pi-linux-x86_64.tar.gz
<sha256>  aeolus-linux-arm64.tar.gz
<sha256>  aeolus-pi-linux-arm64.tar.gz
<sha256>  aeolus-android.apk
```

The first line names the format. The version, the commit and the Pi version
appear once, and so does each file. A size is the free space that an archive
and its contents need. Each build writes the file for its two archives. The
publish job compares both with the tag, the commit and the archives, joins
them and adds the APK as its last step.

[The installer](../../install.sh) refuses a missing, repeated or malformed
record and a file name with a path. It selects the two archives of the
machine by their exact names and says so if a release has none for it. It
ignores unknown keys and other archives, so a later release can add both.
Change the number in the first line only when an installer that
does not know the new format must stop. Installed versions use the installer
in their own archive, so they need the [installation command](../../README.md#install-on-linux)
once after such a change.

The installer is no release file. The README runs the one on main, and each
archive contains the one of its commit. Before a merge that changes it, run
`node --test tests/installer.test.ts` in a checkout with tags. v0.1.6 has
`release.txt` and its own `install.sh` instead of the comments. The installer
still reads that format, and the published files of v0.1.6 stay unchanged.
Each installed version keeps the description in `.aeolus-release` as one
line with the seven fields of `release.txt`, which lets v0.1.6 and later
versions switch to each other.

The README, the installer, the client and the notices in the archives carry
the address of the repository. Change all of them when it moves. A redirect
from a former name ends as soon as somebody else registers that name, who
could then serve the installer. `tests/release.test.ts` refuses a second
address. Only the fixture of v0.1.6 keeps the one that release asks for.

See [maintenance](../guide/maintenance.md) for offline installation,
upgrades and rollback. No additional Aeolus source bundle is built.
