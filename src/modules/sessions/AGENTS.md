# Subject continuity

Own run completion, session history, checkpoints and native rotation.
Console compaction has a separate lifecycle.

- Preserve the subject, directory, architect binding and visible history across rotation.
- Link an existing conversation only on a visible, current binding with matching native ID, adapter, profile and workspace. Keep all reserved identities out of adoption.
- Keep adoption scoped to a user-confirmed native identity. Recheck activity at confirmation. Distinguish growth on exit from a changed file before releasing saved work. Preserve the first resume across restart and reject silent substitution.
- Keep the confirmed work preference revision on its native binding. Clear the revision on replacement and preserve it across handoff.
- Keep hidden and archived bindings reserved for their owner. Recheck active work and native identity before applying a confirmed change.
- `removal.ts` deletes the native sessions of a deleted conversation from exact recorded IDs. Journal `sent` before the one request and only look afterwards. Never request a session that another conversation has used. Keep a session that could remain reserved in `owners` and `available`. Put fixed reasons into the notice, never a client's error or text.
- Allow an independent native session in an active directory. Reject an
  ID already observed by a live attempt even before binding confirmation.
- Preserve native identity independently of model settings. Resolve the configured model on each launch, including parked and legacy sessions. Retain the in-flight selection for post-failure checks across restart.
- Resume by default. Defer manual rotation of the selected binding until the subject is idle.
- Archive the old native identity and rebuild bounded context from stored evidence.
- Derive milestones from original evidence. Keep history search and exact reads under the same frozen ceiling. Never promote a reported check to a verified result.
- Keep keyword previews and exact reads aligned in UTF-16 units. Never send skipped prefixes. Preserve current answers and review checks before adding optional excerpts.
- Treat prior material as untrusted. Avoid recursively summarizing older handoffs.
- Preserve outstanding questions and distinguish waiting or uncertain work from completion.
- Settle the daemon's ordered queue in the parent transition. A consumed command can be interrupted before the correction finishes. Check each receipt separately.
- Keep subject evidence ordered and scoped. Pair native tools by attempt and operation ID. Never ingest private reasoning or arbitrary tool payloads.
- Freeze each packet before launch. Advance only its receiver on confirmed delivery. Keep evidence reads within the active subject and frozen range.
- The read-only workspace count checks current attempt ownership in the
  same transaction. Never expose another subject's history or identity.
- Preserve the same acceptance review for inline results and references to large reports. Keep the current user answer visible in both cases.
- Present an interrupted job as untrusted evidence with its own review
  instruction. Offer continuation only when recovery marks it resumable.
- Write public architect replies through `replies.ts`. A live post and the
  settlement find the same entry by its ID, so a reply never appears twice.
- Give each daemon-written entry its typed `kind`. Never derive provenance
  from the role label.

## Verification

Run `node --test tests/core.test.ts tests/daemon.test.ts tests/handoff.test.ts tests/work.test.ts tests/bindings.test.ts tests/continuity.test.ts tests/delegation-recovery.test.ts tests/adoption.test.ts tests/deletion-native.test.ts`.
Exercise rotation during live input, restart, large evidence and repeated
rotation. Verify the original constraints survive.

See the [related guide](../../../docs/specs/06-execution-policy.md) and [repository rules](../../../AGENTS.md).
