import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { WebSocket } from "ws";
import { freeAddress } from "./client-fixture.ts";
import { setup } from "./fixture.ts";
// @ts-expect-error Uncompiled test server shared with app/tests/smoke.mjs.
import { startStub } from "../app/tests/stub.mjs";

// The smoke test of the app runs without a daemon. Its stub is only evidence
// if it refuses the same requests as the real listener.
test("the mobile stub applies the listener's host, origin, token and type rules", async (t) => {
  const listen = await freeAddress();
  const f = await setup({ web: { enabled: true, listen } });
  t.after(f.close);
  const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
  const stub = await startStub({ listen: await freeAddress(), token });
  t.after(stub.close);
  const stubListen = stub.listen as string;

  type Case = [string, string, Record<string, string | undefined>];
  const json = { "content-type": "application/json" };
  const cases = (listen: string): Case[] => {
    const authorization = "Bearer " + token,
      origin = "http://" + listen;
    return [
      ["GET", "/v1/snapshot", { authorization }],
      ["GET", "/v1/snapshot", { authorization, origin }],
      ["GET", "/v1/snapshot", {}],
      ["GET", "/v1/snapshot", { authorization: "Bearer wrong" }],
      ["GET", "/v1/snapshot", { authorization, origin: "http://other" }],
      ["GET", "/v1/snapshot", { authorization, host: "localhost:1" }],
      ["GET", "/v1/snapshot?since=short", { authorization }],
      ["GET", "/v1/elsewhere", { authorization }],
      ["POST", "/v1/mainstage/send", { authorization, origin, ...json }],
      ["POST", "/v1/mainstage/send", { authorization, ...json }],
      ["POST", "/v1/mainstage/send", { origin, ...json }],
      ["POST", "/v1/mainstage/send", { authorization, origin }],
      [
        "POST",
        "/v1/mainstage/send",
        {
          authorization,
          origin,
          "content-type": "application/json; charset=utf-8",
        },
      ],
    ];
  };
  async function statuses(listen: string) {
    const [host, port] = listen.split(":");
    const result = [];
    for (const [method, path, headers] of cases(listen)) {
      const req = request({ host, port, method, path, headers, agent: false });
      req.end(
        method === "POST"
          ? JSON.stringify({ requestId: crypto.randomUUID(), text: "hello" })
          : undefined,
      );
      const [res] = await once(req, "response");
      res.resume();
      result.push(res.statusCode);
    }
    return result;
  }
  const real = await statuses(listen);
  assert.deepEqual(
    real,
    [200, 200, 401, 401, 403, 403, 404, 404, 202, 403, 401, 403, 403],
  );
  assert.deepEqual(await statuses(stubListen), real);

  // Which receipts a snapshot has, and whether they name the message in it.
  async function receipts(listen: string) {
    const headers = {
      authorization: "Bearer " + token,
      origin: "http://" + listen,
      ...json,
    };
    const url = "http://" + listen + "/v1/";
    await fetch(url + "mainstage/send", {
      method: "POST",
      headers,
      body: JSON.stringify({ requestId: "mine", text: "Asked for" }),
    });
    const result = [];
    for (const requests of ["mine,unknown", "unknown", "no id", undefined]) {
      const answer = (await (
        await fetch(url + "snapshot", {
          headers: {
            ...headers,
            ...(requests !== undefined && { "x-aeolus-requests": requests }),
          },
        })
      ).json()) as any;
      const { entries } = answer.state;
      result.push(
        answer.receipts &&
          Object.entries<any>(answer.receipts).map(([id, { exchangeId }]) => [
            id,
            entries.find((e: any) => e.run === exchangeId && e.role === "You")
              ?.text,
          ]),
      );
    }
    return result;
  }
  const named = await receipts(listen);
  assert.deepEqual(named, [[["mine", "Asked for"]], [], undefined, undefined]);
  assert.deepEqual(await receipts(stubListen), named);

  // Report the sequence, the close code or a refused handshake.
  async function subscribe(listen: string, origin: string, key: string) {
    const ws = new WebSocket(`ws://${listen}/events`, {
      headers: { origin },
    });
    return new Promise<string>((resolve) => {
      ws.on("open", () => ws.send(key));
      ws.on("message", (data) => {
        resolve("sequence " + /^\d+$/.test(data.toString()));
        ws.terminate();
      });
      ws.on("close", (code) => resolve("closed " + code));
      ws.on("error", () => resolve("refused"));
    });
  }
  for (const target of [listen, stubListen]) {
    const own = "http://" + target;
    assert.equal(await subscribe(target, own, token), "sequence true");
    assert.equal(await subscribe(target, own, "wrong"), "closed 4001");
    assert.equal(await subscribe(target, "http://other", token), "refused");
  }
  assert(!JSON.stringify(stub.log).includes(token));
});
