/**
 * The stored form of a connection. It holds the primary token, so write it
 * only to the platform's protected storage. This version uses exactly one
 * entry of the list.
 * @typedef {{ host: string, port: number, token: string }} Saved
 */

/** @param {Saved} connection */
export function encodeSaved({ host, port, token }) {
  return JSON.stringify({ version: 1, connections: [{ host, port, token }] });
}

/**
 * @param {string | null | undefined} text
 * @returns {Saved | undefined} undefined when nothing was saved
 */
export function decodeSaved(text) {
  if (!text) return undefined;
  const value = JSON.parse(text);
  const saved = value?.version === 1 ? value.connections?.[0] : undefined;
  if (
    typeof saved?.host !== "string" ||
    !Number.isInteger(saved.port) ||
    typeof saved.token !== "string"
  )
    throw Error("Unknown saved connection");
  return { host: saved.host, port: saved.port, token: saved.token };
}
