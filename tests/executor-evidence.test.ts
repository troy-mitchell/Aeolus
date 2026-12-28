import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { observation } from "../src/modules/executors/observation.ts";
import routed, { classify } from "../src/modules/executors/pi/routing.ts";
const dir = mkdtempSync("/tmp/aeolus-evidence-");
after(() => rmSync(dir, { recursive: true, force: true }));

test("the Pi adapter distinguishes service, model, account and temporary failures using native evidence", () => {
  for (const status of [500, 502, 503, 504])
    assert.equal(classify(status, ""), "platform");
  for (const status of [401, 403])
    assert.equal(classify(status, ""), "authentication");
  assert.equal(classify(429, ""), "throttled");
  assert.equal(classify(402, ""), "quota");
  assert.equal(
    classify(429, '429: {"error":{"code":"insufficient_quota"}}'),
    "quota",
  );
  assert.equal(classify(404, '404: {"type":"model_not_found"}'), "model");
  assert.equal(classify(503, "503: not-json"), "platform");
  assert.equal(classify(503, "503: {}"), "platform");
  assert.equal(classify(200, "", "model_error"), "model");
  assert.equal(
    classify(undefined, "Connection error.: ETIMEDOUT: test"),
    "platform",
  );
  for (const text of [
    "503",
    "Compiler: quota exhausted",
    '404: {"code":"model_not_found"}',
    "Model did not respond",
  ]) {
    assert.equal(classify(undefined, text), undefined);
    assert.equal(classify(200, text), undefined);
  }
  assert.equal(classify(404, "Unknown endpoint"), undefined);
});

test("only a definitive initial refusal without tools or a stream can permit another launch", () => {
  const signal = (
    events: [string, any][],
    stopReason = "error",
    probe = false,
    fixed = false,
  ) => {
    const file = join(dir, crypto.randomUUID());
    type Handler = Parameters<Parameters<typeof routed>[0]["on"]>[1];
    const handlers = new Map<string, Handler>();
    routed({
      registerFlag() {},
      getFlag(name) {
        if (fixed)
          return name === "aeolus-fixed-observation" ? file : undefined;
        if (name === "aeolus-check" && probe) return "once";
        return name === "aeolus-target"
          ? "test/model"
          : name === "aeolus-observation"
            ? file
            : undefined;
      },
      on: (name, fn) => handlers.set(name, fn),
    });
    const fire = (name: string, event: object = {}) =>
      handlers.get(name)!(event, { model: { provider: "test", id: "model" } });
    fire("before_provider_request");
    for (const [name, event] of events) fire(name, event);
    fire("message_end", { message: { role: "user" } });
    fire("message_end", { message: { role: "assistant", stopReason } });
    fire("session_shutdown");
    return observation(file);
  };
  const http = "after_provider_response";
  const unavailable: [string, object] = [
    http,
    { status: 503, headers: { "retry-after": "4" } },
  ];
  const before = Date.now();
  const error = signal([unavailable]);
  assert(error?.rejected && error.retryAt! >= before + 4000);
  for (const status of [401, 402, 403, 429])
    assert(signal([[http, { status }]])?.rejected);
  for (const status of [500, 502, 504])
    assert.equal(signal([[http, { status }]])?.rejected, false);
  for (const status of [400, 404])
    assert.equal(signal([[http, { status }]]), undefined);
  for (const event of [
    "tool_call",
    "tool_execution_start",
    "before_provider_request",
    http,
    "provider_stream_event",
  ]) {
    assert.equal(signal([[event, {}], unavailable])?.rejected, false);
  }
  const stream = signal([
    [http, { status: 200 }],
    [
      "provider_stream_event",
      { data: { error: { code: "model_overloaded" } } },
    ],
  ]);
  assert.equal(stream?.kind, "model");
  assert.equal(stream?.rejected, false);
  assert.equal(
    signal([["provider_stream_event", { data: { error: 5 } }]]),
    undefined,
  );
  assert.equal(
    signal([[http, { status: 429, headers: { "retry-after": "invalid" } }]])
      ?.retryAt,
    undefined,
  );
  const later = "Mon, 01 Jan 2029 00:00:00 GMT";
  assert.equal(
    signal([[http, { status: 429, headers: { "retry-after": later } }]])
      ?.retryAt,
    Date.parse(later),
  );
  assert.equal(signal([], "stop")?.kind, "success");
  assert.equal(signal([], "length", true)?.kind, "success");
  assert.equal(signal([], "length", false, true)?.kind, "output_limit");
  const capped = signal(
    [
      ["tool_execution_start", {}],
      [http, { status: 200 }],
    ],
    "length",
  );
  assert.equal(capped?.kind, "output_limit");
  assert.equal(capped?.rejected, false);
  const earlier: [string, object] = [
    "message_end",
    { message: { role: "assistant", stopReason: "length" } },
  ];
  assert.equal(
    signal([earlier, ["before_provider_request", {}]], "stop")?.kind,
    "success",
  );
  assert.equal(signal([earlier], "aborted"), undefined);
  assert.equal(signal([], "aborted"), undefined);
});
test("untrusted or partial evidence files never supply an observation", () => {
  const file = join(dir, "bad");
  assert.equal(observation(file), undefined);
  assert.equal(observation(dir), undefined);
  writeFileSync(file, '{"kind":');
  assert.equal(observation(file), undefined);
  const row = JSON.stringify({ kind: "model", rejected: true });
  writeFileSync(file, row.padEnd(512));
  assert.equal(observation(file)?.kind, "model");
  for (const size of [513, 4096]) {
    writeFileSync(file, row.padEnd(size));
    assert.equal(observation(file), undefined);
  }
  for (const data of [
    "x".repeat(513),
    null,
    { kind: "fake" },
    { kind: "success", rejected: "wrong" },
    { kind: "success", rejected: true },
    { kind: "success", rejected: false, retryAt: 10 },
    { kind: "output_limit", rejected: true },
    { kind: "output_limit", rejected: false, retryAt: 10 },
    { kind: "model", rejected: true, extra: "unexpected" },
    { kind: "quota", rejected: true, retryAt: Number.MAX_SAFE_INTEGER },
    { kind: "platform", rejected: true, retryAt: -1 },
  ]) {
    writeFileSync(file, JSON.stringify(data));
    assert.equal(observation(file), undefined);
  }
  const target = join(dir, "target");
  writeFileSync(target, JSON.stringify({ kind: "success", rejected: false }));
  symlinkSync(target, join(dir, "link"));
  assert.equal(observation(join(dir, "link")), undefined);
});

test("a minimal inference check caps supported payloads and refuses additional requests", (t) => {
  t.mock.method(process, "exit", (code: number) => {
    throw Error(String(code));
  });
  for (const payload of [
    { max_output_tokens: 128 },
    { max_completion_tokens: 64 },
    { max_tokens: 8 },
    { generationConfig: { maxOutputTokens: 4096 } },
  ]) {
    routed({
      registerFlag() {},
      getFlag(name) {
        return name === "aeolus-target"
          ? "a/b"
          : name === "aeolus-check"
            ? "once"
            : undefined;
      },
      on(name, fn) {
        if (name !== "before_provider_request") return;
        const ctx = { model: { provider: "a", id: "b" } };
        assert.equal(fn({ payload }, ctx), payload);
        assert(
          JSON.stringify(payload).includes("16") || payload.max_tokens === 8,
        );
        assert.throws(() => fn({ payload }, ctx), /78/);
      },
    });
  }
});

test("fixed and routed tasks omit only optional counts on each supported wire format", () => {
  const cases: [string, object, object][] = [
    ["openai-completions", { max_tokens: 16384 }, {}],
    ["openai-completions", { max_completion_tokens: 50000 }, {}],
    ...[
      "openai-responses",
      "azure-openai-responses",
      "openai-codex-responses",
    ].map((api): [string, object, object] => [
      api,
      { max_output_tokens: 16384 },
      {},
    ]),
    [
      "google-generative-ai",
      { config: { maxOutputTokens: 8192, temperature: 0.5 } },
      { config: { temperature: 0.5 } },
    ],
    [
      "google-vertex",
      { generationConfig: { maxOutputTokens: 8192 } },
      { generationConfig: {} },
    ],
    [
      "google-interactions",
      { generation_config: { max_output_tokens: 512 } },
      { generation_config: {} },
    ],
    ["mistral-conversations", { maxTokens: 1024 }, {}],
    [
      "pi-messages",
      { options: { maxTokens: 2048, reasoning: "high" } },
      { options: { reasoning: "high" } },
    ],
    ["anthropic-messages", { max_tokens: 128000 }, { max_tokens: 128000 }],
    [
      "bedrock-converse-stream",
      { inferenceConfig: { maxTokens: 4096 } },
      { inferenceConfig: { maxTokens: 4096 } },
    ],
    ["other-api", { max_tokens: 512 }, { max_tokens: 512 }],
  ];
  for (const fixed of [true, false])
    for (const [api, fields, expected] of cases) {
      routed({
        registerFlag() {},
        getFlag(name) {
          return fixed
            ? name === "aeolus-fixed-observation"
              ? "file"
              : undefined
            : name === "aeolus-target"
              ? "p/m"
              : undefined;
        },
        on(name, fn) {
          if (name !== "before_provider_request") return;
          for (let i = 0; i < 2; i++) {
            const common = {
              model: "m",
              messages: [{ content: "max_tokens" }],
              reasoning_effort: "low",
              tools: [{ max_tokens: 45 }],
            };
            const payload = { ...common, ...structuredClone(fields) };
            assert.deepEqual(
              fn({ payload }, { model: { provider: "p", id: "m", api } }),
              { ...common, ...expected },
              api,
            );
          }
        },
      });
    }
});

test("probe caps nested fields without raising smaller budgets or removing counts", () => {
  for (const [owner, key] of [
    ["config", "maxOutputTokens"],
    ["inferenceConfig", "maxTokens"],
    ["options", "maxTokens"],
    ["generation_config", "max_output_tokens"],
  ]) {
    for (const n of [8, 1000]) {
      routed({
        registerFlag() {},
        getFlag(name) {
          return name === "aeolus-check"
            ? "once"
            : name === "aeolus-target"
              ? "p/m"
              : undefined;
        },
        on(name, fn) {
          if (name !== "before_provider_request") return;
          const payload = { [owner]: { [key]: n } };
          assert.deepEqual(
            fn({ payload }, { model: { id: "m", provider: "p" } }),
            { [owner]: { [key]: Math.min(16, n) } },
          );
        },
      });
    }
  }
});
