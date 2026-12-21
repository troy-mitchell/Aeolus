# Pi Coding Agent executor

Use the installed Pi Coding Agent harness with a private agent directory
per configured executor alias.

- Preserve the PATH binding of legacy aliases. Use the same selected
  executable for normal jobs, MCP overlays and explicit recovery checks.
  Discover without execution. Check only a trusted user-selected binary.
- Read the provider and fixed default from the alias settings. Routed tasks
  pin an exact native model and verify Pi resolved it before transport.
- Pass explicit task effort through Pi's thinking option and check the resolved level before transport. Exercise clamping, fallback and revision without rewriting private settings.
- Never derive executor credentials, model or context settings from console roles.
- Leave the user's personal Pi directory and the executor profile unchanged by configuration loading.
- Read provider evidence from the attempt-local shutdown hook. Never infer a refusal from output text, a lost connection or a partial stream.
- Treat a final output limit as an interruption for both fixed and routed jobs. Keep the deliberately capped service check separate from task completion.
- Omit optional task output caps only on recognized wire formats. Preserve mandatory fields and private settings. Check the request body and the probe separately.
- Load the activity extension for fixed and routed launches. It writes tool names, fixed labels, identifiers and validated repetition flags only, never arguments, output or prompts. Keep it independent of the routing extension and its model guard.
- Run opt-in checks without project resources, tools or session storage. Preserve the private profile and disable automatic retries.
- Keep session files scoped to delegated work. Check profile identity before revision.
- Check the interrupted session's canonical private log, revision and working directory. Reject a different session before provider transport and fail closed on missing completion evidence.
- Run checks through Pi's native Bash boundary. Deliver completed jobs once and drain or cancel outstanding checks before exit. Keep full logs in the private client. Never put raw commands or outputs in activity records.
- Treat matching verification metadata as advisory. Missing, incomplete or changed inputs cannot establish a prior pass. Keep explicit project checks mandatory.
- Prefer command completion over fixed waits. Keep timing-sensitive tests intact and leave shell permissions unchanged.
- Keep testing duties specific to the executor on launch and revision. Preserve verification-only scope and exclude the architect's private instructions and tools.
- Reject unsupported inline options and incomplete profiles before launching.
- Load work and project skills explicitly. Keep project extensions independent of project model settings.
- Keep instruction discovery read-only. Never grant read credit for discovery or shell output. Batch only independent reads.
- Test nested instruction checks on new files and after compaction. A shared MCP view must preserve private sessions and leave alias configuration intact.

## Verification

Run `node --test tests/executors.test.ts tests/pi-profiles.test.ts tests/delegation.test.ts tests/delegation-recovery.test.ts`.
Check profile immutability, missing settings and revision continuity.
For CLI integration follow the [probe rules](../../../../probes/AGENTS.md).

See the [related guide](../../../../docs/guide/delegation.md) and [repository rules](../../../../AGENTS.md).
