import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { WebSocket } from "ws";
import { freeAddress } from "./client-fixture.ts";
import { setup } from "./fixture.ts";
import { router } from "./router-fixture.ts";
// @ts-expect-error Shared, uncompiled client module.
import { connection } from "../client/connection.js";
// @ts-expect-error Shared, uncompiled client module.
import { commands } from "../client/commands.js";

test(
  "the shared connection follows a real daemon through a restart and the background",
  { timeout: 40000 },
  async (t) => {
    const listen = await freeAddress(),
      fast = await router();
    t.after(fast.close);
    const f = await setup({
      models: fast.models,
      web: { enabled: true, listen },
    });
    t.after(f.close);
    const token = readFileSync(f.dir + "/state/web.token", "utf8").trim();
    let state: any,
      offline = 0,
      logouts = 0,
      show!: (visible: boolean) => void;
    class Socket extends WebSocket {
      constructor(url: string, protocols: string[], options: object) {
        super(url, protocols, options);
        // Every failure is also a close event, as in the other platforms.
        this.on("error", () => {});
      }
    }
    const open = (token: string) =>
      connection(
        {
          origin: "http://" + listen,
          fetch,
          WebSocket: Socket,
          AbortController,
          timers: globalThis,
          visibility(listener: typeof show) {
            show = listener;
            return () => {};
          },
        },
        token,
        {
          render: (next: any) => (state = next),
          offline: () => offline++,
          logout: () => logouts++,
        },
      );
    async function shown(text: string) {
      for (let i = 0; i < 400; i++) {
        if (state?.entries.some((e: any) => e.text === text)) return;
        await wait(25);
      }
      assert.fail("Never shown: " + text);
    }
    async function until(check: () => boolean) {
      for (let i = 0; i < 400 && !check(); i++) await wait(25);
      assert(check());
    }
    const refused = open("0".repeat(64));
    await until(() => logouts === 1);
    assert(!state);
    refused.close();

    const client = open(token);
    t.after(() => client.close());
    await until(() => !!state);
    // Nothing on this client asks for the change.
    await f.api("mainstage/send", { text: "Local reply other client" });
    await shown("Local reply other client");
    await shown("Console response other client");

    const { submit } = commands({
      ...client,
      store: {
        get: (key: string) => stored.get(key),
        set: (key: string, value: string) => stored.set(key, value),
        remove: (key: string) => stored.delete(key),
      },
      newId: () => crypto.randomUUID(),
    });
    const stored = new Map<string, string>();
    const sent = await submit("mainstage/send", { text: "Local reply here" });
    assert(sent.result);
    assert.equal(stored.size, 0);
    assert(state.entries.some((e: any) => e.text === "Local reply here"));
    await shown("Console response here");

    offline = 0;
    await f.restart();
    await until(() => offline > 0);
    await f.api("mainstage/send", { text: "Local reply after restart" });
    await shown("Local reply after restart");

    show(false);
    await f.api("mainstage/send", { text: "Local reply in background" });
    await wait(600);
    assert(!JSON.stringify(state).includes("in background"));
    show(true);
    await shown("Local reply in background");
    await f.api("mainstage/send", { text: "Local reply resumed" });
    await shown("Local reply resumed");

    const recorded = (await f.api()).exchanges.filter(
      (x: any) => x.text === "Local reply here",
    );
    assert.equal(recorded.length, 1);
    assert.equal(logouts, 1);
  },
);
