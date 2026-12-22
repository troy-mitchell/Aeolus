// Mirror the addresses src/core/config.ts accepts for the listener, so a
// client can explain a wrong one before it sends the token anywhere.

/**
 * @typedef {object} Address
 * @property {string} host
 * @property {number} port
 * @property {string} origin The listener's own HTTP origin.
 */

/**
 * @param {string} host
 * @returns {boolean} IPv4 loopback or 100.64.0.0/10
 */
export function privateHost(host) {
  const parts = host.split(".");
  if (
    parts.length !== 4 ||
    parts.some((n) => !/^(0|[1-9]\d{0,2})$/.test(n) || Number(n) > 255)
  )
    return false;
  const [first, second] = parts.map(Number);
  return first === 127 || (first === 100 && second >= 64 && second <= 127);
}

/**
 * Take the host and the port out of a pasted text such as
 * http://100.64.0.1:8769/ or a line of `aeolus web status`. Any other text
 * stays the host as it is, for parseAddress() to refuse.
 * @param {string} text
 * @returns {{ host: string, port?: string }}
 */
export function splitAddress(text) {
  // No part of a longer name, a user before "@" or another protocol.
  const found =
    /(?:^|[^\w.@/:-]|\bhttp:\/\/)(\d+(?:\.\d+){3})(?::(\d+))?(?![\w@:-]|\.\w)/i.exec(
      text,
    );
  return found ? { host: found[1], port: found[2] } : { host: text };
}

/**
 * @param {string} host
 * @param {string} port
 * @returns {{ address: Address } | { problem: "address" | "port" }}
 */
export function parseAddress(host, port) {
  host = host.trim();
  port = port.trim();
  if (!privateHost(host)) return { problem: "address" };
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    return { problem: "port" };
  return {
    address: { host, port: Number(port), origin: `http://${host}:${port}` },
  };
}
