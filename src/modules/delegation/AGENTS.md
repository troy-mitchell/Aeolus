# Delegation policy and MCP

Compile delegation.yaml into run-scoped instructions and stage one
serial assignment or a validated dependency graph for the worker. The parent architect reviews the outcome.

- Combine fixed guidance with validated categories and configured aliases. Capture routed models and route revision without exposing the platform policy. Preserve the explicit required-delegation override for minor work.
- The architect must read the design and applicable project instructions and locate the owning subsystem before delegating. Keep optional verification guidance outside the native binding fingerprint. Check both native prompts and the MCP task description when changing these duties.
- Keep complexity decisions in the architect's interpretation of configured scopes. Do not hardcode category names, provider preferences or keyword routing.
- Accept only a task complexity proposal. Apply the local ceiling for serial and batch jobs. Keep native effort out of tool arguments.
- The architect specifies observable acceptance criteria and reviews whether tests catch faults. The executor implements and runs the checks. Verify the assignment, executor input and review packet separately.
- Keep prompt policy distinct from native tool permissions. Do not edit global client files.
- Offer only assigned categories. Reject client overrides of executor, directory or identity.
- At capture omit unavailable optional executors from both the prompt and tool categories. Preserve binding identity and existing policy snapshots. Do not downgrade required delegation implicitly.
- Keep report_wait independent of assignment and history access. Its only output is bounded wait evidence for supervision.
- Keep workspace_sessions independent of delegation. Bind the read to the
  live attempt and return only an aggregate count. Accept no path or ID.
- Keep search_work and read_work independent of delegate. A history-only attempt exposes no assignment tool.
- A staged receipt reserves an ID. The daemon owns acceptance and launch status. Preserve clarification after rejection and suppress premature acknowledgements.
- Keep current planning guidance consistent across prior bindings. Bound serial reasons to the shared enum. Repeated serial dispatch is advisory and must never block an eligible job.
- Stage one proposal per attempt exclusively and return promptly. Never wait inside MCP for a child that needs the parent's workspace.
- Validate batch scopes, review identity, bounds, names and acyclic edges in MCP, the worker and the daemon. Leave launch and isolation to control.
- Separate exclusive verification from independent edits. Keep named claims on the jobs using them and preserve verification-only restrictions on revision.
- Require an explicit decision and evidence on every batch return. Restrict takeover reviews to the current job with no new assignments.
- Revalidate the request in the worker. Wait for parent exit and process group drain before transferring the writer claim.
- Keep workspace proofs outside model arguments. A worker stamps an
  interrupted continuation at review completion. Verify the proof at
  collection and admission. Keep the failed child and its evidence intact.
- Derive the resume hint from the current parent and binding. Recheck at collection even if the tool accepted a proposal. Keep older worker receipts readable.
- Reject stale, cancelled or conflicting work. Keep delegation out of executor launches.
- Own the per-conversation switch in setting.ts. Keep the captured policy and native binding key independent of it. While off, offer no assignment tool except a decision on a pending batch review. Keep shared planning and review in guidance.ts. Direct parallel work to Aeolus executors with active assignments and to default-effort native subagents when off. A decision-only review must never request either kind of work.
- Keep manual completion separate from worker acceptance. Require a withdrawn job, satisfied prerequisites and evidence before releasing dependent work.
- Treat the switch marker as advisory. The MCP tool declines new work while it exists; the dispatcher's result handling stays the durable decision.

## Verification

Run `node --test tests/delegation.test.ts tests/mcp.test.ts tests/executors.test.ts tests/codex-profiles.test.ts`.
Race two servers, change policy, cancel after staging and verify the
child report reaches review only after workspace release.

See the [related guide](../../../docs/specs/08-orchestration.md) and [repository rules](../../../AGENTS.md).
