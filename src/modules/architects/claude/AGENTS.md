# Claude Code architect

Translate Claude Code's streaming session, control and usage events.
This adapter runs project work with bypassPermissions.

- Keep session creation distinct from resumption. Ignore events for foreign sessions.
- Keep project and local settings. Exclude personal instructions and automatic memory even when HOME is the project. Verify the collision with `node probes/profiles.ts claude --home`. Test first writes, compaction and resume. Run `node probes/profiles.ts claude` both with and without `--nested` to distinguish descendant discovery from explicit reads in sibling directories.
- Inject current policy once. Preserve project tools and gate native launches, workflows and revival together. Check the compact reminder independently of the first-write guard.
- Request explicit effort with the native launch flag. Leave it out of quota lookups and omit the flag entirely when unset.
- Correlate follow-up receipts with the submitted command. A final reply alone cannot acknowledge an input.
- Match interrupt acknowledgements by request ID. Retire only the command UUIDs named by a matching cancellation or terminal abort. Preserve usage from a matched abort and keep unrelated errors visible.
- Pair synthetic limit errors with structured denials in either order. Keep receipt and process settlement in the worker.
- Keep a live usage retry separate from a terminal refusal. Preserve operator retry settings. Only session-matched subscription windows can announce a native quota wait.
- Match task notifications to a local Agent or Task call. On resume, mark unfinished tasks as previous-session history until a correlated SendMessage revival. Verify the exact project and session before looking up a title. Fence older runs and ignore unaddressed, empty task notifications. Nested messages cannot acknowledge parent input or supply a parent answer.
- Request optional child summaries only on explicit opt-in. Separate task titles, progress summaries and notification reports. Publish public interstitial text only after a subsequent tool call.
- Gate live input on confirmed asynchronous launches and matching terminal events. Keep foreground calls and display updates out of this decision. Correlate an interrupted notification review by its native run ID without retiring a completed input.
- Match native background shell tasks to parent Bash calls. Publish only the count for display. Keep task handles, arguments and output private. Combine matched shell and child lifetimes for input and interrupt correlation. Counts alone cannot keep a channel open.
- Preserve child receipts during a parent API failure. Mark a report triggered solely by a task notification with an empty command list so it cannot answer pending input.
- Deduplicate usage and preserve the meaning of partial rate-limit events.
- Check both directory and session IDs in local history. Treat project slugs as non-unique. List open clients and refuse a selected session while another client holds it. Terminal hints never authorize a resume.
- Restrict deletion to one session. `storage.ts` lists the places that the client documents for a session ID. Check the documentation before adding one, add it to `claudeData` in `tests/session-clients.test.ts` and leave shared files alone. Check all of them before the transcript goes, and the transcript before the rest. Never use project purge or worktree removal.
- Keep quota reads independent of project turns, personal startup hooks and MCP resources. Exercise the control path before starting the project probe.

## Verification

Run `node --test tests/subagents.test.ts tests/subagent-history.test.ts tests/architect-activity.test.ts tests/session-clients.test.ts tests/native.test.ts tests/native-background.test.ts tests/quota.test.ts tests/daemon.test.ts`.
Check malformed controls, foreign session events, repeated usage and
rejected input while the original turn continues.

See the [related guide](../../../../docs/guide/configuration.md) and [repository rules](../../../../AGENTS.md).
