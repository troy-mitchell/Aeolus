# Aeolus

English · [简体中文](zh-readme.md)

**One console for coding agents across all your projects.**

[Getting started](docs/guide/getting-started.md) · [Configuration](docs/guide/configuration.md) · [Architecture](docs/ARCHITECTURE.md) · [Release scope](docs/PLAN.md)

Ask Claude Code, Codex or Antigravity to work in several projects at once
and follow every reply in one place. A local daemon on Linux keeps the work
running when you close a client. Use it from the [terminal](docs/guide/terminal.md),
the [browser](docs/guide/web.md) or the native [Android app](docs/guide/mobile.md).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/browser-dark.webp">
    <img src="docs/images/browser-light.webp" alt="The console in a desktop browser. The project list is on the left, two running tasks are in the middle and the activity panel is on the right.">
  </picture>
</p>
<p align="center"><sub>The browser on a desktop, with the project list, running tasks and their activity</sub></p>

<p align="center">
  <img src="docs/images/android.webp" width="280" alt="The console in the Android app with two running tasks">
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/images/phone.webp" width="280" alt="A project conversation in the browser of a phone">
</p>
<p align="center"><sub>Left: the Android app. Right: a project conversation in the browser of a phone</sub></p>

<p align="center">
  <img src="docs/images/terminal.webp" alt="The console in the terminal with the project list and the same running tasks">
</p>
<p align="center"><sub>The terminal, with the same projects and running tasks</sub></p>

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

To choose a release, name its version. ARM64 packages start with v0.1.7.
For an older release on ARM64, [build from source](docs/guide/getting-started.md#build-from-source).

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --version 0.1.9
```

[The installer](install.sh) checks every archive before it switches the
active version. Later versions update with `aeolus update`. From v0.1.6, run
the first command above once instead, because [its updater](docs/guide/maintenance.md#update-from-v016)
cannot read newer releases. The installer uses `~/.local/bin`. Add it to your
PATH if needed. The package includes the daemon, the terminal and browser
clients and a private runtime. Aeolus needs no system Node.js, glibc, Rust
or pnpm. See [installation requirements and offline verification](docs/guide/maintenance.md#manage-an-installed-build)
before running a downloaded script.

1. Install and sign in to at least one supported architect CLI.
2. Run `aeolus`. [Setup](docs/guide/setup.md) requires an architect and
   a Fast model for the shared console. Use a compatible endpoint or
   a supported local client. Both roles can use the same native client.
3. Run `aeolus doctor` to check local requirements. Add a private Pi later
   with `aeolus install pi` or [select your own Pi](docs/guide/delegation.md#use-pi-coding-agent).
   With no configured executor, the architect can work directly.

### Connect a browser or a phone

The browser client is part of the package and off by default. Enable it with
[`aeolus web enable`](docs/guide/web.md#start-on-loopback). Other devices reach
it through a private network such as Tailscale.

The Android app uses the same listener. [Prepare the daemon](docs/guide/mobile.md#prepare-the-daemon),
then install `aeolus-android.apk` from the
[latest release](https://github.com/troy-mitchell/Aeolus/releases/latest)
on an arm64 device with Android 7.0 or later.

> [!NOTE]
> The Android app has been exercised only in an emulator. The iOS code in
> this repository is **untested**, and there is no iOS package.

## What you can do

- **Run several projects from one console.** Send overlapping requests and
  follow each reply in context. Each project conversation keeps its own
  directory, history and native agent session.
- **Move between devices.** The terminal, the browser and the app show the
  same conversations. Start a task at your desk, then answer its question
  from your phone.
- **Look into a project without leaving the console.** In the browser and
  the app it [opens above the console](docs/guide/web.md#look-at-a-project-from-the-console).
  Read, reply and close it again.
- **Follow the work as it happens.** Running tasks show their current step,
  their subagents and their delegated jobs. You also see [what the console
  is doing](docs/guide/web.md#watch-the-console-work) with a new message.
- **Keep the list tidy.** Conversations stand under their projects, and
  [General](docs/guide/configuration.md#conversations-without-a-project) holds those that
  need no project files. Questions and unread replies have an
  [inbox](docs/guide/terminal.md#work-through-the-inbox). You can
  [archive](docs/guide/web.md#archive-a-conversation) or
  [delete](docs/guide/web.md#delete-a-conversation) conversations, and idle
  ones are [archived after 30 days](docs/guide/configuration.md#archive-old-conversations).
- **Edit with Vim commands.** Drafts in the terminal understand
  [motions, text objects and undo](docs/guide/terminal.md#read-and-reply).
- **Work in parallel in one project.** Run several sessions in the same
  directory or Git checkout. They share files and keep separate histories.
  Coordinate edits and commits or use [separate worktrees](docs/specs/09-workspaces.md).
- **Delegate if you want to.** The architect can work directly or hand
  [independent jobs](docs/guide/delegation.md#delegate-independent-work)
  through MCP to Pi Coding Agent, Codex CLI or a configured command, then review the
  reports before continuing. [Executor routing](docs/guide/executor-routing.md)
  can choose a platform by model, allowance, health and local policy. It reads
  GitHub Copilot usage, New API subscriptions and wallet balances or
  a [local reader](docs/guide/executor-routing.md#local-command).
- **Continue when a quota runs out.** Enable [priority-based handoff](docs/guide/configuration.md#automatic-quota-handoff)
  to switch to another architect at a safe boundary or wait for quota. Each
  architect resumes its own session with [recent evidence and searchable history](docs/specs/11-task-continuity.md#assemble-the-next-request-locally).

Aeolus is in development for single-user Linux environments. The
console routes project requests to Claude Code, Codex CLI or
[Antigravity CLI](docs/guide/configuration.md#antigravity-cli) (`agy`). Configure
[a fast model and at least one architect](docs/guide/configuration.md)
before starting new work. You can [pin a model per architect](docs/guide/configuration.md#per-architect-models)
and set the [effort of architects](docs/guide/configuration.md#architect-reasoning-effort)
and [executors](docs/guide/executor-routing.md#executor-reasoning-effort) separately.
Check [remaining quota](docs/guide/cli.md#inspect-architect-quota)
with `Space u`, including separate Gemini and Claude/GPT pools for `agy`.
The interfaces default to English and support [Simplified Chinese](docs/guide/configuration.md#interface-language).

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
| [Delegation](docs/guide/delegation.md) | Configure Pi, Codex CLI or a command and assign work categories |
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

This list holds open work only. The [guides](#user-guide) describe what
Aeolus can do today.

### Storage compatibility

- Reject unsupported databases before changing any persistent state.
- Track the oldest compatible [reader and writer](docs/development/compatibility.md#readers-and-writers) separately from the schema revision.
- Let modules track their own storage revisions without forcing unrelated modules to upgrade.
- Preserve settings, sessions, drafts and task history across upgrades and supported downgrades.
- Back up state automatically before destructive migrations and verify recovery after interruption.
- Test upgrades, supported downgrades and safe rejection across releases in CI.

### Distribution

- Provide separately signed checksums.
- Support system-wide installations.
- Test the [iOS code](docs/development/mobile-release.md#ios).

### Conversations and recovery

- Show which steps completed before a run was interrupted.
- Help users resume unfinished work without repeating completed actions.
- Keep a message to a turn that has not begun in the daemon, so that it does not depend on the device that sent it.

### Modules

- Let modules declare their capabilities and required permissions.
- Allow authorized modules to use the configured reasoning model.

## License

Aeolus is licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
The Markdown renderer retains its [MIT license](tui/src/markdown/LICENSE).
The rules that mask credentials follow Hermes Agent under its [MIT license](src/contracts/redact.LICENSE).
The glass of the Android app comes from another app by the same author, as its [notice](app/modules/aeolus-glass/NOTICE) explains.
