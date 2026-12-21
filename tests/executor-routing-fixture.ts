import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { setup } from "./fixture.ts";
import type { TestContext } from "node:test";
// Pure admission tests must not depend on a personal Pi installation.
export function stubPi(root: string) {
  writeFileSync(root + "/pi", "#!/bin/sh\nexit 1\n", {mode: 0o700});
  process.env.PATH = root + ":" + process.env.PATH;
}
export const aliases = {
  first: { adapter: "pi" },
  second: { adapter: "pi" },
  legacy: { command: "/bin/true", args: [] },
};
export const routing = {
  accounts: { meter: { command: "./read", refresh: "1h" } },
  budgets: {
    day: {
      account: "meter",
      item: "daily",
      strategy: "fixed",
      limit: 2,
      emergency: { multiplier: 3 },
    },
  },
  platforms: {
    primary: {
      executor: "first",
      budget: "day",
      models: { native: "one", backup: "one-more" },
    },
    secondary: {
      executor: "second",
      models: { native: "two", other: "two-more" },
    },
  },
  routes: {
    normal: { priority: ["primary", "secondary"] },
    only: { priority: ["primary"] },
  },
  defaultRoute: "normal",
};
export const assignments = {
  code: {
    scope: "Implement code",
    model: "native",
    fallbackModels: ["backup"],
  },
  tests: { scope: "Test code", model: "other" },
};
export function profile(root: string, alias: string) {
  const dir = root + "/executors/pi/" + alias;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    dir + "/settings.json",
    JSON.stringify({ defaultProvider: "fixture", defaultModel: "fixed" }),
  );
  return dir;
}
export async function routedDaemon(
  t: TestContext,
  doc: object,
  amount = 2,
  stub?: string,
) {
  const f = await setup({
    executors: aliases,
    modules: { quota: { enabled: false } },
  });
  t.after(f.close);
  for (const alias of ["first", "second"]) profile(f.dir + "/state", alias);
  const config = f.dir + "/config";
  writeFileSync(config + "/delegation.yaml", JSON.stringify(doc));
  const balance = (amount: number) =>
    writeFileSync(
      config + "/read",
      "#!/bin/sh\necho '" +
        JSON.stringify({
          version: 1,
          items: [
            {
              id: "daily",
              name: "Daily",
              unit: "requests",
              type: "credits",
              remaining: amount,
            },
          ],
        }) +
        "'\n",
      { mode: 0o700 },
    );
  balance(amount);
  writeFileSync(
    f.dir + "/pi",
    "#!" +
      process.execPath +
      "\n" +
      (stub ??
        `
    const fs=require("node:fs");
    const input=fs.readFileSync(0,"utf8");
    const args=process.argv;
    const model=args[args.indexOf("--model")+1];
    fs.appendFileSync("jobs",model+" "+input+"\\n");
    console.log("checked "+input);
  `),
    { mode: 0o700 },
  );
  await f.restart();
  const jobs = () => readFileSync(f.cwd + "/jobs", "utf8");
  return { ...f, balance, jobs };
}
