import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { webDevices } from "../src/server/web-devices.ts";
import { setup } from "./fixture.ts";

const token = "9".repeat(64),
  address = "127.0.0.1:7691";
test("device access requires both halves, the original listener and an unexpired grant", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "web-device-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 1000;
  const load = (key = token, listen = address) =>
    webDevices(dir, key, listen, () => now);
  const d = load();
  assert.deepEqual(d.list("token"), []);
  assert.equal(d.remember("untrusted"), undefined);
  const first = d.remember("token")!;
  const pair = first.cookie.split(";")[0],
    proof = first.value.proof;
  const id = d.authenticate(proof, pair)!;
  assert.ok(id && id !== "token");
  assert.equal(d.authenticate(token), "token");
  assert.equal(d.authenticate(proof), undefined);
  assert.equal(d.authenticate("", pair), undefined);
  assert.equal(d.authenticate(proof, pair + "; " + pair), undefined);
  assert.equal(d.authenticate(proof, "more=x; " + pair), id);
  assert.equal(load().authenticate(proof, pair), id);
  assert.equal(load("b".repeat(64)).authenticate(proof, pair), undefined);
  assert.equal(
    load(token, "127.0.0.2:7691").authenticate(proof, pair),
    undefined,
  );
  const second = d.remember("token")!;
  assert.equal(d.authenticate(proof, second.cookie.split(";")[0]), undefined);
  assert.equal(d.list(id).length, 1);
  assert.equal(d.list("token").length, 2);
  const raw = readFileSync(join(dir, "web.devices.json"), "utf8");
  for (const key of [token, pair.split("=")[1], proof.split(".")[2]])
    assert(!raw.includes(key));
  now = first.value.expiresAt - 1;
  assert.equal(d.authenticate(proof, pair), id);
  now++;
  assert.equal(now, 1000 + 30 * 86400000);
  assert.equal(d.authenticate(proof, pair), undefined);
  assert.equal(d.active(id), false);
  assert.deepEqual(load().list("token"), []);
  for (let i = 0; i < 32; i++) d.remember("token");
  assert.throws(() => d.remember("token"), /limit/);
  const current = d.list("token")[0].id;
  assert.equal(d.revoke("token", current)?.value.revoked, true);
  d.remember("token");
  assert.equal(load().list("token").length, 32);
});

test("unsupported, replaced or unsafe device files remain untouched and token access stays available", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "web-device-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "web.devices.json");
  const root = webDevices(dir, token, address);
  const original = root.remember("token")!;
  const valid = readFileSync(file, "utf8");
  const parsed = JSON.parse(valid);
  const invalid = () => {
    const d = webDevices(dir, token, address);
    assert.equal(d.authenticate(token), "token");
    assert.equal(
      d.authenticate(original.value.proof, original.cookie.split(";")[0]),
      undefined,
    );
    assert.throws(() => d.remember("token"), /unavailable/);
  };
  for (const raw of [
    "{",
    "x".repeat(17000),
    JSON.stringify({ ...parsed, version: 2 }),
    JSON.stringify({ ...parsed, extra: "unknown" }),
    JSON.stringify({
      ...parsed,
      devices: [...parsed.devices, ...parsed.devices],
    }),
    JSON.stringify({
      ...parsed,
      devices: [{ ...parsed.devices[0], digest: 3 }],
    }),
  ]) {
    writeFileSync(file, raw);
    invalid();
    assert.throws(() => root.remember("token"), /changed|Invalid/);
    assert.equal(readFileSync(file, "utf8"), raw);
  }
  writeFileSync(file, valid);
  chmodSync(file, 0o644);
  invalid();
  chmodSync(file, 0o600);
  const alias = mkdtempSync(join(dir, "alias-"));
  symlinkSync(file, join(alias, "web.devices.json"));
  assert.throws(
    () => webDevices(alias, token, address).remember("token"),
    /unavailable/,
  );
  linkSync(file, join(dir, "other"));
  invalid();
});

test(
  "token-only enrollment and device revocation survive daemon restarts and close authenticated streams",
  { timeout: 20000 },
  async (t) => {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const listen = "127.0.0.1:" + (probe.address() as { port: number }).port;
    probe.close();
    await once(probe, "close");
    const origin = "http://" + listen;
    const f = await setup({ web: { enabled: true, listen } });
    t.after(f.close);
    const primary = {
      authorization:
        "Bearer " + readFileSync(f.dir + "/state/web.token", "utf8").trim(),
      origin,
      "content-type": "application/json",
    };
    const url = origin + "/v1/web/devices";
    const post = (headers: Record<string, string>, body: unknown) =>
      fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const create = { action: "remember" };
    assert.equal((await post({}, create)).status, 401);
    assert.equal(
      (await post({ ...primary, origin: "http://wrong" }, create)).status,
      403,
    );
    assert.equal(
      (await post({ ...primary, "content-type": "text/plain" }, create)).status,
      403,
    );
    assert.equal((await post(primary, { ...create, extra: true })).status, 400);
    assert.equal((await post(primary, "x".repeat(513))).status, 413);
    const issue = async () => {
      const response = await post(primary, create);
      assert.equal(response.status, 200);
      const cookie = response.headers.get("set-cookie")!;
      assert.match(
        cookie,
        /Path=\/v1; HttpOnly; SameSite=Strict; Max-Age=2592000/,
      );
      const data = (await response.json()) as any;
      return {
        ...primary,
        authorization: "Bearer " + data.proof,
        cookie: cookie.split(";")[0],
      };
    };
    const first = await issue(),
      second = await issue();
    assert.equal(
      statSync(f.dir + "/state/web.devices.json").mode & 0o777,
      0o600,
    );
    assert.equal((await post(first, create)).status, 403);
    const list = async (headers: Record<string, string>) =>
      ((await (await fetch(url, { headers })).json()) as any).devices;
    assert.equal((await list(primary)).length, 2);
    const row = (await list(first))[0];
    assert.equal(row.current, true);
    assert.deepEqual(Object.keys(row).sort(), [
      "createdAt",
      "current",
      "expiresAt",
      "id",
    ]);
    const revoke = { action: "revoke", id: row.id };
    assert.equal((await post(second, revoke)).status, 403);
    await f.restart();
    const get = (headers: Record<string, string>) =>
      fetch(origin + "/v1/snapshot", { headers }).then((r) => r.status);
    assert.equal(await get(first), 200);
    assert.equal(await get({ ...first, cookie: "" }), 401);
    assert.equal(await get({ ...first, authorization: "" }), 401);
    const stream = new WebSocket("ws://" + listen + "/v1/events", {
      origin,
      headers: { cookie: first.cookie },
    });
    t.after(() => stream.terminate());
    await once(stream, "open");
    stream.send(first.authorization.slice(7));
    await once(stream, "message");
    const closed = once(stream, "close");
    assert.equal((await post(primary, revoke)).status, 200);
    assert.equal((await closed)[0], 4001);
    assert.equal(await get(first), 401);
    assert.equal(await get(second), 200);
    assert.equal((await post(primary, revoke)).status, 200);
    await f.restart();
    assert.equal(await get(first), 401);
    const own = (await list(second))[0].id;
    const ended = await post(second, { action: "revoke", id: own });
    assert.match(ended.headers.get("set-cookie")!, /Max-Age=0/);
    assert.equal(await get(second), 401);
    const last = await issue();
    await f.restart(() =>
      writeFileSync(f.dir + "/state/web.token", token + "\n"),
    );
    assert.equal(await get(last), 401);
    assert.equal(await get(primary), 401);
    assert.equal(
      await get({ ...primary, authorization: "Bearer " + token }),
      200,
    );
  },
);
