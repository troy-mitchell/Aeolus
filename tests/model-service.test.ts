import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelService } from "../src/modules/models/index.ts";
import { loadModels } from "../src/core/models.ts";
import type {
  ModelRequest,
  ModelResult,
  ModelInput,
} from "../src/contracts/model.ts";
const fast = { model: "fixture", baseUrl: "http://localhost:4500/v1" };
const settings = loadModels(".", { fast }).fast;
const input: ModelInput = {
  kind: "summary",
  tools: [],
  text: "input",
  history: "",
  system: "summarize",
};
const response: ModelResult = { model: "fixture", output: { text: "summary" } };
test("provider selection preserves endpoint defaults and rejects unavailable routes before login", () => {
  assert.equal(settings.provider, "openai-compatible");
  assert.deepEqual(
    loadModels(".", { fast: { ...fast, provider: "openai-compatible" } }).fast
      .model,
    settings.model,
  );
  for (const provider of ["codex", "claude", "typo", ""])
    assert.throws(
      () => loadModels(".", { fast: { ...fast, provider } }),
      /provider/,
    );
});
test("concurrent calls cancel independently, late results cannot change totals and shutdown drains requests", async () => {
  const pending = new Map<
    string,
    { request: ModelRequest; resolve: (out: ModelResult) => void }
  >();
  const service = new ModelService(
    new Map([
      [
        settings.provider,
        async () => ({
          infer: (_, request) =>
            new Promise<ModelResult>((resolve) =>
              pending.set(request.id, { request, resolve }),
            ),
        }),
      ],
    ]),
  );
  const controller = new AbortController();
  const a = service.infer(settings, input, controller.signal);
  const b = service.infer(settings, input);
  const c = service.infer(settings, input);
  await new Promise((r) => setImmediate(r));
  assert.equal(pending.size, 3);
  const [first, second, third] = [...pending.values()];
  assert(first.request.deadline > Date.now());
  second.resolve({ ...response, usage: { input: 12, output: 3 } });
  assert.deepEqual(await b, response.output);
  controller.abort();
  await assert.rejects(a, /cancelled/);
  assert(first.request.signal.aborted);
  assert(!third.request.signal.aborted);
  first.resolve({ ...response, usage: { input: 300, output: 400 } });
  service.stop();
  await assert.rejects(c, /stopped/);
  assert(third.request.signal.aborted);
  await assert.rejects(service.infer(settings, input), /stopped/);
  assert.equal(service.totals.calls, 3);
  assert.equal(service.totals.metered, 1);
  assert.equal(service.totals.input, 12);
  assert.equal(service.totals.output, 3);
  assert(service.totals.elapsedMs > 0);
});
test("thinking is reported while a turn runs, and a broken reader changes no answer", async () => {
  const pending: { request: ModelRequest; resolve: () => void }[] = [];
  const service = new ModelService(
    new Map([
      [
        settings.provider,
        async () => ({
          infer: (_, request) =>
            new Promise<ModelResult>((resolve) =>
              pending.push({ request, resolve: () => resolve(response) }),
            ),
        }),
      ],
    ]),
    50,
  );
  const next = () => new Promise((r) => setImmediate(r));
  const report = ({ request }: (typeof pending)[number], text: string) => {
    assert(request.kind === "turn" && request.onThinking);
    request.onThinking({ text });
  };
  const seen: string[] = [];
  const turn: ModelInput = {
    ...input,
    kind: "turn",
    onThinking: ({ text }) => {
      seen.push(text!);
      if (text === "broken") throw Error("Reader failed");
    },
  };
  const answered = service.infer(settings, turn);
  await next();
  report(pending[0], "first");
  report(pending[0], "broken");
  report(pending[0], "second");
  pending[0].resolve();
  assert.deepEqual(await answered, response.output);
  report(pending[0], "late");

  const controller = new AbortController();
  const cancelled = service.infer(settings, turn, controller.signal);
  const expired = service.infer(settings, turn);
  await next();
  controller.abort();
  report(pending[1], "late");
  await assert.rejects(cancelled, /cancelled/);
  await assert.rejects(expired, /timed out/);
  report(pending[2], "late");
  assert.deepEqual(seen, ["first", "broken", "second"]);
});
test("cold startup is inside the deadline, with no retries or model substitution", async () => {
  let count = 0;
  const infer = async () => {
    count++;
    return response;
  };
  const delayed = Promise.withResolvers<{ infer: typeof infer }>();
  const service = new ModelService(
    new Map([[settings.provider, () => delayed.promise]]),
    10,
  );
  await assert.rejects(service.infer(settings, input), /timed out/);
  delayed.resolve({ infer });
  await new Promise((r) => setImmediate(r));
  assert.equal(count, 0);
  assert.deepEqual(await service.infer(settings, input), response.output);
  await assert.rejects(
    service.infer({ ...settings, model: "different" }, input),
    /Unexpected/,
  );
  await assert.rejects(
    service.infer({ ...settings, provider: "other" }, input),
    /Unavailable/,
  );
  await assert.rejects(
    service.infer(settings, input, AbortSignal.abort()),
    /aborted/,
  );
  assert.equal(count, 2);
});

test("every transport must satisfy the same console and summary schemas", async () => {
  const { infer } = await import("../src/modules/mainstage/inference.ts");
  const requests: ModelRequest[] = [];
  let result: ModelResult = response;
  const service = new ModelService(
    new Map([
      [
        settings.provider,
        async () => ({
          infer: async (_, request) => {
            requests.push(request);
            return result;
          },
        }),
      ],
    ]),
  );
  const ask = () =>
    infer(service, settings, "inspect", "turn", "bounded history");
  const compact = () => infer(service, settings, "prefix");
  assert.deepEqual(await compact(), { name: "direct", text: "summary" });
  assert.equal(requests[0].kind, "summary");
  assert.deepEqual(requests[0].tools, []);
  assert.equal(requests[0].history, "");
  result = {
    ...response,
    output: { call: { name: "subject_list", arguments: {} } },
  };
  await assert.rejects(compact(), /Unexpected/);
  assert.deepEqual(await ask(), { name: "subject_list" });
  assert.equal(requests[2].kind, "turn");
  assert.equal(requests[2].history, "bounded history");
  assert.deepEqual(requests[2].tools.map((t) => t.name).sort(), [
    "answer_question",
    "ask_user",
    "cancel_run",
    "clarify_target",
    "dispatch_to_subject",
    "find_sessions",
    "inbox_list",
    "manage_subject",
    "subject_list",
    "subject_status",
  ]);
  for (const call of [
    { name: "__proto__", arguments: {} },
    { name: "exec", arguments: {} },
    { name: "subject_list", arguments: { extra: "unexpected" } },
    {
      name: "dispatch_to_subject",
      arguments: {
        exchangeId: "turn",
        newTopic: { title: "ok", executor: "evil" },
      },
    },
    { name: "cancel_run", arguments: { exchangeId: 1, subjectId: "other" } },
  ]) {
    result = { ...response, output: { call } };
    await assert.rejects(ask(), /Unexpected|Invalid/);
  }
  result = { ...response, output: { text: " " } };
  await assert.rejects(ask(), /no usable reply/);
  result = {
    ...response,
    output: {
      text: "ambiguous",
      call: { name: "subject_list", arguments: {} },
    },
  };
  await assert.rejects(ask(), /no usable reply/);
});

test("a rejected provider call is never retried or redirected to another provider", async () => {
  let calls = 0;
  const service = new ModelService(
    new Map([
      [
        settings.provider,
        async () => ({
          infer: async () => {
            calls++;
            throw Error("Quota exhausted");
          },
        }),
      ],
      [
        "other",
        async () => ({
          infer: async () => {
            assert.fail("silent fallback");
          },
        }),
      ],
    ]),
  );
  await assert.rejects(service.infer(settings, input), /Quota exhausted/);
  assert.equal(calls, 1);
  assert.equal(service.totals.calls, 1);
  assert.equal(service.totals.metered, 0);
});
