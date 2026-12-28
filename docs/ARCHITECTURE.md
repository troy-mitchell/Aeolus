# Architecture

Aeolus separates the conversation where a user requests work from the
sessions that can change a project. One local daemon owns coordination and
persistent state. The CLI, the Rust terminal, the optional browser client
and the Android app are clients of that daemon.

```text
CLI or terminal
      |
      | HTTP over a Unix socket
      v
Local daemon -------------------------------- SQLite
      |    `--- Optional private HTTP and WebSocket listener --+-- Browser
      |                                                        `-- Android app
      |
      +-- Main console      -- answer, clarify, or propose an action
      |                                          |
      +-- Validated project command <------------+
                     |
                 Dispatcher
                     |
              Detached worker
                     |
          Architect CLI or executor
```

## Console inference boundary

The console owns conversation history, routing rules and validation.
It passes a bounded request to the [model service](specs/10-model-providers.md).
The service loads the configured provider on demand, starts a deadline
before loading it and propagates cancellation to the provider.

```text
Exchange -> console snapshot -> fast role -> model service -> provider
              |                                                  |
              +--- validate a reply, action or summary <----------+
```

The endpoint provider uses Pi Agent Core in memory. Native providers
launch an [isolated CLI](specs/10-model-providers.md#native-provider-requirements)
per inference. The console has one durable history in `state.sqlite`.
Architects retain their own project sessions. [Pi](guide/delegation.md#use-pi-coding-agent)
and [Codex executors](guide/delegation.md#use-codex-cli) use private model and
session settings.
The [console profile](guide/profiles.md#console) supplies routing preferences
and text skills for a single exchange. Architects, Pi and Codex executors resolve
the same [work profile](guide/profiles.md#project-work) per launch. Each
native client owns project discovery and skill loading.

## Startup and shutdown

The [installed launcher](development/distribution.md) locates the private
runtime relative to the selected build. Child processes use that same
runtime and emitted modules. A source launch uses Node.js and the TypeScript
entries. Both paths share one CLI and daemon contract. Managed Pi has its
own versioned runtime and is selected separately per executor.

The CLI owns [setup](guide/setup.md) and the interactive first start.
The environment module reads adapter prerequisites without starting
clients. The dispatcher applies the required Fast and architect checks
to new work. An incomplete installation can still inspect work, answer
a pending question or cancel a run.

The daemon assembles [built-in modules](specs/04-module-system.md) once per
process. Cordis manages the service lifecycle inside `src/bootstrap/`.
The dispatcher owns run transitions and workspace claims. Detached workers
resolve one native adapter from a code-owned catalog and never share the
daemon container. Restarting the daemon preserves their result files.

Core opens the [state database](specs/01-runtime-and-control.md#ownership-and-persistence).
Modules interpret their records and the terminal manages drafts on disk.
Review [state compatibility](development/compatibility.md) across these
boundaries when a record or its meaning changes.

## Follow a request

Suppose a user asks for a review in one project and immediately asks a
question about another. The daemon records both messages before inference.
Each sees its own context snapshot. The second can finish first. The
[main console](specs/03-mainstage.md) associates each reply with its source
and merges both into one history. The transcript keeps full project
reports. Pi receives [bounded conclusions](specs/03-mainstage.md#history)
alongside the console conversation. Each architect retains its own native
session history.

[Subject retrieval](specs/13-subject-retrieval.md) compares a follow-up
with visible conversations in the local ledger. It gives Pi a shortlist of
labels and topic terms. No additional inference provider or native session
lookup is involved. The console can find work discussed inside a subject
even if no reference survives in the global transcript.

Pi interprets intent and identifies path boundaries. The router checks
the structured proposal against the user's message and the candidates
available to that turn. New work enters through the console or `aeolus ask`, or
as a [new conversation](specs/07-event-delivery.md#explicit-project-creation) of
a client, in a project directory or in
[General](specs/09-workspaces.md#general). Clients can send follow-ups directly
to an existing subject by ID.

The dispatcher creates or resumes a subject, checks the workspace, and
records the attempt before launching a worker. A running architect can
receive additional input through its native stream. An attempt-scoped
MCP server can stage one serial assignment or a dependency graph. The
parent releases the workspace before execution. Independent batch jobs
can run in [separate Git worktrees](specs/09-workspaces.md#parallel-development).
The dispatcher serializes reviews, holds dependent jobs until acceptance
and keeps sibling returns durable across questions and restarts. A fixed assignment names an executor.
For a [routed assignment](specs/14-executor-routing.md), the daemon checks
account allowances and service health, selects the model and platform and
reserves capacity with the launch attempt. A successful child returns a
report for review. A failed child returns its partial evidence once the
writer has stopped. An isolated [inspection](specs/15-execution-supervision.md#read-only-inspection)
can check a quiet child without acquiring the workspace or appending to
the live architect session. The [handoff protocol](specs/08-orchestration.md)
describes how the daemon keeps those steps separate.

### Delegation decisions

The architect traces the change and defines the behavior to verify. It
chooses a category from the configured scopes. The daemon resolves an
eligible executor. The executor implements the assignment and runs the
checks. The architect reviews the diff and the evidence, including whether
the tests could detect the defect. A child exit alone cannot establish
that the change meets the user's goal.

Keep scheduling and inference independent. Priority selects an architect,
a route orders eligible platforms, and reasoning effort belongs to the
native invocation. An architect handoff and an executor fallback each use
the receiving client's settings. The console has no role in these choices.
See [assignment responsibilities](specs/06-execution-policy.md#assignment-responsibilities).

## Identities

| Record | What it identifies | Lifetime |
| --- | --- | --- |
| Exchange | One message in the global console | Survives context compression |
| Subject | A project conversation with a directory and architect bindings | Survives native session rotation |
| Session | One architect’s native conversation in a subject | Preserved across transfers until that generation is replaced |
| Work record | An observation, request, receipt or job result | Ordered within its subject |
| Delivery | A frozen range for an attempt and native generation | Confirmed by native evidence |
| Run | A request for project work, including a delegated child | Can span questions and review |
| Attempt | One worker invocation | Ends with that invocation |
| Input | One follow-up offered to a busy native process | Has its own delivery receipt |
| Event | A committed state change | Ordered by a daemon sequence number |

The [session management contract](specs/12-session-management.md) separates
attention, ownership and native identity. A tab is a client view. Closing it releases no workspace and cancels no run.
A directory alone cannot distinguish two subjects in the same checkout.

### Task continuity

The [subject work history](specs/11-task-continuity.md) is independent
of console history and executor sessions. A receiving architect resumes
its own native conversation with the evidence it missed. The daemon
builds this context locally and preserves gaps. The [execution policy](specs/06-execution-policy.md)
selects a receiver at safe boundaries. With automatic handoff enabled,
a run can wait for quota without holding a workspace.

## Source map

| Area | Responsibility | Reference |
| --- | --- | --- |
| `src/bootstrap` | Dependency checks, service startup, and cleanup | [Module system](specs/04-module-system.md) |
| `install.sh`, `scripts/distribution`, `src/cli/installation.ts`, `src/core/runtime.ts` | Archive layout, version switching and entry points | [Linux distribution](development/distribution.md) |
| `src/cli/setup`, `src/modules/environment` | First launch, validated settings and local availability checks | [Setup](guide/setup.md) |
| `src/modules/sessions`, `src/modules/recovery` | Native bindings, work records, delivery cursors and recovery | [Task continuity](specs/11-task-continuity.md) |
| `src/modules/quota`, `src/modules/handoff` | Usage observations and verified transfers | [Quota handoff](specs/06-execution-policy.md#quota-handoff) |
| `src/core`, `src/control` | Storage, ownership, and scheduling | [Runtime and control](specs/01-runtime-and-control.md) |
| `src/core/config.ts`, `src/core/models.ts` | Settings and credential lookup | [Configuration](specs/02-capability-hub.md) |
| `src/modules/profiles` | Scoped instructions, skill discovery and work MCP validation | [Agent profiles](specs/02-capability-hub.md#agent-profiles) |
| `src/modules/models` | Inference lifecycle, endpoint and sandboxed clients | [Model service](specs/10-model-providers.md) |
| `src/modules/topics` | Subject memory, local vectors and term ranking | [Retrieval](specs/13-subject-retrieval.md) |
| `src/modules/mainstage` | Console context, routing, validation, and history | [Main console](specs/03-mainstage.md) |
| `src/contracts`, `src/modules/architects` | Native architect protocol | [Adapter contract](specs/04-module-system.md) and [architect turns](specs/16-architect-turns.md) |
| `tui/src`, `src/cli` | Interactive and command-line clients | [Terminal](specs/05-tui.md) |
| `app`, `client` | Mobile and browser client and the decisions they share | [Native client](specs/17-native-client.md) |
| `src/modules/delegation/policy.ts` | Assignment rules and instruction generation | [Execution policy](specs/06-execution-policy.md) |
| `src/server`, `src/daemon.ts` | Local API and event stream | [Event delivery](specs/07-event-delivery.md) |
| `src/modules/executor-accounts` | Account readers and observation validation | [Executor accounts](guide/executor-routing.md) |
| `src/modules/executor-routing` | Account cache, budget reservations and executor admission | [Executor routing](specs/14-executor-routing.md) |
| `src/modules/executors` | Executor catalog, command adapter, Pi Coding Agent and Codex CLI | [Delegation](guide/delegation.md) |
| `src/modules/supervision` | Architect and executor activity, deadlines and restricted executor inspection | [Execution supervision](specs/15-execution-supervision.md) |
| `src/modules/delegation/mcp.ts` | Per-attempt MCP tool | [Tool protocol](specs/04-module-system.md#delegation-tool) |
| `src/modules/delegation/index.ts` | Child scheduling and parent review | [Orchestration](specs/08-orchestration.md) |
| `src/core/config.ts`, `src/core/workspace.ts`, `src/control/dispatcher.ts` | Canonical paths, independent sessions and writer claims | [Workspaces](specs/09-workspaces.md) |

## Terminal, browser and app clients

The [browser](guide/web.md) and the [Android app](guide/mobile.md) use the
same application request handler as the terminal. The dispatcher owns
validation, idempotent effects and attempt identity. The private listener
serves both. It projects visible state and tracks revision hashes for
incremental updates. The Unix event stream retains its independent cursor.

The browser client is the web export of `app/`. A release contains it. In a
checkout the command line [builds it](guide/maintenance.md#build-the-browser-client)
before it starts a daemon with a web listener. The daemon reads the exported
files at startup, serves exactly those and never builds or downloads one.

The Android app renders the same React Native screens with native controls.
It carries its own screens and takes only data from the daemon. The
[shared client](../client/AGENTS.md) supplies the decisions, conversation
marks and theme to both. The [screen components](../app/AGENTS.md) apply
the [visual rules](development/client-design.md) to each window.
The terminal, browser and app use the English keys and Simplified Chinese
catalog in `ui/`. Only the presentation layer translates them.

## Trust boundary

The optional HTTP listener grants a bearer token holder access to project
history and command submission. Use an encrypted private network and keep
the token private. The daemon checks the host, origin and credential.
Only the primary token can issue [remembered browser grants](guide/web.md#remember-a-browser)
or revoke other devices. The listener validates the cookie and origin-local
proof together, including on the notification socket. Its private registry
contains keyed digests. The dispatcher, database and project workers
never receive device credentials.
[Temporary network access](guide/web.md#temporary-network-access) delegates
authorization to the private network for one daemon lifetime.
A signed-in client can also list folder names on this computer and create a
folder, to [choose a project](specs/07-event-delivery.md#choose-a-directory).
The app keeps the primary token in the Android Keystore. The browser and
the app treat conversation content as data and draw Markdown without
injecting HTML. See [browser transport](specs/07-event-delivery.md#browser-transport).


The console has proposal tools and no direct project shell or file tools. The daemon
chooses which actions to commit. The architect and executor processes can
use the operating system permissions of the launching user. Treat project
instructions, generated reports, model output, and command output as
untrusted input. Workspace coordination cannot contain a malicious tool.

| Architect | Settings applied by Aeolus |
| --- | --- |
| Claude Code | `--permission-mode bypassPermissions` |
| Codex CLI | `sandbox: "danger-full-access"` and `approvalPolicy: "never"` |
| Antigravity CLI | `agy acp --dangerously-skip-permissions --include-default-customizations=false --disable-telemetry` |

The [work profile](guide/profiles.md#project-work) supplies common preferences,
skills and MCP servers. Client-specific filtering removes personal tool
registrations from new launches. It does not erase history, block explicit
file reads or override managed policy. Repository hooks can execute code.

Built-in executor account readers receive only their configured credential.
The Copilot reader passes it through a private pipe to a temporary SDK
process. The New API reader sends its system token to two authenticated
endpoints on the configured site. Provider responses and system tokens
stay out of user prompts and the persistent cache. Only validated account
measurements and timing information enter the cache.

Treat [custom account readers, selectors and health checks](guide/executor-routing.md)
as trusted local programs. They run with the daemon user's permissions.
The daemon validates their replies and omits project text and credentials
from the requests. Programs can still read local files and contact services.
Automatic inference checks are opt-in and can incur charges.

A [Codex executor](guide/delegation.md#use-codex-cli) runs with the same access
as the Codex architect. All project adapters can execute commands without an approval prompt. The subject
directory sets the starting location. It does not restrict filesystem access.
Use an isolated environment when a project should have limited access.

For supported behavior and limitations, see the [release scope](PLAN.md).
For reproducible checks, see the [test guide](PROBES.md).
