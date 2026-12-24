import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { config, home, identity, socket, type Config } from "../core/config.ts";
import { entry, nodeCommand, packaged } from "../core/runtime.ts";
import { clientIssue } from "../core/web-client.ts";
import { call } from "./client.ts";
import { validateListener } from "./listener.ts";
import { inspectWeb } from "./served.ts";

// A slow or malformed answer still comes from a daemon.
const probe = () =>
  call("health").then(
    () => "running" as const,
    (error) =>
      ["ENOENT", "ECONNREFUSED"].includes(error.code)
        ? ("stopped" as const)
        : ("unresponsive" as const),
  );

/** Only a checkout that serves the browser client builds it. */
const buildable = (cfg: Config) =>
  !packaged && !!cfg.web?.enabled && clientIssue() !== undefined;

async function build(note: string) {
  console.error("Building the browser client. " + note);
  const { buildWebClient } = await import("./web-build.ts");
  await buildWebClient();
}

/**
 * Build a missing or outdated client before a daemon starts. The daemon, the
 * terminal and the mobile app work without one, so a failure only warns.
 */
async function prepare() {
  let needed;
  try {
    needed = buildable(config());
  } catch {
    return; // The daemon itself reports invalid settings.
  }
  if (!needed) return;
  try {
    await build("The first build can take a few minutes.");
  } catch (error) {
    console.error(
      "Warning: the browser client could not be built. The daemon starts " +
        (clientIssue() === "missing" ? "without it" : "with the earlier one") +
        ". Everything else works as usual.\n" +
        (error as Error).message,
    );
  }
}

/** Spawn a daemon and wait for its health. A build is never part of the wait. */
async function launch() {
  const p = spawn(nodeCommand, [entry(import.meta.url, "../daemon.ts")], {
    detached: true,
    stdio: "ignore",
  });
  p.unref();
  for (let i = 0; i < 60; i++) {
    await wait(100);
    if ((await probe()) === "running") return;
  }
  throw Error(
    "Startup failed. Run aeolus daemon in the foreground for details",
  );
}

export async function start() {
  const state = await probe();
  if (state === "running") return;
  if (state === "stopped") {
    await prepare();
    // Another start may have won during the build.
    if ((await probe()) === "running") return;
  }
  await launch();
}

/** Become the daemon. One that already runs is reported before any build. */
export async function foreground() {
  if ((await probe()) === "stopped") await prepare();
  await import("../daemon.ts");
}

/** Reject settings that the next daemon could not use. */
async function usable() {
  const cfg = config();
  const { Architects } = await import("../modules/architects/index.ts");
  new Architects().enabled(cfg);
  if (cfg.web?.enabled) await validateListener(cfg, home);
  return cfg;
}

async function stop() {
  const reply = await call("daemon/stop", {});
  if (reply.stopping !== true)
    throw Error("Daemon did not acknowledge shutdown");
  // Older daemons acknowledge shutdown without a process identity.
  const running = () =>
    reply.birth ? identity(reply.pid) === reply.birth : existsSync(socket);
  const deadline = Date.now() + 6000;
  while (running()) {
    if (Date.now() >= deadline)
      throw Error("Timed out waiting for daemon shutdown");
    await wait(50);
  }
}

/**
 * Replace the running daemon. Everything that can fail beforehand happens
 * while it still serves, so an error leaves it as it was.
 */
export async function restart() {
  let cfg = await usable();
  if (buildable(cfg)) {
    if ((await probe()) === "stopped") return start();
    try {
      await build("The running daemon keeps serving until it is ready.");
    } catch (error) {
      throw Error(
        "Restart cancelled. The running daemon is unchanged.\n" +
          (error as Error).message,
      );
    }
    // The settings may have changed during the build.
    cfg = await usable();
  }
  try {
    await stop();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
    return start();
  }
  try {
    await launch();
  } catch {
    throw Error(
      "The earlier daemon has stopped and the new one did not start. Run aeolus daemon in the foreground for details",
    );
  }
  if (!cfg.web?.enabled) return;
  const { client } = await inspectWeb(cfg);
  if (client.state !== "current")
    throw Error(
      "The daemon restarted, but the check of its browser client failed (" +
        client.state +
        "). " +
        client.reason +
        " Run aeolus web status to check again.",
    );
}
