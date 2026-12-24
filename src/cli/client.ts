import type { ChildProcess } from "node:child_process";
import { request } from "node:http";
import { id, socket } from "../core/config.ts";

export async function waitForDaemon(
  child: Pick<ChildProcess, "exitCode" | "signalCode">,
  probe: () => Promise<unknown> = () => call("health"),
) {
  const started = performance.now();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      await probe();
      return;
    } catch (error) {
      // A cold runtime can take longer to bind the socket. Keep the
      // regular grace period for a competing start if our child exits.
      const code = (error as NodeJS.ErrnoException)?.code;
      const opening =
        child.exitCode === null &&
        child.signalCode === null &&
        (code === "ENOENT" || code === "ECONNREFUSED");
      if (performance.now() - started >= (opening ? 20_000 : 6000)) break;
    }
  }
  throw Error(
    "Startup failed. Run aeolus daemon in the foreground for details",
  );
}

export function call(path: string, b?: object, socketPath = socket) {
  return new Promise<any>((resolve, reject) => {
    const req = request(
      { socketPath, path: "/v1/" + path, method: b ? "POST" : "GET" },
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
