# Linux distributions

Own the release layout, locked build inputs, launcher and
[installer](../../install.sh). Keep source startup independent. The CLI owns
the behavior of both entry points.

- Build outside the checkout. Keep the installed tree relocatable and
  independent of the caller's PATH, loader, compiler and project.
- Keep settings, login, sessions and credentials out of the archive.
  Never replace another installation or silently change the active daemon.
- Keep one installer at the repository root. The README runs it from main, so
  it must read the format of every published release that has archives. The
  archive carries the same file for `aeolus update`.
- Read a release description as data. Refuse it at the first doubt, before
  any archive is downloaded.
- Build the browser client from the commit and record the licenses of the
  packages inside it. They have no other copy in the archive.
- Download as little as possible and only through `fetch.sh`. Keep texts that
  belong to an input in `licenses/`, with their origin and checksum.
- Check artifacts in a clean Linux environment, including child processes.
  Use offline fixtures for users and providers. Never publish in a test.
- Check both x86_64 and ARM64 when changing the runtime or native packages.
  Keep each target's inputs separate and run the archives on that target.

See [the repository rules](../../AGENTS.md) and [test matrix](../../docs/development/testing.md).
