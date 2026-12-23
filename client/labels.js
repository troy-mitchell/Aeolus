/**
 * English keys of ui/ for every way a connection can fail. The last three
 * concern a browser that holds a device proof in place of the token.
 * @type {Record<import("./connection.js").Kind | "address" | "port" | "empty" | "storage" | "device" | "enrollment" | "revocation", string>}
 */
export const problems = {
  address:
    "Use a loopback address (127.0.0.1) or a Tailscale address (100.64.0.0/10).",
  port: "Enter a port from 1 to 65535.",
  empty: "Enter the access token.",
  storage: "Could not use the secure storage of this device.",
  unreachable: "Connection failed. Check the daemon and your network.",
  timeout: "Connection timed out. Try again.",
  token: "Invalid access token",
  refused: "The daemon refused this address. Enter its web listener exactly.",
  unexpected: "No Aeolus daemon answered here. Check the address and the port.",
  rejected: "The daemon rejected this command.",
  device: "Device access expired or was revoked. Enter your access token.",
  enrollment:
    "Could not remember this device. Try again or connect without remembering it.",
  revocation:
    "Signed out here. Device revocation was not confirmed. Check Settings after reconnecting.",
};
