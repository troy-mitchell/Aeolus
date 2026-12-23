// Run flow.yaml with Maestro against the stub and check what arrived.
// Usage: node smoke.mjs HOST:8769 [Maestro options before `test`]
// Screenshots go to maestro/ in the current directory.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { startStub } from "./stub.mjs";

const [listen, ...options] = process.argv.slice(2);
assert.match(listen ?? "", /^[\d.]+:8769$/, "Use HOST:8769");
// A slow emulator drops characters of a long input.
const token = randomBytes(6).toString("hex");
const stub = await startStub({ listen, token });
// The app never asks for this change. Only its event socket can reveal it.
const announce = setInterval(() => {
  if (!stub.subscribed()) return;
  clearInterval(announce);
  stub.publish("You", "Message from another client");
}, 1000);
let code;
try {
  const maestro = spawn(
    process.env.MAESTRO ?? "maestro",
    [
      ...options,
      "test",
      "--test-output-dir",
      "maestro",
      "-e",
      "HOST=" + listen.split(":")[0],
      "-e",
      "TOKEN=" + token,
      fileURLToPath(new URL("flow.yaml", import.meta.url)),
    ],
    { stdio: "inherit" },
  );
  [code] = await once(maestro, "exit");
} finally {
  clearInterval(announce);
  stub.close();
  // The log names no token.
  for (const line of stub.log) console.log(JSON.stringify(line));
}
assert.equal(code, 0, "The flow failed");

const origin = "http://" + listen;
const count = (check) => stub.log.filter(check).length;
assert(stub.log.every((r) => r.host === listen && !r.cookie));
assert(count((r) => r.path.startsWith("/v1/snapshot") && r.status === 401) > 0);
assert(count((r) => r.path.startsWith("/v1/snapshot") && r.status === 200) > 0);
const sockets = stub.log.filter((r) => r.path === "/events");
assert(sockets.length >= 2, "Expected a socket in each process");
assert(sockets.every((r) => r.status === 101 && r.authorized));
assert(sockets.every((r) => r.origin === origin));
const writes = stub.log.filter((r) => r.method === "POST");
assert.deepEqual(
  writes.map((r) => [r.path, r.status, r.origin, r.type]),
  [["/v1/mainstage/send", 202, origin, "application/json"]],
);
console.log("The snapshot, the event socket and one POST arrived as designed");
