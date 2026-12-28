# Getting started

Install Aeolus on Linux and use Claude Code, Codex CLI or Antigravity CLI
to inspect a project. One [Fast model](configuration.md#configure-the-main-console)
routes your requests across all projects.

> [!WARNING]
> Project architects run Claude Code with `bypassPermissions`, Codex CLI with
> `danger-full-access` and approval policy `never`, and Antigravity CLI with
> `--dangerously-skip-permissions`. All can run commands
> and modify files accessible to your account without asking first.
> Choose a trusted checkout. A request to inspect files does not enforce
> [read-only access](../ARCHITECTURE.md#trust-boundary).

## Install a release

Use the [one-line installer](../../README.md#install-on-linux)
on Linux x86_64 or ARM64, or [install without a network](maintenance.md#install-without-a-network).
Run `~/.local/bin/aeolus --version` to check the installation. If needed,
add `export PATH="$HOME/.local/bin:$PATH"` to your shell profile.
The Web UI is included and initially disabled. You can enable it during
setup or later with [the web command](web.md).

## Prepare your clients

Install at least one architect CLI on your `PATH` and sign in to each
CLI you plan to use. For [Codex](profiles.md#codex-cli) or
[Antigravity](profiles.md#antigravity-cli), install Bubblewrap with Linux
user namespaces. Antigravity quota checks also require temporary overlay
support. Project tools such as Git and compilers remain local prerequisites
for the work that uses them.

Run `aeolus` in a terminal and follow [setup](setup.md). Select an architect
and configure Fast. If you choose a native Fast provider, use a supported
full model ID and the default login. Native Fast also needs Bubblewrap.
To use an API instead, have your endpoint, model and credential ready.
Review the settings before applying them. The terminal starts in NORMAL
mode after setup.

| Situation | Next step |
| --- | --- |
| No architect is installed | Install and sign in to one, then recheck or resume setup. Pi cannot fill this role. |
| Fast is missing or disabled | Run `aeolus setup console`. New work requires both roles, including work started from a subject. |
| No Pi, or no assignments | Leave execution optional. The architect can handle work directly. |
| You already use Pi | Run `aeolus pi status`, check a trusted path with `aeolus pi check PATH` and select it in `aeolus setup executor`. |
| You want Codex CLI to do assignments | Add an alias and sign in with [`aeolus codex login ALIAS`](delegation.md#use-codex-cli). It can use the same installation as the architect. |
| You chose private Pi | Select its managed path during setup. Configure a separate [alias login](delegation.md#use-pi-coding-agent) and assignments. |
| An executor is unavailable | Check `aeolus doctor`. Optional assignments can be omitted. A required policy needs usable assignments. |
| The daemon is already running | Review `aeolus status`. Apply changes with a restart when work is idle. |

Local checks cannot establish account access or available quota. Setup
never sends a model request. New work and provider usage checks may
contact the configured services.

## Build from source

Start in the Aeolus repository root, where `bin/aeolus`, `package.json`,
and `tui/` are present. Install Git, Node.js 24.12 or later, pnpm, and a
Rust toolchain that supports the 2024 edition. Follow the same
[client and setup instructions](#prepare-your-clients). Use
`./bin/aeolus` wherever this guide uses `aeolus`.

```sh
pnpm install --frozen-lockfile
cargo build --release --locked --manifest-path tui/Cargo.toml
./bin/aeolus --version
./bin/aeolus
```

With [Web access](web.md) enabled, the first start also
[builds the browser client](web.md#build-the-client-in-a-checkout). That needs
a few minutes and a network connection once.

If setup is incomplete, you can still inspect previous work, answer
pending questions and cancel active runs. Run `./bin/aeolus doctor` for
local diagnostics.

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

Later requests can call the project by the name of its folder. Work without
a project, such as a question about one of your machines, needs no directory.

## Return to your work

Press Ctrl+C to quit. The daemon keeps accepted work running. Aeolus saves
[unsent drafts](terminal.md#manage-a-subject) locally and restores them
when you reopen the same editor. It never submits them automatically.

Launch `aeolus` again and press `Space e`. On wide screens, press
Ctrl+H to focus the subject tree. Select a subject with `j` or `k`, then
press Enter to open its history.

Continue with [terminal navigation](terminal.md), use the
[command line](cli.md) to submit requests, or learn how to
[inspect an interrupted request](maintenance.md#recover-an-interrupted-request).

## Continue from a browser or phone

The browser and the Android app show the same conversations as the terminal,
grouped by project. There you can also [start a
conversation](web.md#start-a-conversation) in a folder that you pick from a list,
or in **General** if it needs no project files.
Both need [Web access](web.md#start-on-loopback), which is off by default. A
phone also needs an address that it can reach in your
[private network](mobile.md#prepare-the-daemon). Open that address in the
phone's browser or [install the Android app](mobile.md#install-on-android).
