# Subject retrieval

A subject owns its work. The console needs enough information to pick
the right conversation even if it has never seen the original discussion.
A native session, a project directory and an Aeolus subject are separate
identities. Two subjects in the same directory can concern different tasks.

## Decision

Use local hybrid retrieval to suggest recipients for an ordinary console
turn. Compare short passages by meaning and preserve exact identifiers
and project labels. Recent conversation helps resolve references such as
"that one". Recency alone must never exclude an older subject. Limit the
number of suggestions on the wire independently of the search population.

The following trade-offs informed the choice.

| Method | Useful for | Limitation |
| --- | --- | --- |
| [Full-text search](https://www.sqlite.org/fts5.html) | Names, part numbers and repeated terminology | Paraphrases may share no terms |
| [Static word vectors](https://huggingface.co/minishlab/potion-multilingual-128M) | Short questions and synonyms on a CPU | Vocabulary coverage varies and word order is lost |
| [Multilingual E5](https://huggingface.co/intfloat/multilingual-e5-small) | Context-sensitive representations | Separate runtime and model files, with slower initial indexing |
| Hybrid ranking | Combine independent evidence before consulting the fast model | Common terms and long repeated discussions can swamp good matches |

Prefer a packaged, replaceable local encoder with a lexical fallback.
Keep installation reproducible with a pinned dependency. No download at
daemon startup, separate credentials, network embedding API or extra
generation turn is required. A search result can be wrong. The fast model
interprets the request and can ask for clarification.

The local encoder uses [leanvec](https://www.npmjs.com/package/leanvec)
0.2.0, a pruned static vocabulary for Chinese, English, Russian and code.
The dependency adds about 87 MiB on disk including the vector table. Keep
its LICENSE and NOTICE with any redistributed package. The encoder opens
on demand and reads rows from that table with a 4 MiB row cache. Text
outside its vocabulary still participates in lexical matching. Failure to
open or read the table disables vectors for that process and logs a warning
without recording the query. Restart after fixing the local installation.

On a cold rebuild the encoder normalizes words with the dependency's
tokenizer and searches its unigram vocabulary by prefix. Stop expanding a
token as soon as no vocabulary entry begins with it. Compile the bundled
vocabulary once per process. File handles and cached rows belong to each
encoder. Regression tests compare the pooled vectors with the package
implementation. Preserve normalization, handling of unknown words and
unit length when updating the table or its decoder.

## Memory and visibility

- Derive an extractive topic summary and searchable history from the
  subject's visible user messages and architect replies. Include adopted
  messages only after explicit confirmation. Index new messages regardless
  of whether they came through the console or directly from a subject.
- Keep earlier topics searchable when later turns change the subject.
  Derive progress only from visible evidence. A question or request does
  not establish that an action completed.
- The subject transcript in SQLite is authoritative. Rebuilding derived
  data must not require native discovery, a remote model or replaying work.
  Clearing console history or compacting it must leave subject memory intact.
- Exclude console copies, tools, drafts, hidden reasoning, delegated jobs
  and private decision payloads. Do not scan external profiles. Renaming
  changes the searchable label. Archiving hides the subject, restoration
  makes its existing history available again and
  [deletion](12-session-management.md#archive-and-delete) erases it, whichever
  client asked for it.
- Compare an [archived subject](03-mainstage.md#archived-conversations) by its
  title and directory name only, and after the live subjects. Never read its
  messages for the index.
- Search hints are untrusted and specific to one request. Keep them out of
  the shared summary, worker instructions and durable console transcript.
  Limit disclosure to useful labels and bounded topic terms. Keep full
  messages, raw paths, native identifiers and vectors local.

The local summary references the first request, latest request and latest
architect reply separately. Redact sensitive patterns and omit fenced code,
links and forwarded context before splitting longer messages into passages
of up to 192 Unicode code points. This preserves short topics in the middle
of a discussion without generating a new summary on every turn.

Each cache tracks the last committed entry it has seen for one subject.
The ledger is append-only for a live subject. Its SQLite lookup index can
be added to an existing installation without a schema version change. A
cold reader replays visible subject entries, while a warm reader visits
only the new suffix. Hiding a subject evicts the cached view. Restoring it
rebuilds that view from the retained entries. No duplicate transcript or
embedding file needs a separate deletion policy.

## Selection

1. Freeze the caller's eligible subjects and history. Explicit identifiers,
   project paths, pending decisions and addressed replies keep their scope.
2. Search across eligible subjects and group matches by subject. Offer a
   small, diverse set of recipients within the fast model's input window.
3. Let the fast model choose a follow-up, separate task, question or direct
   reply. Ask when evidence is ambiguous. Do not dispatch based on search
   rank alone or silently change an explicit target.
4. Verify the proposal against this turn's candidates and current subject
   visibility. A clarification retains the original request. Recheck its
   chosen subject before sending the user's words exactly once.

Retrieval grants no authority to adopt, rename, archive, restore, cancel,
answer a question or delete. Those actions retain their own
[confirmation rules](12-session-management.md).

Paths in files, traces and pasted reports do not suppress topic search.
A literal project path can still narrow the shortlist alongside other
paths. The `workspaceMatch` hint identifies these candidates without
adding their absolute directories to the prompt. It is evidence of location
only. Retrieval still runs for a single subject in the named directory.
`topicMatch` reports whether local search found topical evidence for each
such candidate. It is a hint, not a decision: a follow-up without topic
words can report false, and the model still continues the subject when
the request follows up on its work. It is absent when retrieval does not run, for example with
an explicit subject ID, a pending selection or an empty ledger. A different
topic in the same directory starts a new subject. A mixed path match
alone cannot expose a waiting question. The [console](03-mainstage.md)
validates the workspace separately after the model proposes a recipient.

## Local ranking

Segment Unicode words, preserve compound identifiers and join adjacent
single characters in unspaced text. Compare exact terms using their
frequency across distinct subjects. When word boundaries differ, a shared
ideograph can reinforce a match. Such fragments cannot establish a match
on their own and do not appear individually in the hints. Compare
unit vectors with a dot product, require stronger similarity for short
queries, and combine this evidence with lexical overlap. A project basename
can help rank a subject when it occurs literally in the request. Keep the
label distinct from the topic terms. It cannot authorize a new directory.
A match from the label alone, or from short shared fragments, is not
topical evidence. Vector similarity alone counts only at the stricter
short-query floor, since unrelated text in one language often scores close
to the ranking floor. Lexical evidence requires two distinct full-weight
terms with enough combined rarity, or a distinctive exact identifier
containing both letters and digits. A single ordinary word can rank a
passage even when it cannot establish a shared topic. This holds when
there is only one subject or other projects use different vocabulary.
When a directory leaves a single eligible subject, measure term rarity
against all visible subjects. With neither strong semantic nor lexical
evidence, `topicMatch` is false and the candidate carries no terms.

Compare each passage separately and give the latest request and reply a
small preference. In longer discussions also compare a local summary
formed from the title, goal, latest request and reply. This lets clues
across messages reinforce each other. Keep the stronger of these two
signals. A repeated passage gets no additional votes.

Keep at most six distinct search matches. Preserve the strongest two for
disambiguation. Fill later slots with distinct evidence before reusing
identical matching text with the same project label. Reduce the rank of
near-duplicates so repeated reports leave room for other plausible topics.
Return at most five sorted terms from each matching passage or
summary. Prefer terms from the request and downweight wording shared by
many subjects. These limits bound what the console can add to a request.
The search still visits older subjects, including those absent from the
console transcript.

Cache features by immutable passage identity. Index construction yields to
the event loop while filling cold vectors. Shutdown cancels pending work.
A new subject message updates the summary and adds its own passages.
Existing passages keep their cached features.

## Evaluation

Test retrieval independently of final routing. Include old conversations,
paraphrases without literal title matches, common words, exact identifiers,
similar tasks in one directory, multilingual input, and queries with no
relevant subject. Count distinct subjects in the shortlist. Track cold
indexing separately from warm queries. Measure prompt size as unrelated
history grows. Check direct messages, adoption, restart, compaction,
concurrent requests, revalidation, and removal through the daemon.
Use synthetic history. Follow the [live test rules](../../tests/live/AGENTS.md)
for any paid validation.
