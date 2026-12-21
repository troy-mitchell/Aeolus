import { request } from "node:http";
import { id, socket } from "../core/config.ts";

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
