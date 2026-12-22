import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readWebFile } from "../core/web-token.ts";

const lifetime = 30 * 86400;
const maxDevices = 32;
const file = "web.devices.json";
const hex = /^[a-f0-9]{64}$/;
const deviceId = /^[a-f0-9]{24}$/;
type Device = { id: string; createdAt: number; digest: string };

function decode(raw: string | undefined, owner: string): Device[] {
  if (raw === undefined) return [];
  const data = JSON.parse(raw);
  if (
    data?.version !== 1 ||
    Object.keys(data).length !== 3 ||
    typeof data.owner !== "string" ||
    !hex.test(data.owner) ||
    !Array.isArray(data.devices) ||
    data.devices.length > maxDevices
  )
    throw Error("Unsupported device store");
  const seen = new Set<string>();
  for (const r of data.devices) {
    if (
      typeof r?.id !== "string" ||
      !deviceId.test(r.id) ||
      seen.has(r.id) ||
      !Number.isSafeInteger(r.createdAt) ||
      r.createdAt < 1 ||
      typeof r.digest !== "string" ||
      !hex.test(r.digest) ||
      Object.keys(r).length !== 3
    )
      throw Error("Invalid device store");
    seen.add(r.id);
  }
  return data.owner === owner ? data.devices : [];
}

// Only the daemon writes this optional file. The browser needs both
// origin-local proof and an HttpOnly cookie. Neither half is the web token.
export function webDevices(
  dir: string,
  token: string,
  listen: string,
  now = Date.now,
) {
  const path = join(dir, file);
  const cookie = "aeolus_" + listen.split(":")[1];
  const hash = (...values: (string | number)[]) =>
    createHmac("sha256", token).update(JSON.stringify(values)).digest("hex");
  const owner = hash("devices", 1);
  const read = () => readWebFile(path, file, 16384);
  let raw: string | undefined, devices: Device[] | undefined;
  try {
    raw = read();
    devices = decode(raw, owner);
  } catch {
    // Fail closed for devices without breaking access by primary token.
  }
  const expires = (r: Device) => r.createdAt + lifetime * 1000;
  const valid = (r: Device) => r.createdAt <= now() && now() < expires(r);
  function current() {
    if (!devices) throw Error("Device store unavailable");
    return devices.filter(valid);
  }
  function save(next: Device[]) {
    if (read() !== raw) throw Error("Device store changed");
    const body = JSON.stringify({ version: 1, owner, devices: next }) + "\n";
    const tmp = path + "." + randomBytes(12).toString("hex");
    writeFileSync(tmp, body, { mode: 0o600, flag: "wx", flush: true });
    try {
      renameSync(tmp, path);
    } catch (err) {
      unlinkSync(tmp);
      throw err;
    }
    raw = body;
    devices = next;
  }
  function active(id: string) {
    return id === "token" || !!devices?.some((r) => r.id === id && valid(r));
  }
  function authenticate(value: string, cookies = "") {
    if (
      hex.test(value) &&
      timingSafeEqual(Buffer.from(value), Buffer.from(token))
    )
      return "token";
    const match = /^device\.([a-f0-9]{24})\.([a-f0-9]{64})$/.exec(value);
    if (!match) return;
    const r = devices?.find((r) => r.id === match[1]);
    if (!r || !valid(r)) return;
    const values = cookies
      .split(";")
      .map((v) => v.trim())
      .filter((v) => v.startsWith(cookie + "="));
    if (values.length !== 1) return;
    const secret = values[0].slice(cookie.length + 1);
    if (!hex.test(secret)) return;
    const digest = hash(listen, r.id, r.createdAt, match[2], secret);
    if (timingSafeEqual(Buffer.from(r.digest), Buffer.from(digest)))
      return r.id;
  }
  const setCookie = (value: string) =>
    `${cookie}=${value}; Path=/v1; HttpOnly; SameSite=Strict; Max-Age=${value ? lifetime : 0}`;
  function list(user: string) {
    return current()
      .filter((r) => user === "token" || r.id === user)
      .map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        expiresAt: expires(r),
        current: user === r.id,
      }));
  }
  function remember(user: string) {
    if (user !== "token") return;
    const rows = current();
    if (rows.length >= maxDevices) throw Error("Device limit reached");
    const id = randomBytes(12).toString("hex"),
      createdAt = now(),
      proof = randomBytes(32).toString("hex"),
      secret = randomBytes(32).toString("hex");
    const row = {
      id,
      createdAt,
      digest: hash(listen, id, createdAt, proof, secret),
    };
    save([...rows, row]);
    return {
      cookie: setCookie(secret),
      value: { proof: `device.${id}.${proof}`, expiresAt: expires(row) },
    };
  }
  function revoke(user: string, id: string) {
    if (!deviceId.test(id) || (user !== "token" && user !== id)) return;
    const rows = current();
    if (rows.some((r) => r.id === id)) save(rows.filter((r) => r.id !== id));
    return {
      cookie: user === id ? setCookie("") : undefined,
      value: { revoked: true },
    };
  }
  return { authenticate, active, list, remember, revoke };
}
