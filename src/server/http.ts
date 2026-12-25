import { handoffMetrics } from "../modules/sessions/metrics.ts";
import { architectModel, identity } from "../core/config.ts";
import { versionInfo } from "../core/version.ts";
import { createServer, type RequestListener } from "node:http";
import type { Dispatcher } from "../control/dispatcher.ts";
import { createHash } from "node:crypto";
import type { WebListener } from "../contracts/environment.ts";
import { readiness } from "../modules/environment/index.ts";
import { addressEntries, projectCommands, timeline } from "./timeline.ts";
export function api(d: Dispatcher, web?: () => WebListener | undefined) {
  return createServer(application(d, true, web));
}

export function application(d: Dispatcher, local = false, web?: () => WebListener | undefined): RequestListener {
  const health = { ok: true, ...versionInfo() };
  const db = d.db;
  return async (req, res) => {
    const url = req.url ?? "";
    const json = (v: unknown, code = 200) => {
      const data = JSON.stringify(v);
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
        Connection: "close",
      });
      res.end(data);
    };
    try {
      if (req.method === "GET") {
        const accounts = d.routing?.accounts;
        const quotaEnabled =
          !!d.quotas || !!accounts?.enabled || !!d.routing?.hasPlatforms;
        if (url === "/v1/quota" || url.startsWith("/v1/quota?")) {
          if (!quotaEnabled)
            return json({ error: "Quota module disabled" }, 503);
          const target =
            /^\/v1\/quota\?(architect|account)=([a-zA-Z0-9_-]+)$/.exec(url);
          if (url === "/v1/quota" || url === "/v1/quota?poll=1") {
            const automatic = url.endsWith("?poll=1");
            await Promise.all([
              d.quotas?.refresh(d.cfg, undefined, automatic),
              automatic ? undefined : accounts?.all(),
            ]);
          } else if (
            target?.[1] === "architect" &&
            d.quotas &&
            d.architects.includes(target[2])
          ) {
            await d.quotas.refresh(d.cfg, target[2]);
          } else if (target?.[1] === "account" && accounts?.view(target[2])) {
            await accounts.refresh(target[2]);
          } else if (
            url !== "/v1/quota?platforms=1" ||
            !d.routing?.hasPlatforms
          ) {
            return json({ error: "Invalid usage target" }, 400);
          }
          return json({
            ...d.quotas?.snapshot(d.cfg),
            executorPlatforms: d.routing?.hasPlatforms
              ? d.routing.platforms()
              : undefined,
            executorAccounts: accounts?.enabled
              ? d.routing!.usage()
              : undefined,
          });
        }
        if (url === "/v1/environment")
          return json(readiness(d.cfg, undefined, () => web?.()?.client));
        if (local && url === "/v1/web/status")
          return json(web?.()?.status ?? {enabled: false});
        if (local && url === "/v1/metrics/handoff")
          return json(handoffMetrics(db));
        if (local && url === "/v1/snapshot") return json(snapshot(d));
        if (local && /^\/v1\/runs\/[\w-]+$/.test(url))
          return json({ ...db.run(url.split("/")[3]), direction: undefined });
        if (/^\/v1\/runs\/[\w-]+\/activity$/.test(url)) {
          const view = d.activity(url.split("/")[3]);
          return view ? json(view) : json({ error: "not found" }, 404);
        }
        const target = /^\/v1\/subjects\/([\w-]+)\/deletion$/.exec(url)?.[1];
        if (target) return json(d.deletions.preview(target));
        if (url === "/v1/live") return json({ turns: d.stage?.live() ?? [] });
        if (url === "/v1/health") return json(health);
        if (local && url === "/v1/events/stream") {
          let seq = Number(req.headers["last-event-id"] ?? 0);
          if (!Number.isSafeInteger(seq) || seq < 0 || seq > db.seq())
            return json({ error: "invalid cursor" }, 400);
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
          });
          res.write(": connected\n\n");
          const t = setInterval(() => {
            if (!res.writableNeedDrain)
              for (const row of db.events(seq)) {
                seq = Number(row.seq);
                res.write(
                  "id: " + seq + "\ndata: " + JSON.stringify(row) + "\n\n",
                );
              }
          }, 200);
          res.on("close", () => clearInterval(t));
          return;
        }
        return json({ error: "not found" }, 404);
      }
      if (local && req.method === "POST" && url === "/v1/daemon/stop") {
        json({
          stopping: true,
          pid: process.pid,
          birth: identity(process.pid),
        });
        setImmediate(() => process.kill(process.pid, "SIGTERM"));
        return;
      }
      if (
        req.method !== "POST" ||
        !/^\/v1\/(projects\/create|mainstage\/send|inbox\/[\w-]+\/(read|answer|ignore|restore)|subjects\/[\w-]+\/(send|rotate|configure|delete|archive|restore)|runs\/[\w-]+\/(answer|amend|cancel|resolve))$/.test(
          url,
        )
      )
        return json({ error: "not found" }, 404);
      let raw = "";
      req.setEncoding("utf8");
      for await (const b of req) {
        raw += b;
        if (raw.length > 128000) throw Error("input too large");
      }
      const body = JSON.parse(raw);
      if (
        typeof body.requestId !== "string" ||
        body.requestId.startsWith("ms:")
      )
        throw Error("missing requestId");
      const hash = createHash("sha256")
        .update(url + raw)
        .digest("hex");
      const [, target, change] =
        /^\/v1\/subjects\/([\w-]+)\/(delete|archive|restore)$/.exec(url) ?? [];
      const run =
        change === "delete"
          ? d.deletions.prepare(target, body)
          : change === "archive" || change === "restore"
            ? d.archive.prepare(change, target, body)
            : () => d.action(url, body);
      const out = db.once(body.requestId, hash, run);
      json(out, 202);
    } catch (e) {
      json({ error: String(e) }, 409);
    }
  };
}

export function snapshot(d: Dispatcher) {
  const state = d.db.snapshot(
    (child) => d.supervisor?.directions.available(child) ?? false,
    d.slotWait,
    d.limits,
  );
  // Snapshot objects are detached from storage. Show the actual selection
  // for open attempts and the next selection for idle conversations.
  const busy = new Set(
    state.runs
      .filter(
        (r) => !r.parent && (r.status === "running" || r.status === "uncertain"),
      )
      .map((r) => r.subject),
  );
  for (const subject of state.subjects)
    if (!busy.has(subject.id) && d.architects.includes(subject.adapter))
      subject.model = architectModel(d.cfg, subject.adapter) ?? null;
  projectCommands(state);
  return {
    ...state,
    entries: addressEntries(state.entries),
    timeline: timeline(state),
    architects: d.architects,
    language: d.cfg.ui?.language ?? "en",
    messageMarkerColor: d.cfg.ui?.messageMarkerColor,
    profiles: d.profiles(),
    quotaEnabled:
      !!d.quotas || !!d.routing?.accounts?.enabled || !!d.routing?.hasPlatforms,
    archiveAfterDays: d.archive.days,
    mainstage: !!d.stage && !!d.cfg.models,
    delegationAvailable: !!d.collaboration?.available?.(d.cfg),
  };
}
