import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { config } from "../src/core/config.ts";
// @ts-expect-error Shared, uncompiled client module.
import { parseAddress, splitAddress } from "../client/address.js";
// @ts-expect-error Shared, uncompiled client module.
import { decodeSaved, encodeSaved } from "../client/saved.js";
// @ts-expect-error Shared, uncompiled client module.
import { problems } from "../client/labels.js";
// @ts-expect-error Plain configuration module of the mobile app.
import { mobileVersion } from "../app/version.js";

test("setup accepts exactly the addresses the listener accepts", (t) => {
  const dir = mkdtempSync("/tmp/aeolus-address-");
  t.after(() => rmSync(dir, { recursive: true }));
  const file = dir + "/config.json";
  function listener(listen: string) {
    writeFileSync(file, JSON.stringify({ web: { enabled: true, listen } }));
    try {
      return config(file).web?.listen === listen;
    } catch {
      return false;
    }
  }
  const hosts = {
    "127.0.0.1": true,
    "127.255.0.9": true,
    "100.64.0.0": true,
    "100.127.255.255": true,
    "100.63.255.255": false,
    "100.128.0.1": false,
    "192.168.1.5": false,
    "10.0.0.1": false,
    "0.0.0.0": false,
    "100.100.1": false,
    "100.100.1.256": false,
    "100.100.01.1": false,
    "100.0x40.1.1": false,
    localhost: false,
    "::1": false,
    "127.0.0.1@evil.example": false,
    "": false,
  };
  for (const [host, valid] of Object.entries(hosts)) {
    assert.equal("address" in parseAddress(host, "8769"), valid, host);
    assert.equal(listener(host + ":8769"), valid, host);
  }
  const ports = { "1": true, "65535": true, "65536": false, "0": false };
  for (const [port, valid] of Object.entries({
    ...ports,
    "080": false,
    "80a": false,
    "-1": false,
    "": false,
  })) {
    assert.equal("address" in parseAddress("127.0.0.1", port), valid, port);
    assert.equal(listener("127.0.0.1:" + port), valid, port);
  }
  assert.deepEqual(parseAddress(" 100.64.0.1 ", " 8769 "), {
    address: {
      host: "100.64.0.1",
      port: 8769,
      origin: "http://100.64.0.1:8769",
    },
  });
  assert.deepEqual(parseAddress("10.0.0.1", "0"), { problem: "address" });
  assert.deepEqual(parseAddress("127.0.0.1", "0"), { problem: "port" });
});

test("a pasted address is taken apart, and nothing else becomes one", () => {
  const full = { host: "100.64.0.1", port: "8769" };
  for (const text of [
    "100.64.0.1:8769",
    " http://100.64.0.1:8769/ ",
    "HTTP://100.64.0.1:8769",
    "http://100.64.0.1:8769/?from=mail#top",
    "Active      http://100.64.0.1:8769 (token)",
    "Open http://100.64.0.1:8769.",
    '"listen": "100.64.0.1:8769"',
  ])
    assert.deepEqual(splitAddress(text), full, text);
  for (const text of ["100.64.0.1", "http://100.64.0.1/", " 100.64.0.1\n"])
    assert.deepEqual(splitAddress(text), { ...full, port: undefined }, text);
  // A wrong address is still taken apart. parseAddress() explains it.
  assert.deepEqual(splitAddress("192.168.1.5:99999"), {
    host: "192.168.1.5",
    port: "99999",
  });
  for (const text of [
    "",
    "localhost:8769",
    "http://host.example:8769/",
    "https://100.64.0.1:8769/",
    "http://127.0.0.1:8769@evil.example/",
    "http://name@127.0.0.1:8769/",
    "http://name:127.0.0.1@evil.example/",
    "127.0.0.1.evil.example",
    "x127.0.0.1",
    "1.127.0.0.1",
    "[::ffff:127.0.0.1]",
    "127.0.0.1:port",
    "100.64.0.1:",
  ]) {
    assert.deepEqual(splitAddress(text), { host: text }, text);
    assert.deepEqual(parseAddress(text, "8769"), { problem: "address" }, text);
  }
});

test("the signs of a Chinese keyboard stand for the same address", () => {
  const address = {
    host: "100.64.0.1",
    port: 8769,
    origin: "http://100.64.0.1:8769",
  };
  for (const host of ["100。64。0。1", "100．64｡0.1", "１００．６４．０．１"]) {
    assert.deepEqual(
      splitAddress(host),
      { host: address.host, port: undefined },
      host,
    );
    assert.deepEqual(parseAddress(host, "８７６９"), { address }, host);
  }
  for (const text of [
    "100。64。0。1：8769",
    "http：／／100。64。0。1：8769／",
    "地址是100.64.0.1：8769。",
  ])
    assert.deepEqual(
      splitAddress(text),
      { host: address.host, port: "8769" },
      text,
    );
  // They join the parts of a longer name as well, and nothing else is a digit.
  for (const text of [
    "1。127.0.0.1",
    "127.0.0.1。evil。example",
    "http://name：127.0.0.1@evil.example/",
    "127、0、0、1",
    "127.0.0.¹",
  ]) {
    assert.deepEqual(splitAddress(text), { host: text }, text);
    assert.deepEqual(parseAddress(text, "8769"), { problem: "address" }, text);
  }
  // Setup sends the token to private addresses only, however they are written.
  assert.deepEqual(parseAddress("192。168。1。5", "8769"), {
    problem: "address",
  });
});

test("a saved connection keeps its format and refuses an unknown one", () => {
  const saved = { host: "100.64.0.1", port: 8769, token: "secret" };
  const text = encodeSaved({ ...saved, extra: 1 });
  assert.deepEqual(JSON.parse(text), { version: 1, connections: [saved] });
  assert.deepEqual(decodeSaved(text), saved);
  // A trusted listener asks for no token.
  const open = { ...saved, token: "" };
  assert.deepEqual(decodeSaved(encodeSaved(open)), open);
  for (const empty of [null, undefined, ""])
    assert.equal(decodeSaved(empty), undefined);
  for (const other of [
    "{",
    "null",
    '{"version":2,"connections":[]}',
    '{"version":1,"connections":[]}',
    JSON.stringify({ version: 1, connections: [{ ...saved, port: "8769" }] }),
  ])
    assert.throws(() => decodeSaved(other), other);
});

test("every connection problem has a translation", () => {
  const zh = JSON.parse(readFileSync("ui/zh-CN.json", "utf8"));
  assert(Object.keys(problems).length >= 10);
  for (const label of Object.values(problems) as string[])
    assert.ok(zh[label]?.trim(), label);
});

test("build numbers grow with every version and fit both stores", () => {
  const versions = [
    "0.1.7-dev",
    "0.1.7",
    "0.1.8-dev",
    "0.1.8",
    "0.2.0-rc.1",
    "0.2.0",
    "0.10.0",
    "1.0.0-dev",
    "1.0.0",
    "209.999.999",
  ];
  const codes = versions.map((v) => mobileVersion(v).code);
  assert.deepEqual(
    codes,
    [...codes].sort((a, b) => a - b),
  );
  assert.equal(new Set(codes).size, codes.length);
  assert(codes.at(-1)! <= 2100000000);
  assert.equal(mobileVersion("0.1.7-dev").release, "0.1.7");
  for (const bad of ["1.2", "210.0.0", "1.1000.0", "1.0.0+build", "v1.0.0"])
    assert.throws(() => mobileVersion(bad), /ersion/);
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  assert(mobileVersion(version).code > 0);
});
