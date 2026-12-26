import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error Shared with the release APK checks, run directly by Node.
import { screenNodes, typeText } from "../app/tests/android-input.mjs";

test("an Android label with quotes keeps its text and its own controls", () => {
  assert.deepEqual(
    screenNodes(
      '<hierarchy><node text="The client&apos;s &quot;About&quot;" resource-id="about">' +
        '<node text=\'a "term"&#10;&lt;URL&gt; &amp;lt; id="another"\' resource-id="license-text" />' +
        '<node text="" content-desc="Close" /></node></hierarchy>',
    ),
    [
      { text: 'The client\'s "About"', "resource-id": "about" },
      {
        text: 'a "term"\n<URL> &lt; id="another"',
        "resource-id": "license-text",
      },
      { text: "", "content-desc": "Close" },
    ],
  );
  assert.deepEqual(screenNodes("ERROR: could not get idle state."), []);
});

test("the Android driver sends short groups and does not print or retry a failed one", () => {
  const sent: string[][] = [];
  const accept = (...args: string[]) => sent.push(args);
  typeText(accept, "1234567 89");
  assert.deepEqual(sent, [
    ["input", "text", "1234567%s"],
    ["input", "text", "89"],
  ]);
  let calls = 0;
  assert.throws(
    () =>
      typeText((...args: string[]) => {
        calls++;
        throw Error("Failed: " + args.join(" "));
      }, "sample value"),
    { message: "Cannot enter text in the emulator" },
  );
  assert.equal(calls, 1);
});
