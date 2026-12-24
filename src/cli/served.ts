import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Config } from "../core/config.ts";
import { packaged, sourceRoot } from "../core/runtime.ts";
import type { versionInfo } from "../core/version.ts";
import { clientIssue, inputDigest } from "../core/web-client.ts";
import {
  buildRecord,
  pageFiles,
  servedIssue,
} from "../modules/environment/web-client.ts";
import { call } from "./client.ts";
import { activeWeb, localAddress } from "./listener.ts";

const timeout = 5000;
const maxBytes = 32 << 20;

export type ServedClient = {
  state:
    | "current"
    | "restart"
    | "outdated"
    | "missing"
    | "damaged"
    | "foreign"
    | "unreachable"
    | "unknown"
    | "stopped"
    | "off";
  /** The sources that the served build names. */
  build?: string;
  reason?: string;
  /** The command that helps. */
  action?: string;
};

type Answer = Pick<IncomingMessage, "headers"> & {
  status?: number;
  body: Buffer;
};

// The address may belong to another service. Send no credential, follow no
// redirect and bound both the time and the size of the whole answer.
async function get(listen: string, path: string): Promise<Answer> {
  const [host, port] = listen.split(":");
  const signal = AbortSignal.timeout(timeout);
  const req = request({
    host,
    port,
    path,
    headers: { host: listen },
    agent: false,
    signal,
  });
  // A failure after the headers also reaches the reader below.
  req.on("error", () => {});
  req.end();
  try {
    const [res] = (await once(req, "response")) as [IncomingMessage];
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      if (size > maxBytes) throw Error("Answer too large");
      chunks.push(chunk);
    }
    return {
      status: res.statusCode,
      headers: res.headers,
      body: Buffer.concat(chunks),
    };
  } catch (error) {
    // Halfway through a body the deadline looks like a lost connection.
    if (signal.aborted)
      throw Object.assign(Error("No answer in time"), { code: "ETIMEDOUT" });
    throw error;
  } finally {
    req.destroy();
  }
}

/** The listener names its own address in the policy of every answer. */
const isListener = (answer: Answer, listen: string) =>
  String(answer.headers["content-security-policy"]).includes(
    " ws://" + listen + ";",
  );

/** What the served build has to match. */
function expected() {
  try {
    return packaged
      ? buildRecord(readFileSync(join(sourceRoot, "web/build.json"))).inputs
      : inputDigest(sourceRoot);
  } catch {
    // Unreadable sources confirm no build.
  }
}

function unreachable(reason: string): ServedClient {
  return { state: "unreachable", reason, action: "aeolus daemon restart" };
}

/**
 * Ask the address like a browser. `ours` is false if this daemon does not
 * listen there, so any answer comes from another service.
 */
async function visit(
  listen: string,
  ours: boolean,
  fallback: ServedClient,
): Promise<ServedClient> {
  const foreign: ServedClient = {
    state: "foreign",
    reason: "Another service answers at this address.",
    action: "aeolus setup web",
  };
  // Never contact another machine that has the address now.
  if (!localAddress(listen))
    return ours
      ? unreachable("The address does not belong to this machine now.")
      : fallback;
  let page: Answer;
  try {
    page = await get(listen, "/");
  } catch (error) {
    const { code = "" } = error as NodeJS.ErrnoException;
    if (code === "ECONNREFUSED")
      return ours ? unreachable("Nothing listens at this address.") : fallback;
    if (!ours || code.startsWith("HPE_")) return foreign;
    return unreachable(
      code === "ETIMEDOUT"
        ? "The listener did not answer in time."
        : "The listener closed the connection.",
    );
  }
  if (!ours || !isListener(page, listen)) return foreign;
  if (page.status !== 200 && page.status !== 503)
    return unreachable("The listener refused the page.");

  const served = new Map<string, Buffer>();
  // The daemon lists all that it loaded. The bytes still come from the address.
  let listed: string[] | undefined;
  if (page.status === 200) {
    served.set("/", page.body);
    try {
      const { files } = await call("web/status");
      if (Array.isArray(files)) listed = files;
    } catch {
      // Only what the page names can be checked.
    }
    const names = new Set([
      ...(listed ?? ["/build.json"]),
      ...pageFiles(page.body),
    ]);
    try {
      for (const name of names) {
        if (served.has(name)) continue;
        const { status, body } = await get(listen, name);
        if (status === 200) served.set(name, body);
      }
    } catch {
      return unreachable("The listener did not send all of its files.");
    }
  }
  const issue = servedIssue(served, expected(), !!listed);
  const build = buildRecord(served.get("/build.json")).inputs;
  if (!issue) return { state: "current", build };
  if (issue === "outdated")
    return {
      build,
      action: "aeolus daemon restart",
      ...(clientIssue()
        ? {
            state: "outdated",
            reason: "The sources changed after this client was built.",
          }
        : {
            state: "restart",
            reason:
              "The matching client is built. The daemon still serves another one.",
          }),
    };
  return {
    state: issue,
    build,
    reason:
      (issue === "missing"
        ? "The daemon started without a built client."
        : "Files of the client are missing, empty or changed.") +
      (packaged ? " Reinstall Aeolus." : ""),
    action: packaged ? undefined : "aeolus daemon restart",
  };
}

/** Compare the settings with what the daemon and its address really do. */
export async function inspectWeb(cfg: Config) {
  const [active, daemon] = await Promise.all([
    activeWeb(),
    call("health").then(
      ({ ok, ...build }) => ({
        state: "running" as const,
        ...(build as ReturnType<typeof versionInfo>),
      }),
      (error) => ({
        state: ["ENOENT", "ECONNREFUSED"].includes(error.code)
          ? ("stopped" as const)
          : ("unreachable" as const),
      }),
    ),
  ]);
  const listening = typeof active === "object" && active.enabled;
  const listen = listening
    ? active.listen
    : cfg.web?.enabled
      ? cfg.web.listen
      : undefined;
  const idle: ServedClient =
    active === "stopped"
      ? {
          state: "stopped",
          reason: "The daemon is not running.",
          action: "aeolus daemon start",
        }
      : active === "unknown"
        ? {
            state: "unknown",
            reason: "The daemon does not report its listener.",
            action: "aeolus daemon restart",
          }
        : { state: "off", reason: "The daemon has no browser listener." };
  return {
    active,
    daemon,
    address: listen && "http://" + listen,
    client: listen
      ? await visit(listen, listening || active === "unknown", idle)
      : idle,
  };
}
