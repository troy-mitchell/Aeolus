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

test("the Android driver waits for each key, including spaces and directory separators", async () => {
  const sent: string[][] = [];
  const first = Promise.withResolvers<void>();
  const done = typeText("a/BC 7-z", async (command: string, args: string[]) => {
    sent.push([command, ...args]);
    if (sent.length === 1) await first.promise;
  });
  const pending = sent.length;
  first.resolve();
  await done;
  assert.equal(pending, 1);
  assert.deepEqual(
    sent,
    ["a", "/", "B", "C", "%s", "7", "-", "z"].map((key) => [
      "adb",
      "shell",
      "input",
      "text",
      key,
    ]),
  );
});

test("the Android driver neither discloses nor repeats a failed input", async () => {
  let calls = 0;
  const send = async () => {
    if (++calls === 2) throw Error("Failed with a private argument");
  };
  await typeText("", send);
  assert.equal(calls, 0);
  await assert.rejects(typeText("sample value", send), {
    message: "Cannot enter text in the emulator",
  });
  assert.equal(calls, 2);
});
