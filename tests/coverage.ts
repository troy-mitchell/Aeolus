// Loaded before each test file by `pnpm test:coverage`. The daemon, workers
// and clients of a test write their coverage as they exit, and a test may kill
// one of them halfway. The runner refuses the whole report over a single
// incomplete file. They write to a directory of their own here, and only
// complete files reach the runner.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";

const report = process.env.NODE_V8_COVERAGE;
// The runner itself loads this too, but has no such context.
if (report && process.env.NODE_TEST_CONTEXT) {
  const own = mkdtempSync(join(report, "children-"));
  process.env.NODE_V8_COVERAGE = own;
  process.on("exit", () => {
    try {
      for (const name of readdirSync(own)) {
        const file = join(own, name);
        try {
          JSON.parse(readFileSync(file, "utf8"));
        } catch {
          continue;
        }
        renameSync(file, join(report, name));
      }
      rmSync(own, { recursive: true });
    } catch {
      // A process that outlives its test can still write. The runner removes
      // the rest together with its own directory.
    }
  });
}
