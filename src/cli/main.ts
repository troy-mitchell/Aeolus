import { packaged, sourceRoot } from "../core/runtime.ts";
import { call } from "./client.ts";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { socket } from "../core/config.ts";
const [cmd = "tui", target, ...rest] = process.argv.slice(2);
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
  aeolus codex login ALIAS [--no-browser|--api-key] | codex status ALIAS [--json]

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
    return doctor(process.argv.slice(3), () => call("health"));
  }
  if (cmd === "web") {
    const { webCommand } = await import("./web.ts");
    return webCommand(process.argv.slice(3));
  }
  if (cmd === "pi") {
    const { piCommand } = await import("./pi.ts");
    return piCommand(target, rest);
  }
  if (cmd === "codex") {
    const { codexCommand } = await import("./codex.ts");
    return codexCommand(target, rest);
  }
  if (cmd === "--version" || cmd === "-V") {
    const { displayVersion, versionInfo } = await import("../core/version.ts");
    console.log("aeolus " + displayVersion(versionInfo()));
    return;
  }
  if (cmd === "daemon") {
    const daemon = await import("./daemon.ts");
    if (target === "restart" && !rest.length) return daemon.restart();
    if (target === "stop") return call("daemon/stop", {});
    if (target === "start") return daemon.start();
    if (target === "status") return call("health");
    if (target) throw Error("usage: aeolus daemon [start|stop|restart|status]");
    return daemon.foreground();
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
    const { start } = await import("./daemon.ts");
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
    "usage: aeolus [--version|-V|setup|install pi|update|rollback|uninstall --yes|doctor [--json]|pi status|pi check PATH|pi auth ALIAS|pi login ALIAS|codex login ALIAS|codex status ALIAS|web status|web enable [IP:PORT]|web disable|tui [--debug]|daemon [start|stop|restart|status]|status|metrics [handoff]|quota|ask TEXT|send ID TEXT|rotate ID|answer RUN TEXT|cancel RUN|resolve RUN --confirmed-stopped]",
  );
}
try {
  const result = await main();
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (e) {
  console.error(String(e));
  process.exitCode = 1;
}
