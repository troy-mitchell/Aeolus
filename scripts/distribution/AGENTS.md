# Linux distributions

Own the release layout, locked build inputs, launcher and installer. Keep
source startup independent. The CLI owns the behavior of both entry points.

- Build outside the checkout. Keep the installed tree relocatable and
  independent of the caller's PATH, loader, compiler and project.
- Keep settings, login, sessions and credentials out of the archive.
  Never replace another installation or silently change the active daemon.
- Build the browser client from the commit and record the licenses of the
  packages inside it. They have no other copy in the archive.
- Check artifacts in a clean Linux environment, including child processes.
  Use offline fixtures for users and providers. Never publish in a test.

See [the repository rules](../../AGENTS.md) and [test matrix](../../docs/development/testing.md).
