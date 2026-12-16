import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import fs, {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import {
  consoleProfile,
  servers,
  workProfile,
} from "../src/modules/profiles/index.ts";

function temp(t: TestContext) {
  const base = mkdtempSync("/tmp/aeolus-profiles-");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  function put(name: string, text: string) {
    const path = join(base, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return path;
  }
  return { base, put };
}
const meta = (name: string, extra = "") =>
  "---\nname: " +
  name +
  "\ndescription: Help with " +
  name +
  "\n" +
  extra +
  "---\n";

test("profiles follow the configuration file, tolerate absent directories and discover additions", (t) => {
  const { base, put } = temp(t);
  const work = () => workProfile(base, "/repo/lib", "/repo");
  assert.deepEqual(consoleProfile(base).catalog, []);
  assert.equal(work().skills, undefined);
  put("console/AGENTS.md", "Console rules\n");
  put("work/AGENTS.md", "Worker rules");
  put("work/skills/tool/SKILL.md", "Native format");
  put("console/skills/two/SKILL.md", meta("two") + "Second");
  put(
    "console/skills/one/SKILL.md",
    (meta("one") + "First").replaceAll("\n", "\r\n"),
  );
  put(
    "console/skills/manual/SKILL.md",
    meta("manual", "disable-model-invocation: true\n") + "Manual",
  );
  put("console/skills/.hidden/SKILL.md", "Hidden");
  put("console/skills/ignored", "File");
  put("console/skills/example/other", "File");
  const c = consoleProfile(base);
  assert.equal(c.instructions, "Console rules");
  assert.deepEqual(c.catalog, [
    { name: "one", description: "Help with one" },
    { name: "two", description: "Help with two" },
  ]);
  assert.equal(c.load("one"), "First");
  assert.equal(c.load("two"), "Second");
  for (const name of ["manual", "tool", "../work", "constructor"])
    assert.throws(() => c.load(name), /Unknown/);
  assert.deepEqual(work(), {
    cwd: "/repo/lib",
    root: "/repo",
    instructions: "Worker rules",
    instructionsFile: join(base, "work/AGENTS.md"),
    skills: join(base, "work/skills"),
    mcp: undefined,
  });
  rmSync(join(base, "console/skills/one/SKILL.md"));
  assert.throws(() => c.load("one"), /changed/);
  rmSync(join(base, "console/skills/one"), { recursive: true });
  assert.throws(() => c.load("one"), /changed/);
  assert.equal(consoleProfile(base).catalog.length, 1);
});

test("a truncated or concurrently edited profile cannot supply partial instructions", (t) => {
  const { base, put } = temp(t);
  const path = put("console/AGENTS.md", "Initial instructions");
  const stat = fs.fstatSync;
  for (const change of ["truncate", "modify"]) {
    let handle: number | undefined;
    try {
      t.mock.method(fs, "fstatSync", (fd: number) => {
        const entry = stat(fd, { bigint: true });
        if (handle === undefined) {
          handle = fd;
          if (change === "truncate") fs.truncateSync(path, 0);
        } else {
          // Simulate a metadata change independent of filesystem precision.
          return { ...entry, ctimeNs: entry.ctimeNs + 1n };
        }
        return entry;
      });
      syncBuiltinESMExports();
      assert.throws(() => consoleProfile(base), /changed while reading/);
      assert.throws(() => stat(handle!), { code: "EBADF" });
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    writeFileSync(path, "Updated instructions");
    assert.equal(consoleProfile(base).instructions, "Updated instructions");
  }
});

test("console skill lookup fails closed on changed paths, ambiguous metadata and invalid files", (t) => {
  const { base, put } = temp(t);
  const name = "console/skills/item/SKILL.md";
  for (const bad of [
    "unstructured",
    meta("other"),
    meta("item", "name: item\n"),
    meta("item", "aliases: *missing\n"),
    meta("item") + "\0",
  ]) {
    put(name, bad);
    assert.throws(() => consoleProfile(base), /Invalid/);
  }
  const file = put(name, meta("item"));
  const c = consoleProfile(base);
  assert.throws(() => c.load("item"), /empty/);
  put(name, meta("item") + "x".repeat(1024 * 1024));
  assert.equal(consoleProfile(base).catalog.length, 1);
  assert.throws(() => c.load("item"), /oversized/);
  renameSync(file, file + ".old");
  symlinkSync(file + ".old", file);
  assert.throws(() => c.load("item"), /profile file/);
  renameSync(dirname(file), dirname(file) + ".old");
  symlinkSync(dirname(file) + ".old", dirname(file));
  assert.throws(() => c.load("item"), /profile directory/);
});

test("work MCP validates the portable format without exposing secrets or reserving a console tool", (t) => {
  const { base, put } = temp(t);
  const data = {
    tools: { command: "node", args: ["tool.js"], env: { KEY: "hidden" } },
    docs: {
      type: "http",
      url: "https://example.org/mcp",
      headers: { Authorization: "hidden" },
    },
  };
  const path = put("work/mcp.json", JSON.stringify({ mcpServers: data }));
  assert.equal(workProfile(base, "/repo", "/repo").mcp, path);
  assert.deepEqual(servers(path), data);
  for (const bad of [
    "hidden",
    "null",
    "{}",
    '{"mcpServers":{"__proto__":{"command":"hidden"}}}',
    ...[
      { aeolus: data.tools },
      { tools: { command: "" } },
      { tools: { ...data.tools, extra: "hidden" } },
      { docs: { ...data.docs, url: "file:///hidden" } },
      { docs: { ...data.docs, url: "https://hidden@example.org" } },
      { bad: { command: "a", args: [5] } },
      { bad: { command: "b", env: { "a-b": "hidden" } } },
    ].map((mcpServers) => JSON.stringify({ mcpServers })),
  ]) {
    writeFileSync(path, bad);
    assert.throws(
      () => workProfile(base, "/repo", "/repo"),
      (e: Error) =>
        /Invalid work/.test(e.message) && !e.message.includes("hidden"),
    );
  }
  rmSync(path);
  assert.throws(() => servers(path), /Invalid work/);
});
