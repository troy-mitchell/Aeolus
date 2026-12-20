import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { WebSocket } from "ws";
import { trustedListener } from "../src/server/web.ts";
import { setup } from "./fixture.ts";
import { config } from "../src/core/config.ts";
test("browser requires a private listener and validated configuration", async (t) => {
  const f = await setup();
  t.after(f.close);
  const file = f.dir + "/config/config.json";
  assert.equal(config(file).web, undefined);
  for (const listen of [
    "0.0.0.0:8769",
    "192.168.1.5:1",
    "127.0.0.1:65536",
    "127.0.0.1:0",
    "100.128.0.1:80",
    "127.0.0.1:42:33",
  ]) {
    writeFileSync(file, JSON.stringify({ web: { enabled: true, listen } }));
    assert.throws(() => config(file), /listener/);
  }
  writeFileSync(file, JSON.stringify({ web: { enabled: true } }));
  assert.equal(config(file).web?.listen, "127.0.0.1:8769");
});
test(
  "web authentication, revisions, live notifications and local-only commands",
  { timeout: 20000 },
  async (t) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const listen = "127.0.0.1:" + (probe.address() as { port: number }).port;
    probe.close();
    await once(probe, "close");
    const f = await setup({
      web: { enabled: true, listen },
      ui: { language: "zh-CN" },
    });
    t.after(f.close);
    const path = f.dir + "/state/web.token",
      token = readFileSync(path, "utf8").trim(),
      origin = "http://" + listen;
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const headers = {
      authorization: "Bearer " + token,
      origin,
      "content-type": "application/json",
    };
    const get = (path: string) => fetch(origin + path, { headers });
    assert.equal((await fetch(origin + "/v1/snapshot")).status, 401);
    assert.equal(
      (
        await fetch(origin + "/v1/health", {
          headers: { ...headers, origin: "http://wrong" },
        })
      ).status,
      403,
    );
    assert.equal(
      await (await get("/license")).text(),
      readFileSync("LICENSE", "utf8"),
    );
    assert.deepEqual(
      await (await get("/v1/health")).json(),
      await f.api("health"),
    );
    for (const file of [
      "/",
      "/app.js",
      "/model.js",
      "/render.js",
      "/panels.js",
      "/style.css",
      "/marked.js",
      "/zh-CN.json",
    ])
      assert.equal((await get(file)).status, 200, file);
    assert.equal((await get("/web.token")).status, 404);
    assert.equal((await get("/v1/runs/private")).status, 404);
    const denied = await fetch(origin + "/v1/mainstage/send", {
      method: "POST",
      headers: {
        authorization: headers.authorization,
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(denied.status, 403);
    for (const invalid of ["wrong", "0".repeat(64)]) {
      const rejected = new WebSocket("ws://" + listen + "/events", { origin });
      await once(rejected, "open");
      let received = false;
      rejected.on("message", () => {
        received = true;
      });
      rejected.send(invalid);
      await once(rejected, "close");
      assert.equal(received, false);
    }
    const initial = (await (await get("/v1/snapshot")).json()) as any;
    assert.equal(initial.state.language, "zh-CN");
    const sock = new WebSocket("ws://" + listen + "/events", { origin });
    t.after(() => sock.terminate());
    await once(sock, "open");
    sock.send(token);
    assert.equal(
      Number((await once(sock, "message"))[0]),
      initial.state.throughSeq,
    );
    const post = (route: string, body: object) =>
      fetch(origin + "/v1/" + route, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    assert.equal((await post("daemon/stop", {})).status, 404);
    const next = once(sock, "message");
    const data = { cwd: f.cwd, text: "hello", requestId: crypto.randomUUID() };
    const receipt = (await (await post("projects/create", data)).json()) as any;
    assert.ok(receipt.subjectId);
    assert.deepEqual(
      await (await post("projects/create", data)).json(),
      receipt,
    );
    assert.ok(Number((await next)[0]) > initial.state.throughSeq);
    await f.until((s) => s.runs[0]?.status === "completed");
    const url = "/v1/snapshot?since=" + initial.revision;
    const delta = (await (await get(url)).json()) as any;
    assert.equal(delta.patch.subjects.edits[0][1].id, receipt.subjectId);
    assert.ok(!("session" in delta.patch.subjects.edits[0][1]));
    const closed = once(sock, "close");
    await f.restart();
    await closed;
    assert.equal(
      ((await (await get(url)).json()) as any).state.subjects.length,
      1,
    );
    assert.equal(readFileSync(path, "utf8").trim(), token);
  },
);

test("temporary network trust requires both an exact listener and a Tailscale interface", () => {
  const host = "100.64.0.8",
    listen = host + ":8769";
  assert.equal(trustedListener(listen, undefined, [host]), false);
  assert.equal(trustedListener(listen, listen, []), false);
  assert.equal(trustedListener(listen, host + ":8770", [host]), false);
  assert.equal(trustedListener(listen, listen, ["100.64.0.9"]), false);
  assert.equal(trustedListener(listen, listen, [host]), true);
  const local = "127.0.0.1:8769";
  assert.equal(trustedListener(local, local, ["127.0.0.1"]), false);
});
