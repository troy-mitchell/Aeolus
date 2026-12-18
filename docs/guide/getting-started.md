# Getting started

Build Aeolus on Linux and use Claude Code, Codex CLI or Antigravity CLI to inspect a project.
Configure a [fast model](configuration.md#configure-the-main-console) for routing.

> [!WARNING]
> Project architects run Claude Code with `bypassPermissions`, Codex CLI with
> `danger-full-access` and approval policy `never`, and Antigravity CLI with
> `--dangerously-skip-permissions`. All can run commands
> and modify files accessible to your account without asking first.
> Choose a trusted checkout. A request to inspect files does not enforce
> [read-only access](../ARCHITECTURE.md#trust-boundary).

## Build from source

Start in the Aeolus repository root, where `bin/aeolus`, `package.json`,
and `tui/` are present. Install Git, Node.js 24.12 or later, pnpm, and a
Rust toolchain that supports the 2024 edition. Install at least one architect CLI on
your `PATH` and sign in to each CLI you plan to use.
For [Codex](profiles.md#codex-cli) or [Antigravity](profiles.md#antigravity-cli),
install Bubblewrap with Linux user namespaces. Antigravity quota checks
also require temporary overlay support.
Aeolus defaults to `claude`. To use `codex` or `agy` by default,
[configure the architect](configuration.md#configure-the-architect).

```sh
pnpm install --frozen-lockfile
cargo build --release --locked --manifest-path tui/Cargo.toml
./bin/aeolus --version
./bin/aeolus
```

The last command starts the local daemon if necessary and opens the
terminal in NORMAL mode. If you see **Console disabled**, check the
[console settings](configuration.md#configure-the-main-console) and restart
the daemon. You can still view and reply to existing subjects.

## Start a project conversation

Aeolus calls a conversation tied to a project directory a **subject**.
The main console has no working directory, so launching Aeolus from a
checkout does not select that project.

1. Press `i` and type `In ~/projects/example, find the test command and
   explain where it is defined.` Replace the example path with a trusted
   directory. Press Enter to submit.
2. The console routes your request and creates a subject when needed.
   Once it reports dispatch, press Ctrl+K and Enter to open the preview.
3. Press `p` to pin the preview. Press `H` to return to the console and
   `L` to return to the pinned conversation.
4. In the subject, press `i` and ask `Which tests cover startup?`
   The subject retains its directory and conversation.

Press `Space f` to inspect activity. Press `Space n` to see questions that
need a reply. Press the keys in sequence.

## Return to your work

Press Ctrl+C to quit. The daemon keeps accepted work running. Aeolus saves
[unsent drafts](terminal.md#manage-a-subject) locally and restores them
when you reopen the same editor. It never submits them automatically.

Launch `./bin/aeolus` again and press `Space e`. On wide screens, press
Ctrl+H to focus the subject tree. Select a subject with `j` or `k`, then
press Enter to open its history.

Continue with [terminal navigation](terminal.md), use the
[command line](cli.md) to submit requests, or learn how to
[inspect an interrupted request](maintenance.md#recover-an-interrupted-request).
