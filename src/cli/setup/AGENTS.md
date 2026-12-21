# Local setup

Own interactive and unattended configuration. Reuse core validation,
the environment checks, assignment compiler and executor adapters.

- Require a Fast model and an enabled local architect before applying a
  plan. Never send a model request, restart a daemon or change a session.
- Keep keys out of plans, drafts, previews, errors and command lines.
  Use owned private files. Never import personal client settings or login.
- Recheck reviewed inputs before each switch. Back up changed files,
  restore earlier writes on failure and preserve concurrent edits.
- Preserve advanced settings, custom delegation and existing executor
  profiles. Never silently replace an executable or account binding.

Run `node --test tests/setup*.test.ts` including the real CLI in a temporary
home. See [the repository rules](../../../AGENTS.md).
