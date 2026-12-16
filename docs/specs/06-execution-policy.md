# Execution policy

The architect can work directly. Optional assignments tell it when to hand
work to an executor or logical model. The adapter appends these instructions to the
native prompt. The architect retains its native tool permissions even when
delegation is required.

## Configure assignments

See the [delegation guide](../guide/delegation.md) for a complete example
of an executor alias and the corresponding YAML assignment.

An executor alias uses ASCII letters, digits, underscores, or hyphens.
A category may also use Unicode letters and numbers. Each assignment needs
a nonempty, single-line scope and either an existing executor alias or a
[logical model on a route](14-executor-routing.md). Unknown fields
are rejected. Setting `requireDelegation` to `true` requires at least one
assignment.

## How instructions are built

The first preparation of a run captures its assignments. The generated
instructions combine two parts.

1. Fixed guidance asks the architect to understand the goal, specify
   acceptance checks, review results, and avoid repeating completed work.
   It allows small, low-risk edits such as a typo fix. An explicit request
   to delegate still applies. Changes to permissions, data, or public APIs
   deserve scrutiny even when the diff is small.
2. Generated rules list each category, scope, and executor or model. Required
   delegation overrides the small-change exception for all execution work.

Without assignments, no assignment prompt is added. With assignments,
Aeolus writes a private copy to `instructions/<run-id>/delegation.md` under
the state directory. Project instruction files remain untouched. The
daemon checks the category when it receives a delegation. It cannot force
the architect to request one.

## Session rotation

Each architect retains its own native session, model, generation, usage
baseline and confirmed work position in a subject. Resume a compatible
session regardless of age, turn count and estimated occupancy. The native
client owns compression. A client-specific change to bound instructions or
a confirmed missing session before any accepted input can replace only
the affected generation. Preserve the binding on ambiguous transport errors.

Aeolus checks the outgoing prompt, including injected instructions and
handoff material. At 85% or more of the configured input window it asks
for a smaller task. Earlier native usage is excluded from this estimate.

A manual rotation during active work stays pending until the subject is
idle. Rotation issues a new native session ID and builds a bounded handoff
from stored requests and results. Rebuilding from records avoids repeatedly
summarizing prior handoffs. Previous context is marked untrusted. The subject
ID, directory, and history survive rotation. [Console compression](03-mainstage.md#history)
is independent of this process.

## Quota handoff

When enabled, an exhausted architect can be skipped before dispatch or
replaced after a confirmed quota failure. Transient throttling, error text,
timeouts and uncertain delivery never trigger an automatic retry. Executor admission is independent of architect handoff. The dispatcher checks workspace ownership and cancellation
again after the availability lookup. Observations expire after one minute or
at the first reported reset, whichever comes first. If the daemon was
offline at exhaustion, the completed attempt still establishes that the
architect stopped. The dispatcher requires fresh availability to resume.

A transaction parks the original binding and records the change on the
same run and subject. The new architect gets a checkpoint with user requests,
recent evidence and any pending question, answer or review. It must verify
prior work before continuing. Native session IDs stay with their original
adapter. The receiver uses its own model settings. Each further transfer requires fresh
evidence. Handoff cannot guarantee exactly-once external side effects.

Rank candidates by the configured priority, breaking ties in favor of the
incumbent and then configuration order. Recheck at launch, answer and review
boundaries. A higher priority observation cannot preempt a live attempt.
Schema 4 persists the last quota sample, exhaustion time and next check per
adapter. Expiration changes availability to unknown. Only strictly newer,
confirmed availability clears a block. Repeated unavailable lookups back
off from one minute to fifteen minutes. Explicit refresh remains available.

## Native input and evidence

The daemon freezes a record range and stores a packet identity, receiver
generation, selected positions and pending delivery on the attempt before
starting a worker. An ordinary follow-up with no missing work goes straight
to the native session. A first transfer or a rotation uses a checkpoint.
A returning architect gets the range after its own confirmed position.
Unseen job results stay in that range even when a different architect has
reviewed them. See the [four-stage example](11-task-continuity.md#four-stages-of-one-task).

History is built locally. The daemon pairs tool starts with their results,
collapses repeated reads and reserves room for confirmed user instructions.
It allows about 2,000 estimated tokens for optional evidence. It labels
omissions, preserves record positions and checks the entire outgoing input.
When a review would exceed the optional evidence allowance or crowd out
required instructions, the reviewer gets positions for the assignment and
the final report excerpt through `read_work`. A later architect that already
received the report can continue with just the subsequent changes.
A native command receipt confirmed at completion advances only that
generation. The cursor stops at the first unseen record. Missing terminal
receipts require verification. The daemon never treats a pipe write as
proof of delivery. Codex must also report the matching completed user
item. A failed launch after persistence leaves the packet and its input
unconfirmed. A proven rejection keeps the input identity available for
an eligible replacement.

Handoffs make a read-only `read_work` MCP tool available to the architect
even when delegation is off. It accepts a record position and an optional
character offset. Each response contains at most 2,048 UTF-16 code units
of excerpt text. Aeolus checks the subject, live attempt, native generation
and frozen upper bound on each read. This tool grants no executor access.
It cannot recover omitted private reasoning or unobserved effects.
