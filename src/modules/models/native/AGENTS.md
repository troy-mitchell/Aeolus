# Sandboxed console clients

Run official clients for individual fast requests. Keep their read-only
console role separate from the project architect adapters.

- Require full native model IDs for console roles and the client's own login. Do not import endpoint keys or create independent persistent profiles.
- Use the common private fast path with a separate temporary mount per invocation.
- Preserve the sandbox, restricted client options and environment filtering. Fail closed when prerequisites are missing.
- Keep project contents, personal history, tools and configuration out of requests.
- Keep console model pins strict. An isolated architect inspection can
  use the client's native default only when the current configuration omits a model. Verify the
  reported model and reject actions or an unexpected client response.
- Keep system prompts off command lines. Reserve input file descriptors before allocating sandbox masks.
- Pass the current request separately from untrusted history. Decode only the expected result.
- Report thinking of a console turn through `thinkingParts`. Ask for it only
  when `onThinking` is set. Treat it as untrusted and never as an answer.
- Mark lines that only report progress, so that a long stream does not use
  up the limit of a response. Keep both limits.
- Terminate children on timeout or cancellation. Keep persistent context in Aeolus.

## Verification

Run `node --test tests/native-console.test.ts`. Check the sandbox cases
actually ran. Verify simultaneous processes see isolated scratch files,
the host directory stays empty and malformed results fail safely.
Use [live rules](../../../../tests/live/AGENTS.md) for subscription calls.

See the [related guide](../../../../docs/specs/10-model-providers.md) and [repository rules](../../../../AGENTS.md).
