# Console exchanges

Own the single logical console, routing proposals, snapshots and compaction.
Project work starts through the dispatcher. A dispatch receipt can precede
the project's final result.

- Start independent branches without waiting for earlier inference. Merge once by exchange ID.
- Build history from preceding exchanges. Never invent a pending result or silently duplicate dependent work.
- Use the fast role. Keep the console independent of its launch directory.
- Let the model identify paths and intent. Validate proposed paths against user text and the filesystem. Avoid language-specific suffix lists.
- Exclude web links from local workspace evidence and keep them in the original request. Test both new work without a matching subject and an existing conversation.
- Validate reference paths against current user text. Apply them only to the dispatch workspace check. Preserve complete messages and never treat a reference as a project or permission.
- Keep topic search available when a request quotes files or logs. Check copied lines only against the selected subject's preceding reply. Never add raw reports to routing prompts for this check.
- Bind a directory answer to its open console question or project clarification. Require a literal path and explicit model intent for prose. Offer the bound workspace in the inbox when available. Keep local choices and rejected replies out of architect instructions.
- A full resubmission may retire one obsolete project reminder only when it
  passes dispatch validation on its own. Recheck the source, notice and
  directory in the dispatch transaction. Never compile the earlier request.
- Treat a named directory as location only. Run topic retrieval for its subjects, report `topicMatch`, and let the model start a new subject there for a different topic. Never judge the topic in validation.
- Use [local topic retrieval](../topics/AGENTS.md) for earlier work. Let the fast model choose among the offered subjects. Keep search hints out of compaction, worker input and management authorization.
- Check visibility and explicit scope against the snapshot and current state. A semantic match must never offer an unrelated question, release a saved request or override a pending adoption.
- A lookup may focus an already managed conversation. Recheck the link at commit. Keep the lookup out of project input and require a choice when multiple sessions match.
- Preserve a pending selection across turns. Keep discovery questions in the console. Resolve client closure and project intent independently. Recheck the client before sending saved work or an exact, unique excerpt of the current request. Never forward the closure report or infer approval from a keyword.
- Answer transformations and explanations from existing evidence without consuming decisions. Route corrections about project results to the matching subject, including after completion. Keep status queries read-only and omit report bodies.
- When dispatch encounters a waiting project, offer an addressed reply preview for visible text questions. Otherwise show a bounded excerpt and its reply address. Never send a directory choice as an answer. Keep the question and mute state intact. Test a result that reaches the dispatcher during routing.
- Bind approvals to a pending user decision. A model can propose the recipient of a reply but cannot supply the user's message, approve deletion or cancel a run.
- Bind console follow-ups to their original question even after other turns complete. Keep internal decision payloads out of inference.
- Retain full reports in the ledger. Read a visible architect reply on demand against the pre-turn snapshot. Validate its conversation before and after inference. A report reader may return text only. Pass bounded conclusions, direct replies and relevant references to inference.
- Scope console preferences and skill selection to one exchange. Validate the exact name and exchange ID. Exclude skill loading from the second call, summaries and titles.
- Keep title generation independent of routing. Use bounded visible evidence and discard late suggestions after a manual name change. Validate the optional icon in the same answer, accept legacy plain titles and never overwrite a user's appearance choice or backfill an icon.
- Share in-flight compaction. Advance the settled prefix and late-event cursor only on a valid summary and matching version.
- Report the phase of a turn through `live.ts` and pass `thinking()` to each
  model request of a turn. Live data stays in memory. Never write it to the
  ledger, an event, a snapshot, a log or a model request.
- Show thinking only through `thinking.ts`. It holds back what a later piece
  can still turn into a credential. When a rule in `redact.ts` starts to look
  at more context, extend `thinking.ts` and its tests with it.
- Mark interrupted inference on restart without silently resending it.
- Keep deleted conversations out of every model request. Store the subject and source turns on each new kind of exchange, or deletion cannot find it. Refuse a recorded ID before any fallback. Check for a deletion before each request that follows an asynchronous step. Titles of deleted conversations are a hint, never a safeguard.
- `archive.ts` owns the questions about archived conversations. Never add an archived one to `topics` or `recipients`. Let the model name only the offered ones and answer every use with a question or a refusal. Send at most title, project label and date. Name the conversations in `archived` on each turn whose text shows them. Recheck the revision in the answer's transaction, and create the new conversation before the old one is deleted.

## Verification

Run `node --test tests/console-progress.test.ts tests/console-thinking.test.ts tests/console-report.test.ts tests/path-references.test.ts tests/stage-daemon.test.ts tests/fork.test.ts tests/daemon.test.ts tests/adoption.test.ts tests/semantic-routing.test.ts tests/console-questions.test.ts tests/removal.test.ts tests/archive-console.test.ts tests/architect-turns.test.ts`.
Exercise reversed completion, a gap during compaction, a late report,
ambiguous follow-ups, repeated lookups, work in the same turn as a closure
report, adjacent path text and a restart. Inspect the next model input and
the exact worker request as well as the visible transcript.

See the [related guide](../../../docs/specs/03-mainstage.md) and [repository rules](../../../AGENTS.md).
