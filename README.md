# Aeolus

English · [日本語](jp-readme.md)

**A Linux terminal and browser workspace for coordinating coding agents across projects.**

[Getting started](docs/guide/getting-started.md) · [Configuration](docs/guide/configuration.md) · [Architecture](docs/ARCHITECTURE.md) · [Release scope](docs/PLAN.md)

Aeolus brings project conversations into one console. Ask an agent to trace
a failing test in one repository, start a review in another, and return to
either conversation when it needs your input. A local daemon keeps work
running when you close a client. The optional [browser workspace](docs/guide/web.md)
works on a desktop or phone. A native [mobile app](docs/guide/mobile.md)
for Android offers the same conversations. The interfaces default to English
and support [Simplified Chinese](docs/guide/configuration.md#interface-language).

> [!NOTE]
> The iOS code in this repository is **untested**. There is no iOS package.

## How it works

- **One console, multiple projects.** Send overlapping requests and follow
  each reply in context. Each project conversation keeps its own directory,
  history, and native agent session.
- **Concurrent conversations.** Run several sessions in the same directory
  or Git checkout. They share files and keep separate histories. Coordinate
  edits and commits or use [separate worktrees](docs/specs/09-workspaces.md).
- **Optional delegation.** The architect can work directly or hand a task
  through MCP to Pi Coding Agent or a configured command, then review
  the report before continuing. [Executor routing](docs/guide/executor-routing.md)
  can choose a platform by model, allowance, health and local policy.
  Check GitHub Copilot usage, New API subscriptions and wallet balances
  or add a [local reader](docs/guide/executor-routing.md#local-command).
- **Task continuity.** Enable [priority-based handoff](docs/guide/configuration.md#automatic-quota-handoff)
  to switch at a safe boundary or wait for quota. Each architect resumes
  its own session with [recent evidence and searchable history](docs/specs/11-task-continuity.md#assemble-the-next-request-locally). Configure [architect
  effort](docs/guide/configuration.md#architect-reasoning-effort) independently
  of [executor effort](docs/guide/executor-routing.md#executor-reasoning-effort).
- **Persistent history.** Reconnect to inspect progress, answer pending
  questions, or resume a conversation after its native session rotates.

Aeolus is in development for single-user Linux environments. The
console routes project requests to Claude Code, Codex CLI or
[Antigravity CLI](docs/guide/configuration.md#antigravity-cli) (`agy`). Configure
[a fast model and at least one architect](docs/guide/configuration.md)
before starting new work. You can [pin a model per architect](docs/guide/configuration.md#per-architect-models)
without changing the default client. Check [remaining quota](docs/guide/cli.md#inspect-architect-quota)
with `Space u`, including separate Gemini and Claude/GPT pools for `agy`.

> [!WARNING]
> Project architects run Claude Code with `bypassPermissions`, Codex CLI with
> `danger-full-access` and approval policy `never`, and Antigravity CLI with
> `--dangerously-skip-permissions`. All can run commands
> and modify files with your account's permissions without asking first.
> Delegated executors, project hooks, extensions, configured MCP servers and
> local routing scripts can also run with your account's permissions.
> For a [home-directory project](docs/guide/profiles.md#claude-code),
> Claude Code may also need Bubblewrap to isolate personal settings.
> Use a trusted environment and review the
> [trust boundary](docs/ARCHITECTURE.md#trust-boundary).

## Install on Linux

This installs the [latest stable release](https://github.com/troy-mitchell/Aeolus/releases/latest)
for your user. It selects the packages for x86_64 or ARM64 by itself:

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh
```

To include a private Pi executor, use this command instead. It leaves
any Pi already on your PATH and its personal profile alone.

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --with-pi
```

To choose a release, starting with v0.1.6, name its version. v0.1.6 has
packages for x86_64 only. ARM64 needs a later release or a
[build from source](docs/guide/getting-started.md#build-from-source).

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --version 0.1.6
```

[The installer](install.sh) checks every archive before it switches the
active version. Later versions update with `aeolus update`. From v0.1.6, run
the command above once instead, because [its updater](docs/guide/maintenance.md#update-from-v016)
cannot read newer releases. The installer uses `~/.local/bin`. Add it to your PATH if needed. The
package includes the daemon, TUI, Web UI and private runtime. Aeolus
needs no system Node.js, glibc, Rust or pnpm. See [installation
requirements and offline verification](docs/guide/maintenance.md#manage-an-installed-build)
before running a downloaded script.

1. Install and sign in to at least one supported architect CLI.
2. Run `aeolus`. [Setup](docs/guide/setup.md) requires an architect and
   a Fast model for the shared console. Use a compatible endpoint or
   a supported local client. Both roles can use the same native client.
3. Run `aeolus doctor` to check local requirements. Add a private Pi later
   with `aeolus install pi` or [select your own Pi](docs/guide/delegation.md#use-pi-coding-agent).
   With no configured executor, the architect can work directly.

## User guide

| Guide | Topics |
| --- | --- |
| [Getting started](docs/guide/getting-started.md) | Install a release or build from source and start your first conversation |
| [Setup](docs/guide/setup.md) | Configure required roles, optional executors and browser access interactively or from JSON |
| [Configuration](docs/guide/configuration.md) | Configure models, credentials, and local storage |
| [Agent profiles](docs/guide/profiles.md) | Separate console skills from shared project instructions, skills and MCP servers |
| [Browser](docs/guide/web.md) | Connect a phone, manage remembered browsers and change preferences |
| [Mobile app](docs/guide/mobile.md) | Install the Android app and connect it to the daemon |
| [Terminal](docs/guide/terminal.md) | Navigate subjects, pin tabs, and copy text |
| [Command line](docs/guide/cli.md) | Submit tasks, inspect runs, and manage the daemon |
| [Delegation](docs/guide/delegation.md) | Configure Pi or a command and assign work categories |
| [Executor routing](docs/guide/executor-routing.md) | Inspect balances and select models across platforms with shared allowances |
| [Updates and recovery](docs/guide/maintenance.md) | Check versions, update or roll back an installation, and recover interrupted work |

## Development

Start with [contributing](docs/development/contributing.md) and the
[repository rules](AGENTS.md). Use the [test matrix](docs/development/testing.md)
to select checks and the [Git workflow](docs/development/git-workflow.md)
to prepare a series for review. Maintainers sign the Android app as
described in [mobile release](docs/development/mobile-release.md).

The [architecture overview](docs/ARCHITECTURE.md) traces a request through
the system and links to the component specifications. See the
[release scope](docs/PLAN.md) for current limitations and the
[testing guide](docs/PROBES.md) for local checks.

## TODO

### Storage compatibility

- [ ] Reject unsupported databases before changing any persistent state.
- [ ] Track the oldest compatible [reader and writer](docs/development/compatibility.md#readers-and-writers) separately from the schema revision.
- [ ] Let modules track their own storage revisions without forcing unrelated modules to upgrade.
- [ ] Preserve settings, sessions, drafts and task history across upgrades and supported downgrades.
- [ ] Back up state automatically before destructive migrations and verify recovery after interruption.
- [ ] Test upgrades, supported downgrades and safe rejection across releases in CI.

### Build and distribution

- [x] Build and test [Linux x86_64 and ARM64 packages](docs/development/distribution.md) for the CLI, daemon, workers, terminal and browser.
- [x] Include a private Node.js runtime and offer a separate Pi package.
- [x] Install, update, roll back and uninstall a per-user build.
- [x] Attach tested packages and checksums to verified stable releases.
- [ ] Provide separately signed checksums.
- [ ] Support system-wide installations.

### Sessions and recovery

- [ ] Show which steps completed before a run was interrupted.
- [ ] Help users resume unfinished work without repeating completed actions.
- [x] Restore unsent drafts in the console and project conversations after a restart.

### Conversations

- [x] Find earlier [subject topics](docs/specs/13-subject-retrieval.md) across projects, including conversations held directly with an architect.
- [x] Track individual replies and pending decisions in the [inbox](docs/guide/terminal.md#work-through-the-inbox).
- [x] [Answer questions](docs/guide/terminal.md#answer-a-question) from the console or a project architect.
- [x] [Name conversations](docs/guide/terminal.md#name-a-conversation) from their contents or a manual label.
- [x] Delete a conversation with its native sessions in the [terminal](docs/guide/terminal.md#delete-a-conversation), the [browser](docs/guide/web.md#delete-a-conversation) and the [app](docs/guide/mobile.md#delete-a-conversation), or [ask the console](docs/guide/terminal.md#ask-in-the-console).
- [x] Archive and restore a conversation without losing its history in the [terminal](docs/guide/terminal.md#archive-and-restore), the [browser](docs/guide/web.md#archive-a-conversation) and the [app](docs/guide/mobile.md#archive-a-conversation), also [automatically](docs/guide/configuration.md#archive-old-conversations) after 30 days without activity.
- [x] [Resume a local session](docs/guide/terminal.md#adopt-a-local-session) with a saved or updated request when the original client closes.
- [x] [Turn delegation off](docs/guide/delegation.md#turn-delegation-off-for-one-conversation) for one conversation, also while its jobs are running.
- [x] Offer the conversation's delegation switch [in the browser](docs/guide/web.md#configure-a-conversation).
- [x] [Stop a run](docs/guide/terminal.md#stop-a-run) from the subject list, the inbox or an empty draft.
- [ ] Keep a message to a turn that has not begun in the daemon, so that it does not depend on the device that sent it.
- [x] [Configure a conversation](docs/guide/terminal.md#configure-a-conversation) and [start another](docs/guide/terminal.md#start-another-conversation-in-the-same-directory) in the same directory.

### Mobile app

- [x] Read the console and send messages from a [native Android app](docs/guide/mobile.md).
- [x] Build a [signed Android package](docs/development/mobile-release.md) for test branches and stable releases.
- [x] Open [project conversations, activity, the inbox and settings](docs/guide/mobile.md#find-your-way).
- [x] [Change a working connection](docs/guide/mobile.md#change-the-connection) in the app.
- [x] Keep [unsent and unconfirmed messages](docs/guide/mobile.md#send-a-message) when the app is closed.
- [x] Draw the app and the browser with [one set of components](docs/specs/17-native-client.md).
- [ ] Test the [iOS code](docs/development/mobile-release.md#ios).

### Architect support

- [x] Support Codex CLI alongside Claude Code.
- [x] Keep existing subjects with their original architect when the default changes.
- [x] Inspect [architect quota](docs/guide/cli.md#inspect-architect-quota) with `Space u`.
- [x] Allow [automatic handoff](docs/guide/configuration.md#automatic-quota-handoff) after confirmed quota exhaustion.
- [x] Resume each architect's own session with [only the progress it missed](docs/specs/11-task-continuity.md#four-stages-of-one-task).
- [x] Return to a higher-priority architect at a safe boundary and wait for quota when all are exhausted.

### Execution supervision

See the [supervision contract](docs/specs/15-execution-supervision.md).

- [x] Report bounded executor activity without exposing its output.
- [x] Replace the implicit 15-minute limit with inactivity checks the architect can defer.
- [x] Let the architect inspect a quiet executor without write access.
- [x] Return interrupted work to the architect for review and continuation.
- [x] Collapse assignments and reports into [status cards with details on demand](docs/guide/terminal.md#inspect-a-delegated-task).
- [x] Separate decisions from unread replies and [ignore individual reminders](docs/guide/terminal.md#work-through-the-inbox).

### Parallel delegation

- [x] Run [independent jobs](docs/guide/delegation.md#delegate-independent-work) on separate Git worktrees when safe.
- [x] Preserve failed and unfinished changes for review.
- [x] Gate dependent work on [reviewed integration](docs/specs/09-workspaces.md#parallel-development) and check combined changes.

### Modules

- [x] Load native architect adapters through a shared [module contract](docs/specs/04-module-system.md).
- [x] [Configure built-in services](docs/guide/configuration.md#enable-built-in-modules) independently.
- [x] Support [native console model providers](docs/specs/10-model-providers.md) without a separate API endpoint.
- [ ] Let modules declare their capabilities and required permissions.
- [ ] Allow authorized modules to use the configured reasoning model.

## License

Aeolus is licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
The Markdown renderer retains its [MIT license](tui/src/markdown/LICENSE).
The rules that mask credentials follow Hermes Agent under its [MIT license](src/contracts/redact.LICENSE).
