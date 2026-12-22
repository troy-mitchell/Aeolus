import { readFileSync } from "node:fs";
import { readOwned, type Changes } from "./files.ts";
import { prepare, snapshot } from "./plan.ts";

export function describe(changes: Changes) {
  const lines = changes
    .summary()
    .map(({ operation, file }) => operation + " " + file);
  return lines.length ? lines.join("\n") : "Settings are already up to date.";
}

export function apply(changes: Changes) {
  changes.commit();
  if (changes.summary().length)
    console.log(
      "Settings saved. Changes take effect on the next daemon start. Check active work before restarting.",
    );
}

export async function setup(args: string[]) {
  if (args.length < 2 && !args[0]?.startsWith("-")) {
    const { wizard } = await import("./wizard.ts");
    await wizard(args[0]);
    return;
  }
  const check = args.at(-1) === "--check";
  if (check) args = args.slice(0, -1);
  if (args[0] !== "--from" || args.length !== 2)
    throw Error("usage: aeolus setup --from FILE|- [--check]");
  let input: unknown;
  try {
    const text = args[1] === "-" ? readFileSync(0, "utf8") : readOwned(args[1]);
    input = JSON.parse(text ?? "");
  } catch {
    throw Error("Cannot read the setup plan. Use an owned JSON file or stdin.");
  }
  const { changes } = await prepare(snapshot(), input);
  console.log(describe(changes));
  if (!check) apply(changes);
}
