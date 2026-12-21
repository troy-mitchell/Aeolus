import { nodeCommand, entry, packaged, sourceRoot } from "../core/runtime.ts";
import { request } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { socket, id, identity, config } from "../core/config.ts";
const [cmd = "tui", target, ...rest] = process.argv.slice(2);
function call(path: string, b?: object) {
  return new Promise<any>((resolve, reject) => {
    const req = request(
      { socketPath: socket, path: "/v1/" + path, method: b ? "POST" : "GET" },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (s) => (data += s));
        res.on("end", () => {
          try {
            const out = JSON.parse(data);
            out.error ? reject(Error(out.error)) : resolve(out);
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    if (path === "health" || path === "daemon/stop" || path === "web/status")
      req.setTimeout(3000, () =>
        req.destroy(Error("Daemon request timed out")),
      );
    req.end(b ? JSON.stringify({ ...b, requestId: id() }) : undefined);
  });
}
async function start() {
  try {
    await call("health");
    return;
  } catch {}
  const p = spawn(nodeCommand, [entry(import.meta.url, "../daemon.ts")], {
    detached: true,
    stdio: "ignore",
  });
  p.unref();
  for (let i = 0; i < 60; i++) {
    await wait(100);
    try {
      await call("health");
      return;
    } catch {}
  }
  throw Error(
    "Startup failed. Run aeolus daemon in the foreground for details",
  );
}
async function restart() {
  // Reject invalid settings before interrupting a healthy daemon.
  const { Architects } = await import("../modules/architects/index.ts");
  new Architects().enabled(config());
  let stopped;
  try {
    stopped = await call("daemon/stop", {});
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
    return start();
  }
  if (stopped.stopping !== true)
    throw Error("Daemon did not acknowledge shutdown");
  // Older daemons acknowledge shutdown without a process identity.
  const running = () =>
    stopped.birth
      ? identity(stopped.pid) === stopped.birth
      : existsSync(socket);
  const deadline = Date.now() + 6000;
  while (running()) {
    if (Date.now() >= deadline)
      throw Error("Timed out waiting for daemon shutdown");
    await wait(50);
  }
  return start();
}

async function main() {
  if (
    (cmd === "--help" || cmd === "-h" || cmd === "help") &&
    target === undefined
  ) {
    console.log(`Aeolus · one console across projects

Getting started
  aeolus                          Start the terminal or resume setup
  aeolus setup [architect|console|executor|delegation|web|language]
  aeolus setup --from FILE|- [--check]
  aeolus doctor [--json]
  aeolus web status [--json] | web enable [IP:PORT] | web disable
  aeolus pi status [--json] | pi check PATH [--json]
  aeolus pi login ALIAS [--no-browser|--api-key] | pi auth ALIAS [--json]

Work
  aeolus daemon [start|stop|restart|status]
  aeolus status | metrics [handoff] | quota
  aeolus ask TEXT | send ID TEXT | rotate ID
  aeolus answer RUN TEXT | cancel RUN | resolve RUN --confirmed-stopped

Installation
  aeolus install pi | update [pi|--with-pi] | rollback | uninstall --yes
  aeolus --version`);
    return;
  }
  if (cmd === "setup") {
    const { setup } = await import("./setup/index.ts");
    return setup(process.argv.slice(3));
  }
  if (["install", "update", "rollback", "uninstall"].includes(cmd)) {
    const { installation } = await import("./installation.ts");
    return installation(cmd, process.argv.slice(3));
  }
  if (cmd === "doctor") {
    const { doctor } = await import("./doctor.ts");
    return doctor(
      process.argv.slice(3),
      () => call("health"),
      () => call("web/status"),
    );
  }
  if (cmd === "web") {
    const { webCommand } = await import("./web.ts");
    return webCommand(process.argv.slice(3), () => call("web/status"));
  }
  if (cmd === "pi") {
    const { piCommand } = await import("./pi.ts");
    return piCommand(target, rest);
  }
  if (cmd === "--version" || cmd === "-V") {
    const { displayVersion, versionInfo } = await import("../core/version.ts");
    console.log("aeolus " + displayVersion(versionInfo()));
    return;
  }
  if (cmd === "daemon") {
    if (target === "restart" && !rest.length) return restart();
    if (target === "stop") return call("daemon/stop", {});
    if (target === "start") return start();
    if (target === "status") return call("health");
    if (target) throw Error("usage: aeolus daemon [start|stop|restart|status]");
    await import("../daemon.ts");
    return;
  }
  if (cmd === "tui") {
    const dir = fileURLToPath(new URL("../../tui/", import.meta.url));
    if ((target && target !== "--debug") || rest.length)
      throw Error("usage: aeolus tui [--debug]");
    if (packaged && target) throw Error("--debug requires a source checkout");
    if (process.stdin.isTTY && process.stdout.isTTY) {
      let running = true;
      try {
        await call("health");
      } catch (error) {
        if (
          !["ENOENT", "ECONNREFUSED"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw error;
        running = false;
      }
      if (!running) {
        const { firstRun } = await import("./setup/wizard.ts");
        if (!(await firstRun())) return;
      }
    }
    await start();
    // Let Cargo validate the selected profile against source and lockfile.
    // Resolve its configuration in the checkout, never a launch project.
    const r = spawnSync(
      packaged ? join(sourceRoot, "runtime/aeolus-tui") : "cargo",
      packaged
        ? []
        : [
            "run",
            ...(target === "--debug" ? [] : ["--release"]),
            "--locked",
            "--quiet",
            "--manifest-path",
            join(dir, "Cargo.toml"),
          ],
      {
        cwd: packaged ? undefined : dir,
        stdio: "inherit",
        env: { ...process.env, AEOLUS_SOCKET: socket },
      },
    );
    if (r.error) throw r.error;
    process.exitCode = r.status ?? 1;
    return;
  }
  if (cmd === "quota" && !target) return call("quota");
  if (cmd === "metrics" && target === "handoff" && !rest.length)
    return call("metrics/handoff");
  if (cmd === "metrics" && !target) {
    const { metrics } = await import("./metrics.ts");
    return metrics((await call("snapshot")).runs);
  }
  if (cmd === "status") return call("snapshot");
  const text = rest.join(" ");
  if (cmd === "ask") {
    const message = [target, ...rest].join(" ");
    if (!message.trim()) throw Error("usage: aeolus ask TEXT");
    return call("mainstage/send", { text: message });
  }
  if (target && /^[\w-]+$/.test(target)) {
    if (cmd === "send" && text.trim())
      return call(`subjects/${target}/send`, { text });
    if (cmd === "rotate" && !rest.length)
      return call(`subjects/${target}/rotate`, {});
    if (cmd === "cancel" && !rest.length)
      return call(`runs/${target}/cancel`, {});
    if (cmd === "answer" && text.trim()) {
      const { questionId } = await call(`runs/${target}`);
      if (!questionId) throw Error("This run has no pending question");
      return call(`runs/${target}/answer`, { text, questionId });
    }
    if (cmd === "resolve" && text === "--confirmed-stopped")
      return call(`runs/${target}/resolve`, { confirmStopped: true });
  }
  throw Error(
    "usage: aeolus [--version|-V|setup|install pi|update|rollback|uninstall --yes|doctor [--json]|pi status|pi check PATH|pi auth ALIAS|pi login ALIAS|web status|web enable [IP:PORT]|web disable|tui [--debug]|daemon [start|stop|restart|status]|status|metrics [handoff]|quota|ask TEXT|send ID TEXT|rotate ID|answer RUN TEXT|cancel RUN|resolve RUN --confirmed-stopped]",
  );
}
try {
  const result = await main();
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
}
