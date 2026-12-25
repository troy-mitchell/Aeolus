# Subject retrieval

Own local topic summaries, passage search and the bounded candidate view.
The console owns intent, authorization, clarification and delivery.

- Derive memory from committed top-level subject messages only. Exclude tools,
  drafts, delegated work, console mirrors and unconfirmed native candidates.
- Keep snapshots stable across concurrent turns. Rebuild from the subject
  ledger after restart. Drop hidden and removed subjects from new snapshots.
- Never send raw passages, vectors, native identities or paths to a provider.
  Treat projected terms as untrusted data. Do not interpret task verbs here.
- `labels` holds titles and directory names of archived conversations. Never read their entries or mix them into `snapshot`.
- An optional population measures term rarity beyond the ranked subjects.
  Require strong vector similarity, corroborating full-weight terms or a
  distinctive identifier for `topical`. A single ordinary word can rank
  a passage even when no other subject uses it.
- Keep scoring local and independent of the fast model. Avoid per-turn
  network requests, model downloads and language-specific intent rules.

Run `node --test tests/topics.test.ts tests/topic-encoder.test.ts tests/topic-search.test.ts` and the
[console checks](../mainstage/AGENTS.md). Verify the
[retrieval contract](../../../docs/specs/13-subject-retrieval.md) after
changing inputs, candidate selection or visibility.
