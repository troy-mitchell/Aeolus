# Opt-in inference tests

These requests can consume real subscription or API usage. Keep discovery
free of side effects and outside the normal test command and CI.

- Obtain explicit permission for each run, including the intended provider, model and scope. Prior permission does not carry over.
- Require the explicit --allow-live flag before loading settings. Check the selected model and expected call count against the approved scope.
- Use disposable state and short synthetic prompts. Keep personal history, source code and credentials out of prompts and logs.
- For routing checks stop at the proposed action. Never start project work as a side effect.
- Stop on unexpected routing, authentication failure or a reached limit. Avoid automatic retries.
- Report calls, elapsed time and available usage. Separate observations from estimates.

## Scope of the routing suite

The full suite registers eight independent cases with nine calls to
`ask`. These are routing attempts, not a billing cap. A failed case
does not prevent later cases from starting. Do not use the full command
under a smaller allowance or a stop-on-first-failure requirement.

The separate `--follow-ups` mode runs one sequential scenario with at most
four fast turns. It blocks summary requests and stops on the first routing
mismatch. Check the scoped lookup proposal and target IDs. Never execute native discovery in the live runner.

The independent `--management MODEL_ID` mode requires the exact approved
endpoint model ID and stops after at most four routing turns. It checks
discovery, rename, archive and local deletion proposals. Never submit these
proposals or supply confirmations from a live runner.

The independent `--conversation MODEL_ID` mode checks eight turns in
synthetic conversations. Stop on the first mismatch. Seed the selection
locally, record only the proposed recipient and never run adoption or
dispatch. Keep names, native IDs and personal messages out of requests.

The independent `--adoption MODEL_ID` mode checks at most six turns.
Verify repeated and rephrased availability questions, closure alone and
closure with new work. Check the original text selected by the proposal,
including constraints. Use a synthetic pending selection, stop on the first
mismatch and never load native history or dispatch work.

The independent `--topics MODEL_ID` mode checks at most six fast turns.
Keep subject messages synthetic. Check the shortlist before each call,
then inspect both the raw proposal and the validated plan. Do not count
a rejected recipient as a successful clarification. Stop at the first
unexpected result and never merge the plan.

The independent `--workspace MODEL_ID` mode checks at most six fast turns
in a synthetic project directory. Seed subjects locally. Check
`workspaceMatch` and `topicMatch` before each call, then the raw proposal
and the validated plan. A new topic must propose `newTopic` with that
directory, and a follow-up must keep its subject. Stop at the first
mismatch and never merge the plan.

Run `pnpm test:fast --allow-live --reports MODEL_ID` with separate approval
for up to twelve fast calls. Check translation, shortening, a preview
follow-up, planning, fresh verification and comparison. Stop at the first
mismatch. Only save synthetic direct answers. Never merge a dispatch.

The independent `--paths MODEL_ID` mode checks at most six fast turns.
Start with an empty ledger and a synthetic review link. Seed a completed
report for the remaining cases. Verify the proposed target,
the validated workspace and the exact compiled user request. Stop on the
first mismatch. Never read referenced files or execute the proposal.

The runner uses a temporary profile root so personal preferences and skill requests cannot enter the test. It replaces HOME with a disposable directory. It cannot assume
access to an existing native CLI login. Never copy credentials into fixtures.

## Verification

Run `node --test tests/fast-opt-in.test.ts` offline. Confirm refusal
without the flag occurs before configuration access. Follow the approved
procedure in the guide only for the authorized run.

See the [related guide](../../docs/PROBES.md) and [repository rules](../../AGENTS.md).
