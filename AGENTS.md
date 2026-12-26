# Developing Aeolus

Read this file and each applicable AGENTS.md down to the files you change.
For changes across a boundary, read the instructions for both sides, including
tests. Directory instructions refine these rules. Start from the observable
behavior, trace the call path and check the relevant specification. If they
disagree, identify the discrepancy before choosing which to change.

## Find the owner

Start with the [architecture map](docs/ARCHITECTURE.md). Follow a request
from its entry point to the component that owns the decision.

- [TypeScript runtime](src/AGENTS.md) maps the CLI, daemon, control plane,
  storage and shared contracts. [Bootstrap](src/bootstrap/AGENTS.md) assembles
  services and owns startup and disposal.
- [Modules](src/modules/AGENTS.md) own console routing, inference, architect
  sessions, delegation, [isolated worktrees](src/modules/worktrees/AGENTS.md),
  execution supervision, quota, handoff and recovery.
  Keep client protocols inside their adapters.
- [Terminal](tui/AGENTS.md) owns interaction, rendering and drafts. The daemon
  owns durable work. Closing a view must leave its work intact.
- [App](app/AGENTS.md) owns native screens, browser interaction and device
  adapters. Read the [visual rules](docs/development/client-design.md)
  before changing a screen. Put labels in the [interface catalog](ui/AGENTS.md).
  The server owns authentication.
- [Client](client/AGENTS.md) holds the connection, state rules, labels and
  colors that every HTTP client shares.
- [Tests](tests/AGENTS.md) exercise contracts and regressions.
  [Probes](probes/AGENTS.md) check integration with installed tools.
- [Documentation](docs/AGENTS.md) connects public behavior to the specs.
  Check [the launcher](bin/AGENTS.md) and [release scripts](scripts/AGENTS.md)
  when changing startup or version reporting. Keep [Linux distributions](scripts/distribution/AGENTS.md)
  in sync with all new runtime entry points and assets.

## Preserve the architecture

- Preserve one logical console across projects. Keep launch paths out of
  project selection. Only subjects have project workspaces.
- Keep inference, architecture and execution independently configurable.
  Select implementations through contracts. Keep provider names, protocol
  quirks and client-specific settings out of shared decisions.
- Prefer the native client's supported session, input and cancellation
  mechanisms. Reuse existing harnesses. Explain any missing capability before
  introducing another queue, runtime, dependency or abstraction.
- Give each durable transition one owner. Define how retries, late results,
  cancellation and process death affect it. Never replay an uncertain write
  just because a response was lost.
- Preserve the [trust boundary](docs/ARCHITECTURE.md#trust-boundary).
  Treat model output as proposals. Validate targets and identifiers locally.
  Review permission, storage and credential effects when changing a client.

## Make the change

- Implement the agreed scope. Keep unrelated cleanup, release changes and
  speculative extension points out of the patch. Preserve local edits.
- Reproduce failures with the smallest sequence that shows the problem.
  Fix the owning layer. Avoid special cases for a particular prompt, provider,
  terminal size or checkout path.
- Follow nearby TypeScript or Rust conventions. Use English for public prose,
  comments, built-in prompts, UI, errors and test descriptions and sentences.
  Explain ownership, units and failure behavior where the code leaves doubt.
- Keep generated files, credentials, private paths, personal notes and local
  configuration out of commits. Use synthetic examples and disposable state.
- Apply the [state compatibility policy](docs/development/compatibility.md)
  to stored data, settings, defaults and changes in meaning. Identify the
  owner and assess older readers and writers separately. Prefer compatible
  additions. Justify any change that excludes an existing installation.
- Give a new subsystem a short local AGENTS.md covering its responsibilities,
  constraints, verification and references. Link shared rules once.

## Verify the change

Before delegating, define the observable behavior, failure cases and
regressions to prevent. The implementer writes and runs the tests. During
review, check that the assertions distinguish a faulty result from the
expected one. Follow the [assignment responsibilities](docs/specs/06-execution-policy.md#assignment-responsibilities).

Add or extend automated tests for every new feature in the same commit.
Cover the expected behavior, boundary cases, failures and cleanup. Add a
regression test for each bug fix. Test interruption and ordering where work
overlaps. Run the focused case first, then the affected suites from the
[test matrix](docs/development/testing.md).
Check actual test counts, skips and coverage gaps. A green command that
selected zero cases provides no evidence.

For persistent changes, include the relevant [upgrade and downgrade
checks](docs/development/testing.md#state-compatibility) in the same commit.
Report what survives a restart, which older versions can write safely
and how unsupported access fails. Document recovery for breaking changes.

Review [CI](.github/workflows/ci.yml) for every feature or behavior change.
Confirm the relevant jobs discover and run the new offline tests and have
the required tools, dependencies and build steps. If coverage or setup is
missing, update the workflow and test matrix in the same change and follow
the [CI verification rules](.github/AGENTS.md). Leave existing workflows
unchanged when they already cover the change. Document any checks that
require a separate environment.

For terminal changes, exercise the built client as well as the state machine.
For client changes, distinguish fixtures, real binaries with loopback
responses and live inference. Report what ran, observed results, skipped
checks and remaining uncertainty. Coverage percentages cannot establish
all process interleavings.

## Work with live services

Keep routine tests offline. Obtain explicit permission for each live run
before sending prompts or consuming usage. Respect the approved provider,
model, scope and call limits. Use minimal synthetic input, stop on unexpected
routing and report available usage. See [live tests](tests/live/AGENTS.md).

## Review and submit

Review the complete diff against the agreed behavior. Check both ends of
changed interfaces and remove obsolete paths. Address findings and rerun
affected tests. Keep each commit focused, with its tests and documentation.
Use an English subsystem prefix, explain why in the body and include your
DCO sign-off with `git commit -s`. Omit automated assistant attribution.

Follow the [Git workflow](docs/development/git-workflow.md) for stacked
branches, fixups and signed merges. Keep version changes, tags and publication
separate from development. Never rewrite published history without approval.

## Maintain documentation

Review affected AGENTS.md files, [README](README.md), specifications and
guides in the same change. Update changed defaults, commands, permissions,
examples and verification steps. Leave accurate material intact. When a
client, platform, way to install or main feature comes or goes, update every
[overview document](docs/AGENTS.md#overview-documents). Keep only open work
in the [README TODO](README.md#todo) and remove an item when it ships. Record
recurring failure modes and their tests in the [regression guide](docs/development/regression-guide.md).
See [contributing](docs/development/contributing.md) for the development loop.
