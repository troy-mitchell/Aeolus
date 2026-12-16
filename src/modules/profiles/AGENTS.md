# Scoped agent profiles

Discover the two directories adjacent to the configured JSON file. Keep
console skill selection local, bounded and independent of project paths.
Project clients own native skill discovery and tool protocols. Keep the
work profile separate from model selection, login and session storage.

- Never use model output as a path or command. Recheck a selected skill.
- Do not persist MCP values in a run, a command line or an error.
- Preserve project-local customization and native session identities.
  Fail closed if a requested source cannot be isolated.
- Share directory traversal for nested instruction revisions. Each client chooses its file names and owns evidence of successful reads.

Run `node --test tests/profiles.test.ts` with temporary homes. See
[configuration](../../../docs/specs/02-capability-hub.md) and the
[repository rules](../../../AGENTS.md).
