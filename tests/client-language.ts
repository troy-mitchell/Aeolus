import { readFileSync } from "node:fs";
// @ts-expect-error Shared modules run directly without a compilation step.
import { language, translations } from "../client/text.js";

// Labels follow the module's language, so always restore the default.
export function inChinese<T>(read: () => T): T {
  translations(JSON.parse(readFileSync("ui/zh-CN.json", "utf8")));
  language("zh-CN");
  try {
    return read();
  } finally {
    language("en");
  }
}
