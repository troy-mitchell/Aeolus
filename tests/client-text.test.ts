import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Shared modules run directly without a compilation step.
import { date, language } from "../client/text.js";

const at = Date.UTC(2026, 0, 5, 7, 8);

test("a time follows the language and the time zone of the moment", (t) => {
  const zone = process.env.TZ;
  t.after(() => {
    language("en");
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const shown = () => [date(at), date(at, true)];
  const expected = {
    UTC: {
      en: ["07:08 AM", "Jan 5, 07:08 AM"],
      "zh-CN": ["07:08", "1月5日 07:08"],
    },
    "Asia/Tokyo": {
      en: ["04:08 PM", "Jan 5, 04:08 PM"],
      "zh-CN": ["16:08", "1月5日 16:08"],
    },
  };
  // Twice, so that each one also follows all others.
  for (let i = 0; i < 2; i++)
    for (const [zone, languages] of Object.entries(expected)) {
      process.env.TZ = zone;
      for (const [locale, texts] of Object.entries(languages)) {
        language(locale);
        // Some ICU versions put a narrow space before AM.
        assert.deepEqual(
          shown().map((s) => s.replaceAll(/\s/g, " ")),
          texts,
        );
      }
    }
  assert.deepEqual([date(undefined), date(null), date(0)], ["", "", ""]);
});

test("many times share one formatter", (t) => {
  const { DateTimeFormat } = Intl;
  let created = 0;
  t.after(() => {
    Intl.DateTimeFormat = DateTimeFormat;
    language("en");
  });
  Intl.DateTimeFormat = new Proxy(DateTimeFormat, {
    construct(target, args) {
      created++;
      return Reflect.construct(target, args);
    },
  });
  language("en-GB");
  for (let i = 0; i < 500; i++) date(at + i, true);
  assert.equal(created, 1);
});
