# Release scope

Aeolus v0.1 is a development release for a single local user on Linux.
Use it from the terminal, a [browser](guide/web.md) on a desktop or phone,
or the [Android app](guide/mobile.md). The [architecture](ARCHITECTURE.md)
describes the implementation. The [test guide](PROBES.md) explains how to
check a source build.

## What v0.1 covers

- [Per-user Linux packages for x86_64 and ARM64](development/distribution.md) with the
  terminal, daemon, browser assets, private runtime and optional Pi.
- [First-run setup](guide/setup.md) and local checks for the required Fast
  model and default architect, optional executors and browser access.
- An optional [browser client](guide/web.md) for desktop and phone, served
  by the daemon.
- A native [Android app](guide/mobile.md), installed from the APK of a
  release.
- One global conversation with overlapping turns, explicit project targets,
  and follow-ups tied to existing subjects.
- Conversations grouped by project in every client, and
  [General](guide/configuration.md#conversations-without-a-project) for those that need
  no project files.
- Private drafts for the console and each subject.
- A local daemon, durable history, detached workers, and clients that can
  disconnect while work continues.
- [Archiving](guide/terminal.md#archive-and-restore) and
  [deleting](guide/terminal.md#delete-a-conversation) conversations in the
  terminal, the browser and the app.
- Native Claude Code, Codex and opt-in Antigravity CLI adapters with session resume and
  manual rotation or replacement of incompatible and missing sessions.
- Separate [console and work profiles](guide/profiles.md). The project
  architects, Pi and Codex executors share preferences, skills and MCP servers.
- Built-in modules for the console, quota tracking and delegation, with
  opt-in priority scheduling, handoff and quota waits.
- MCP delegation to Pi Coding Agent, Codex CLI or a foreground command. The architect
  reviews each result and can request another handoff. A batch of
  [independent jobs](guide/delegation.md#delegate-independent-work) can run
  in parallel in [separate Git worktrees](specs/09-workspaces.md#parallel-development).
- Optional [executor routing](guide/executor-routing.md) with local account
  readers, shared allowances, model fallbacks and service recovery.
- Concurrent conversations in one checkout or separate workspaces.

## Current limits

| Need | Current behavior |
| --- | --- |
| Install on another architecture | Build from source with the appropriate host dependencies. |
| Change the architect during a task | [Opt-in transfers](guide/configuration.md#automatic-quota-handoff) require fresh evidence and a safe boundary. |
| Edit the same checkout in parallel | Distinct sessions share files. Coordinate edits, the Git index and shared outputs. |
| Run delegated jobs in parallel | A [batch](specs/08-orchestration.md#batch-handoff) needs a clean Git checkout on a branch for separate worktrees. Otherwise its jobs take turns or the proposal returns to the architect. |
| Connect from another device | The daemon listens only on loopback or a [Tailscale address](guide/web.md#start-on-loopback) (100.64.0.0/10), without TLS. A browser or app on another device needs the latter. |
| Use the app on an iPhone or iPad | The iOS code is [untested](development/mobile-release.md#ios) and has no package. |
| Add a new architect | Implement and register an adapter in the source tree. |
| Recover an ambiguous external action | Check the process and project state before deciding whether to retry. |

## Task continuity

These phases implement [subject continuity](specs/11-task-continuity.md).
Use the listed checks when changing each part of the protocol.

| Phase | Scope | Regression checks |
| --- | --- | --- |
| 0 | Probe Claude Code and Codex CLI with disposable sessions | Identify observable events, input acknowledgement, resume errors, compaction signals and available usage counters for each client. Record gaps. |
| 1 | Record subject work passively | Recover a partial turn after process loss. Distinguish reported conclusions, verified outcomes and unresolved operations without an extra model call. |
| 2 | Keep native bindings and delivery cursors | Restore independent bindings after restart. Resume by default and replace only the affected session on a confirmed rotation condition. |
| 3 | Build checkpoints and deltas locally | Reproduce the [four-stage trace](specs/11-task-continuity.md#four-stages-of-one-task), including the second return to Codex. Test missing receipts, evidence retrieval and interrupted writes. |
| 4 | Select by priority at safe boundaries | Demonstrate failover, non-preemptive failback, stable ties and repeated transfers using fresh evidence. Keep one writer. |
| 5 | Wait for quota and recover | Restart while waiting, cancel a pending wake-up and verify that a reset triggers a fresh check before any work starts. |

Use the [test matrix](development/testing.md). Keep local fixtures in CI.
Live provider comparisons require separate approval. Compare time to first
useful action, repeated work and reported input, cache and output usage
against the same task without a transfer. Record missing data as unknown.

## Managed conversations

Use the [session management contract](specs/12-session-management.md) and
the following checks to review ownership changes.

| Phase | Boundary | Acceptance check |
| --- | --- | --- |
| 0 | Native capabilities | Verify scoped discovery, resume and deletion limits with disposable profiles. |
| 1 | Inbox | Read one of two results in the same subject and reconnect. Preserve the other item. |
| 2 | Interaction | Answer a specific question once across concurrent clients. Keep unrelated work moving. |
| 3 | Adoption | Choose one external session, confirm it and resume its original history on the next turn. |
| 4 | Naming | Generate a title from bounded content, check it again as the work moves on and preserve a manual rename against late results. |
| 5 | Removal | Confirm the exact scope, reject active work and distinguish unpinning, detaching and deleting. |

## Possible extensions

The [open list](../README.md#todo) holds the remaining work, such as clearer
diagnostics after an interrupted run. A broader extension interface would
need stable capability declarations and clear access boundaries. These ideas
have no assigned release date or configuration keys.
