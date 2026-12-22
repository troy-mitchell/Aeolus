import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { WebSocket } from "ws";
import { trustedListener } from "../src/server/web.ts";
import { setup } from "./fixture.ts";
import { config } from "../src/core/config.ts";
// @ts-expect-error Shared, uncompiled client module.
import { merge } from "../client/snapshot.js";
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
    assert.equal((await get("/v1/web/status")).status, 404);
    assert.deepEqual(await f.api("web/status"), {
      enabled: true,
      listen,
      authentication: "token",
    });
    assert.equal((await fetch(origin + "/v1/environment")).status, 401);
    const checks = (await (await get("/v1/environment")).json()) as any;
    assert.deepEqual(checks, await f.api("environment"));
    assert(
      checks.ready &&
        checks.checks.some((c: any) => c.id === "fast" && c.level === "ok"),
    );
    for (const secret of [token, f.dir, listen, "127.0.0.1", "private"])
      assert(!JSON.stringify(checks).includes(secret));
    assert.equal((await fetch(origin + "/v1/snapshot")).status, 401);
    for (const [encoding, expected] of [
      ["identity", null],
      ["br, gzip;q=0, *", null],
      ["GZip; q=0.000", null],
      ["br, gzip; q=0.7", "gzip"],
    ] as const) {
      const response = await fetch(origin + "/style.css", {
        headers: { "accept-encoding": encoding },
      });
      assert.equal(response.headers.get("vary"), "Accept-Encoding");
      assert.equal(response.headers.get("content-encoding"), expected);
      assert.equal(
        await response.text(),
        readFileSync("web/style.css", "utf8"),
      );
    }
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
      "/access.js",
      "/platform.js",
      "/render.js",
      "/icons.js",
      "/workspace.js",
      "/conversation.js",
      "/workspace.css",
      "/mark.svg",
      "/panels.js",
      "/progress.js",
      "/style.css",
      "/marked.js",
      "/zh-CN.json",
    ])
      assert.equal((await get(file)).status, 200, file);
    // Load every module at once. A missing hint adds a round trip.
    const hints = Array.from(
      (await (await get("/")).text()).matchAll(
        /rel="modulepreload" href="([^"]+)"/g,
      ),
      ([, href]) => href,
    );
    const modules = new Set(["/access.js"]);
    for (const path of modules) {
      const module = await get(path);
      assert.equal(module.status, 200, path);
      assert.match(module.headers.get("content-type")!, /javascript/, path);
      for (const [, name] of (await module.text()).matchAll(
        /(?:\bfrom |\bimport\(|^import )"(\.[^"]+)"/gm,
      ))
        modules.add(new URL(name, origin + path).pathname);
    }
    assert(modules.has("/client/model.js"));
    assert.deepEqual(hints.sort(), [...modules].sort());
    for (const name of ["geist", "mono", "lucide"]) {
      const file = name + "-license.txt";
      assert.equal(
        await (await get("/" + file)).text(),
        readFileSync("web/" + file, "utf8"),
      );
      if (name === "lucide") continue;
      const font = await get("/" + name + ".woff2");
      assert.equal(font.headers.get("content-type"), "font/woff2");
      assert.deepEqual(
        Buffer.from(await font.arrayBuffer()),
        readFileSync("web/" + name + ".woff2"),
      );
    }
    for (const file of [
      "/other.woff2",
      "/AGENTS.md",
      "/client/AGENTS.md",
      "/client/",
      "/client/../LICENSE",
      "/other-license.txt",
    ])
      assert.equal((await get(file)).status, 404);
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
    const data = {
      cwd: f.cwd,
      text: "hello 世界 ".repeat(80),
      requestId: crypto.randomUUID(),
    };
    const receipt = (await (await post("projects/create", data)).json()) as any;
    assert.ok(receipt.subjectId);
    assert.deepEqual(
      await (await post("projects/create", data)).json(),
      receipt,
    );
    assert.ok(Number((await next)[0]) > initial.state.throughSeq);
    const local = await f.until((s) => s.runs[0]?.status === "completed");
    const full = (encoding: string) =>
      fetch(origin + "/v1/snapshot", {
        headers: { ...headers, "accept-encoding": encoding },
      });
    const [raw, zipped, concurrent] = await Promise.all([
      full("identity"),
      full("gzip"),
      full("gzip"),
    ]);
    assert.equal(raw.headers.get("content-encoding"), null);
    assert.equal(zipped.headers.get("content-encoding"), "gzip");
    assert.equal(zipped.headers.get("cache-control"), "no-store");
    assert(
      Number(zipped.headers.get("content-length")) <
        Number(raw.headers.get("content-length")),
    );
    const original = await raw.text();
    assert.equal(await zipped.text(), original);
    assert.equal(await concurrent.text(), original);
    const compact = async (path = "/v1/snapshot") => {
      const res = await fetch(origin + path, {
        headers: { ...headers, "x-aeolus-text-refs": "1" },
      });
      assert.match(res.headers.get("vary")!, /X-Aeolus-Text-Refs/i);
      return (await res.json()) as any;
    };
    const wire = await compact();
    assert.equal(wire.entryTextRefs, 1);
    assert.equal(wire.state.runs[0].text, 0);
    assert.equal(wire.state.entries[0].text, data.text);
    assert(JSON.stringify(wire).length < original.length);
    const expanded = merge(undefined, wire);
    assert.deepEqual(expanded, JSON.parse(original));
    assert.equal(await (await get("/v1/snapshot")).text(), original);
    const url = "/v1/snapshot?since=" + initial.revision;
    const delta = (await (await get(url)).json()) as any;
    assert.deepEqual(await compact(url), delta);
    assert.deepEqual(merge(initial, delta), expanded);
    assert.deepEqual(delta.patch.timeline.edits, [[0, local.timeline[0]]]);
    assert.deepEqual(local.timeline[0], { target: 0, entries: [0, 1], run: 0 });
    assert.equal(delta.patch.subjects.edits[0][1].id, receipt.subjectId);
    assert.ok(!("session" in delta.patch.subjects.edits[0][1]));
    // Seed a settled child so both the cursor and a cold browser have to
    // render recovery evidence without receiving its private record.
    const id = crypto.randomUUID(),
      recoveryOf = crypto.randomUUID();
    const summary = {
      cause: "output_limit",
      unknownEffects: false,
      recovery: { action: "take_over", change: "unchanged" },
    };
    const db = new DatabaseSync(f.dir + "/state/state.sqlite");
    try {
      db.exec("PRAGMA busy_timeout=3000; BEGIN IMMEDIATE");
      db.prepare("INSERT INTO runs VALUES(?,?)").run(
        id,
        JSON.stringify({
          id,
          subject: receipt.subjectId,
          parent: receipt.runId,
          status: "failed",
          text: "fixture",
          category: "checks",
          complexity: "routine",
          recoveryOf,
          executorTarget: {
            platform: "sample",
            model: "test",
            modelId: "fixture",
            effort: "high",
          },
          activity: { timing: { lastUsage: { output: 72, reasoning: 40 } } },
          interruption: {
            ...summary,
            established: "receipt",
            eligible: false,
            workspace: "private-path",
            report: "private-report",
            session: "private-session",
            error: "private-error",
          },
          executorSession: "private-native",
        }),
      );
      db.prepare("INSERT INTO events(topic,entity,at) VALUES(?,?,?)").run(
        "run.failed",
        id,
        Date.now(),
      );
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const verify = (child: any) => {
      assert.equal(child.id, id);
      assert.equal(child.complexity, "routine");
      assert.equal(child.executorTarget.effort, "high");
      assert.equal(child.recoveryOf, recoveryOf);
      assert.deepEqual(child.interruption, summary);
      assert.equal(child.activity.timing.lastUsage.reasoning, 40);
      assert(!JSON.stringify(child).includes("private-"));
    };
    const changed = (await (
      await get("/v1/snapshot?since=" + delta.revision)
    ).json()) as any;
    verify(changed.patch.runs.edits.find(([, row]: any) => row.id === id)[1]);
    const closed = once(sock, "close");
    await f.restart();
    await closed;
    const reconnected = (await (await get(url)).json()) as any;
    assert.deepEqual(merge(expanded, await compact(url)), reconnected);
    assert.equal(reconnected.state.subjects.length, 1);
    verify(reconnected.state.runs.find((row: any) => row.id === id));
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
