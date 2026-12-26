import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

test("a process killed while it writes its coverage leaves the report of the others", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ae-coverage-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir + "/src");
  mkdirSync(dir + "/tests");
  writeFileSync(dir + "/package.json", '{"type":"module"}');
  // Only a child runs this one, so its lines show that its file arrived.
  writeFileSync(dir + "/src/child.ts", "console.log(1);\n");
  writeFileSync(
    dir + "/tests/child.test.ts",
    `import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
test("a child", () => {
  execFileSync(process.execPath, ["src/child.ts"]);
  const cut = "/coverage-1-1700000000000-0.json";
  writeFileSync(process.env.NODE_V8_COVERAGE + cut, '{"result":[{"url":"file');
});
`,
  );
  // With the options of the script, so that it cannot lose the file above.
  const { scripts } = JSON.parse(readFileSync(root + "/package.json", "utf8"));
  const [node, ...options] = scripts["test:coverage"]
    .replaceAll("'", "")
    .replace(" ./tests/", ` ${root}/tests/`)
    .split(" ");
  assert.equal(node, "node");
  assert.equal(options.pop(), "tests/*.test.ts");
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  const { status, stdout } = spawnSync(
    process.execPath,
    [...options, "--test-reporter=tap", "tests/child.test.ts"],
    { cwd: dir, env, encoding: "utf8", timeout: 60000 },
  );
  assert.match(stdout, /^# pass 1$/m, stdout);
  assert.doesNotMatch(stdout, /Could not report/);
  assert.match(stdout, /child\.ts +\| +100\.00/);
  assert.equal(status, 0);
});
