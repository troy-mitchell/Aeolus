import { test } from "node:test";
import assert from "node:assert/strict";
import { inChinese } from "./client-language.ts";
// @ts-expect-error Shared modules run directly without a compilation step.
import { ConnectionError } from "../client/connection.js";
// @ts-expect-error Shared modules run directly without a compilation step.
import { devices } from "../client/devices.js";

const at = (day: number) => new Date(2026, 0, day, 9, 5).getTime();
const phone = "a1b2c3d4e5f6a1b2c3d4e5f6";
const tablet = "0f0f0f0f0f0f0f0f0f0f0f0f";
const remembered = (...ids: string[]) => ({
  devices: ids.map((id, i) => ({
    id,
    createdAt: at(i + 1),
    expiresAt: at(i + 31),
    current: false,
  })),
});
const row = (model: any, key: string) =>
  model.view().rows.find((r: any) => r.key === key);

test("the list names each browser and offers to revoke it", () => {
  const model = devices();
  assert.deepEqual(model.view(), {
    title: "Remembered devices",
    rows: [],
    note: undefined,
  });
  model.load(remembered(phone, tablet));
  assert.deepEqual(
    model.view().rows.map((r: any) => [r.key, r.label]),
    [
      [phone, "a1b2c3d4"],
      [tablet, "0f0f0f0f"],
    ],
  );
  const { detail, note, action } = row(model, phone);
  assert.equal(
    // Releases of ICU disagree about the space before AM.
    detail.replace(/\s/g, " "),
    "Jan 1, 09:05 AM · Expires Jan 31, 09:05 AM",
  );
  assert.equal(note, undefined);
  assert.deepEqual(action, {
    label: "Revoke",
    confirm: "Revoke access for this device?",
    busy: false,
  });
  assert.deepEqual(
    inChinese(() => [model.view().title, row(model, phone).action.label]),
    ["已记住的设备", "撤销"],
  );
});

test("a remembered browser sees itself and revokes nobody", () => {
  const model = devices();
  const [own] = remembered(phone).devices;
  model.load({ devices: [{ ...own, current: true }] });
  const { label, note, action } = row(model, phone);
  assert.equal(label, "This browser · a1b2c3d4");
  assert.equal(note, "Sign in with your token to manage other devices.");
  assert.equal(action, undefined);
  assert.equal(model.begin(phone), undefined);
});

test("one request revokes a device, and a late list does not bring it back", () => {
  const model = devices();
  model.load(remembered(phone, tablet));
  assert.equal(model.begin("unknown"), undefined);
  assert.deepEqual(model.begin(phone), { action: "revoke", id: phone });
  // A second press while the first request is on its way sends nothing.
  assert.equal(model.begin(phone), undefined);
  assert.equal(row(model, phone).action.busy, true);
  assert.equal(row(model, tablet).action.busy, false);
  model.settle(phone, true);
  assert.equal(row(model, phone), undefined);
  model.load(remembered(phone, tablet));
  assert.deepEqual(
    model.view().rows.map((r: any) => r.key),
    [tablet],
  );
  assert.equal(model.begin(phone), undefined);
});

test("a lost answer keeps the device and can be repeated", () => {
  const model = devices();
  model.load(remembered(phone));
  const first = model.begin(phone);
  model.settle(phone, false);
  assert.deepEqual(
    [row(model, phone).note, row(model, phone).action],
    [
      "Not confirmed. This device may still have access.",
      {
        label: "Retry",
        confirm: "Revoke access for this device?",
        busy: false,
      },
    ],
  );
  assert.deepEqual(model.begin(phone), first);
  assert.equal(row(model, phone).note, undefined);
  model.settle(phone, true);
  assert.deepEqual(model.view().rows, []);
});

test("an unread list says so, unless the daemon has none", () => {
  const model = devices();
  model.fail(new ConnectionError("timeout"));
  assert.equal(model.view().note, "Device list unavailable");
  model.load(remembered(phone));
  assert.equal(model.view().note, undefined);
  // What was read before stays through a lost connection.
  model.fail(new ConnectionError("unreachable"));
  assert.deepEqual(
    [model.view().rows.length, model.view().note],
    [1, undefined],
  );
  // An older daemon, and a trusted listener, which asks nobody to sign in.
  const none = devices();
  none.fail(new ConnectionError("unexpected", "HTTP 404", 404));
  assert.deepEqual([none.view().rows, none.view().note], [[], undefined]);
  none.fail(new ConnectionError("unexpected", "HTTP 503", 503));
  assert.equal(none.view().note, "Device list unavailable");
  const empty = devices();
  empty.load({});
  assert.deepEqual([empty.view().rows, empty.view().note], [[], undefined]);
});
