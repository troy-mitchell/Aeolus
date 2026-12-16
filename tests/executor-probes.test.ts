import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import type { Config } from "../src/core/config.ts";
import type { ExecutorModule } from "../src/contracts/executor.ts";
import { aliases, profile, routing } from "./executor-routing-fixture.ts";
const root = mkdtempSync("/tmp/aeolus-probe-tests-");
process.env.AEOLUS_HOME = root;
const { Store } = await import("../src/core/db.ts");
const { configuration } =
  await import("../src/modules/executor-routing/config.ts");
const { ExecutorRouting } =
  await import("../src/modules/executor-routing/index.ts");
const { pi } = await import("../src/modules/executors/pi/index.ts");
const { probe } = await import("../src/modules/executors/pi/probe.ts");
const db = new Store();
after(() => {
  db.db.close();
  rmSync(root, { recursive: true, force: true });
});
const cfg: Config = {
  dir: root,
  executors: aliases,
  architect: { adapter: "claude" },
};
const target = { platform: "secondary", model: "native", modelId: "two" };
const source = { platform: "secondary" };
const dir = profile(root, "second");
const script = (body: string) =>
  writeFileSync(root + "/check", "#!/bin/sh\ncat >> requests\n" + body + "\n", {
    mode: 0o700,
  });
const healthy = 'echo \'{"status":"healthy"}\'';
const requests = () =>
  readFileSync(root + "/requests", "utf8")
    .trim()
    .split("\n")
    .map((s) => JSON.parse(s));
function setup(
  recovery: object,
  options: {
    metered?: boolean;
    scope?: "model" | "platform";
    unused?: boolean;
  } = {},
) {
  db.db.exec("DELETE FROM executor_state");
  writeFileSync(root + "/requests", "");
  const config = configuration(
    {
      ...routing,
      routes: options.unused
        ? { normal: { priority: ["primary"] } }
        : routing.routes,
      platforms: {
        ...routing.platforms,
        secondary: {
          ...routing.platforms.secondary,
          budget: options.metered ? "day" : undefined,
          health: { failures: { consecutive: 1 }, cooldown: "1s", recovery },
        },
      },
    },
    root,
    aliases,
  );
  const create = () => new ExecutorRouting(db, cfg, config);
  const service = create();
  const h = service.health;
  const at = Date.now() - 5000;
  const ticket = h.begin(target, "run", "attempt", at);
  h.finish(
    target,
    ticket,
    { kind: options.scope ?? "platform", rejected: false },
    at,
  );
  return { probes: service.probes, h, create, service, at };
}
const recovery = {
  mode: "script",
  command: "./check",
  interval: "20s",
  consecutiveSuccesses: 2,
};
test("only due inactive sources run checks and each source must recover on its own", async () => {
  script(healthy);
  const { h, service, probes, at } = setup(recovery);
  assert(!h.allowed(target));
  probes.tick(at + 999);
  assert(!h.view(source).trial);
  probes.tick();
  probes.tick();
  assert(h.view(source).trial);
  await probes.drain();
  assert.equal(h.view(source).successes, 1);
  assert.equal(h.view(source).phase, "recovering");
  assert.deepEqual(requests(), [
    {
      version: 1,
      scope: "platform",
      platform: "secondary",
      model: "native",
      modelId: "two",
      executor: "second",
    },
  ]);
  probes.tick();
  await probes.drain();
  assert.equal(requests().length, 1);
  probes.tick(h.view(source).next!);
  await probes.drain();
  assert.equal(h.view(source).phase, "healthy");
  probes.tick(Date.now() + 120000);
  await probes.drain();
  assert.equal(requests().length, 2);
  service.stop();
});
test("failed, malformed and late script replies do not reopen admission", async () => {
  const { h, probes, service } = setup(recovery, { scope: "model" });
  script('echo \'{"status":"unhealthy"}\'');
  probes.tick();
  await probes.drain();
  assert.equal(h.view(target).phase, "unhealthy");
  assert.equal(requests()[0].scope, "model");
  assert(h.view(source).eligible);
  script("echo bad");
  probes.tick(h.view(target).next!);
  await probes.drain();
  assert(!h.view(target).eligible);
  assert.equal(h.view(target).successes, 0);
  const at = h.view(target).next!;
  h.claim(target, "late", at, at + 1000);
  h.settle(target, "other", { kind: "success", rejected: false }, at);
  assert(h.view(target).trial);
  h.settle(target, "late", { kind: "success", rejected: false }, at + 2000);
  assert(!h.view(target).trial);
  assert(!h.view(target).eligible);
  service.stop();
});
test("shutdown and restart preserve the active lease and discard late completions", async () => {
  const { probes, service, create } = setup(recovery);
  script("sleep 5\n" + healthy);
  probes.tick();
  service.stop();
  await probes.drain();
  probes.tick();
  const restarted = create();
  assert(restarted.health.view(source).trial);
  restarted.health.reconcile();
  assert(restarted.health.view(source).trial);
  restarted.health.reconcile(Date.now() + 60000);
  assert(!restarted.health.view(source).trial);
  assert(!restarted.health.view(source).eligible);
  restarted.stop();
});
test("a model check outstanding at restart also delays other checks on its platform", async () => {
  script(healthy);
  const { service, create, h, at } = setup(recovery, { scope: "model" });
  const other = { ...target, model: "other", modelId: "two-more" };
  const ticket = h.begin(other, "other", "attempt", at);
  h.finish(other, ticket, { kind: "model", rejected: false }, at);
  const now = Date.now();
  h.claim(target, "outstanding", now, now + 15000);
  service.stop();
  const restarted = create();
  restarted.probes.tick(now);
  await restarted.probes.drain();
  assert.equal(readFileSync(root + "/requests", "utf8"), "");
  restarted.health.reconcile(now + 15000);
  restarted.probes.tick(now + 15000);
  await restarted.probes.drain();
  assert.deepEqual(
    requests().map((r) => r.modelId),
    ["two-more"],
  );
  restarted.stop();
});
test("service errors during a model check respect platform retry timing and block narrower checks", async () => {
  const { service, h, probes } = setup(recovery, { scope: "model" });
  const now = Date.now();
  const result = {
    kind: "platform" as const,
    rejected: false,
    retryAt: now + 60000,
  };
  h.claim(target, "probe", now, now + 1000);
  h.settle(target, "probe", result, now);
  assert.equal(h.view(source).phase, "unhealthy");
  assert.equal(h.view(source).blocked, "throttled");
  assert(!h.due(source, now + 30000));
  assert(!h.due(target, now + 30000));
  assert(h.due(source, now + 60000));
  script('echo \'{"status":"unhealthy"}\'');
  probes.tick(now + 60000);
  await probes.drain();
  assert.equal(h.view(source).phase, "unhealthy");
  assert.deepEqual(
    requests().map((r) => r.scope),
    ["platform"],
  );
  service.stop();
});
test("inference checks use the affected native model, share reservations and stop after recovery", async (t) => {
  let seen = 0;
  t.mock.method(
    pi as Required<ExecutorModule>,
    "probe",
    async (alias: string, home: string, request: unknown) => {
      assert.equal(alias, "second");
      assert.equal(home, root);
      assert.deepEqual(request, { ...target, account: "meter" });
      seen++;
      return { kind: "success", rejected: false };
    },
  );
  const { h, probes, service } = setup(
    { mode: "inference", interval: "10s", consecutiveSuccesses: 1 },
    { scope: "model", metered: true },
  );
  probes.tick();
  await probes.drain();
  assert.equal(seen, 0);
  writeFileSync(
    root + "/read",
    "#!/bin/sh\necho '" +
      JSON.stringify({
        version: 1,
        items: [
          {
            id: "daily",
            name: "Daily",
            unit: "calls",
            type: "requests",
            remaining: 2,
          },
        ],
      }) +
      "'\n",
    { mode: 0o700 },
  );
  await service.accounts.all();
  probes.tick();
  await probes.drain();
  assert.equal(seen, 1);
  assert.equal(service.budgets.view("day").reserved, 1);
  assert(h.allowed(target));
  probes.tick(Date.now() + 60000);
  await probes.drain();
  assert.equal(seen, 1);
  service.stop();
});
test("a new profile, an unused platform and passive mode do not run a script", async () => {
  script(healthy);
  const { probes, service } = setup(recovery);
  writeFileSync(
    dir + "/settings.json",
    JSON.stringify({ defaultProvider: "other" }),
  );
  probes.tick();
  await probes.drain();
  assert.equal(requestsWithoutBlank(), 0);
  service.stop();
  profile(root, "second");
  const unused = setup(recovery, { unused: true });
  unused.probes.tick();
  await unused.probes.drain();
  assert.equal(requestsWithoutBlank(), 0);
  unused.service.stop();
  const passive = setup({ mode: "task" });
  passive.probes.tick();
  await passive.probes.drain();
  assert.equal(requestsWithoutBlank(), 0);
  passive.service.stop();
  function requestsWithoutBlank() {
    return readFileSync(root + "/requests", "utf8").length;
  }
});
test("the disposable Pi check keeps tools, history, retries and inherited secrets out of the request", async () => {
  const ac = new AbortController();
  for (const [code, kind, out, expected] of [
    [0, "success", "OK", "success"],
    [0, "success", "", ""],
    [1, "success", "OK", ""],
    [1, "platform", "", "platform"],
    [0, "platform", "OK", ""],
  ] as const) {
    let work = "";
    const event = await probe(
      dir,
      "fixture/two",
      5000,
      ac.signal,
      async (bin, args, cwd, input, timeout, signal, env) => {
        work = cwd;
        assert.equal(bin, "/usr/bin/bwrap");
        for (const option of [
          "--no-tools",
          "--no-skills",
          "--no-context-files",
          "--no-mcp",
          "--no-session",
          "--offline",
          "--aeolus-check",
          "fixture/two",
        ])
          assert(args.includes(option));
        assert(!args.includes("--session"));
        assert.equal(input, "OK");
        assert.equal(timeout, 5000);
        assert.equal(signal, ac.signal);
        assert.equal(env.HOME, cwd);
        assert.deepEqual(Object.keys(env).sort(), [
          "HOME",
          "LANG",
          "PATH",
          "TZ",
        ]);
        assert.equal(
          JSON.parse(readFileSync(cwd + "/settings.json", "utf8")).retry
            .provider.maxRetries,
          0,
        );
        writeFileSync(
          args[args.indexOf("--aeolus-observation") + 1],
          JSON.stringify({ kind, rejected: false }),
        );
        return { code, stdout: Buffer.from(out) };
      },
    );
    assert.equal(event?.kind ?? "", expected);
    assert(!existsSync(work));
  }
  ac.abort();
  await assert.rejects(
    pi.probe!("second", root, target, 2000, ac.signal),
    /Stopped/,
  );
});
