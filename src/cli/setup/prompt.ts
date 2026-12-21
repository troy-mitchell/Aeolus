import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { sourceRoot } from "../../core/runtime.ts";

export const back = Symbol("back");
export const quit = Symbol("quit");

export type Prompt = {
  language: "en" | "zh-CN";
  say(text: string): void;
  ask(label: string, initial?: string, secret?: boolean): Promise<string>;
  choose(label: string, choices: string[], initial?: number): Promise<number>;
  confirm(label: string, initial?: boolean): Promise<boolean>;
  close(): void;
};

export function terminal(): Prompt {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error(
      "Interactive setup needs a terminal. Use aeolus setup --from FILE or --from -.",
    );
  const translations = JSON.parse(
    readFileSync(join(sourceRoot, "ui/zh-CN.json"), "utf8"),
  );
  let hidden = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output,
    historySize: 0,
    terminal: true,
  });
  const stop = new AbortController();
  input.on("SIGINT", () => stop.abort());
  input.on("close", () => stop.abort());
  const translate = (label: string) =>
    ui.language === "zh-CN" && Object.hasOwn(translations, label)
      ? translations[label]
      : label;
  const ui: Prompt = {
    language: "en",
    say(text) {
      console.log(translate(text));
    },
    async ask(label, initial, secret = false) {
      while (!stop.signal.aborted) {
        let value: string;
        const question =
          translate(label) + (initial ? " [" + initial + "]" : "") + " > ";
        hidden = secret;
        if (secret) process.stdout.write(question);
        try {
          value = await input.question(secret ? "" : question, {
            signal: stop.signal,
          });
        } catch {
          throw quit;
        } finally {
          if (secret) process.stdout.write("\n");
          hidden = false;
        }
        if (value === ":back") throw back;
        if (value === ":quit") throw quit;
        if (value === ":retry") continue;
        if (!secret) value = value.trim();
        if (value || initial !== undefined) return value || initial!;
        ui.say("This field is required.");
      }
      throw quit;
    },
    async choose(label, choices, initial = 0) {
      ui.say(label);
      choices.forEach((choice, i) =>
        console.log("  " + (i + 1) + "  " + translate(choice)),
      );
      for (;;) {
        const value = await ui.ask("Select", String(initial + 1));
        if (/^[1-9]\d*$/.test(value) && Number(value) <= choices.length)
          return Number(value) - 1;
        ui.say("Choose a listed number.");
      }
    },
    async confirm(label, initial = false) {
      return (await ui.choose(label, ["Yes", "No"], initial ? 0 : 1)) === 0;
    },
    close() {
      input.close();
    },
  };
  return ui;
}
