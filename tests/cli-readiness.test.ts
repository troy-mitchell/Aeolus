import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { waitForDaemon } from "../src/cli/client.ts";

function startup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const child = {
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
  };
  let result = "waiting";
  let code = "ENOENT";
  const done = waitForDaemon(child, async () => {
    if (code === "invalid") throw new SyntaxError("Invalid health response");
    if (code) throw Object.assign(Error("Not ready"), { code });
  }).then(
    () => (result = "ready"),
    (error) => (result = error.message),
  );
  async function probe(after: number, error: string) {
    code = error;
    now += after;
    t.mock.timers.tick(after);
    await new Promise((resolve) => setImmediate(resolve));
    return result;
  }
  return { child, probe, done };
}

test("a live daemon can open its socket after the regular startup window", async (t) => {
  const { probe, done } = startup(t);
  for (let i = 0; i < 60; i++)
    assert.equal(await probe(100, "ENOENT"), "waiting");
  assert.equal(await probe(6000, "ECONNREFUSED"), "waiting");
  assert.equal(await probe(100, ""), "ready");
  await done;
});

test("the cold start allowance is bounded even if the process stays alive", async (t) => {
  const { probe, done } = startup(t);
  assert.equal(await probe(19_900, "ECONNREFUSED"), "waiting");
  assert.match(await probe(100, "ENOENT"), /Startup failed/);
  await done;
});

for (const [state, code] of [
  ["exited", "ENOENT"],
  ["signalled", "ECONNREFUSED"],
  ["invalid response", "invalid"],
  ["timeout", "ETIMEDOUT"],
  ["permission denied", "EACCES"],
]) {
  test(`no extra startup wait for ${state}`, async (t) => {
    const { child, probe, done } = startup(t);
    if (state === "exited") child.exitCode = 1;
    if (state === "signalled") child.signalCode = "SIGTERM";
    assert.equal(await probe(5900, code), "waiting");
    assert.match(await probe(100, code), /Startup failed/);
    await done;
  });
}

test("a child that exits during the longer wait gets no further allowance", async (t) => {
  const { child, probe, done } = startup(t);
  assert.equal(await probe(6500, "ENOENT"), "waiting");
  child.exitCode = 0;
  assert.match(await probe(100, "ENOENT"), /Startup failed/);
  await done;
});

test("another daemon can win the startup race if this child exits", async (t) => {
  const { child, probe, done } = startup(t);
  child.exitCode = 1;
  assert.equal(await probe(100, "ECONNREFUSED"), "waiting");
  assert.equal(await probe(100, ""), "ready");
  await done;
});
