import { date, tr } from "./text.js";

/**
 * @typedef {object} Device A browser that signed in to stay connected
 * @property {string} id
 * @property {number} createdAt
 * @property {number} expiresAt
 * @property {boolean} current The client that asks. It cannot revoke anyone.
 *
 * @typedef {object} Row
 * @property {string} key
 * @property {string} label
 * @property {string} detail
 * @property {string} [note]
 * @property {{ label: string, confirm: string, busy: boolean }} [action]
 *   Ask `confirm` and name the row, then `begin(key)`.
 */

/**
 * The remembered browsers of one open settings view. Requests go straight to
 * `path`, because access never enters the command ledger. Revoking twice has
 * the same effect as once, so a lost answer can be repeated.
 */
export function devices() {
  /** @type {Device[] | undefined} */
  let list;
  let unavailable = false;
  /** @type {Set<string>} */
  const sending = new Set();
  /** @type {Set<string>} */
  const unconfirmed = new Set();
  /** @type {Set<string>} */
  const revoked = new Set();

  return {
    path: "web/devices",
    /** @param {{ devices?: Device[] } | null} answer */
    load(answer) {
      list = answer?.devices ?? [];
      unavailable = false;
    },
    /**
     * An earlier list stays. An older daemon and a listener without sign-in
     * have none to show.
     * @param {any} [error]
     */
    fail(error) {
      unavailable = !list && error?.status !== 404;
    },
    /** @param {string} key The body to post, if this device can be revoked now */
    begin(key) {
      const known = list?.some((d) => d.id === key && !d.current);
      if (!known || sending.has(key) || revoked.has(key)) return;
      sending.add(key);
      unconfirmed.delete(key);
      return { action: "revoke", id: key };
    },
    /** @param {string} key @param {boolean} confirmed */
    settle(key, confirmed) {
      sending.delete(key);
      (confirmed ? revoked : unconfirmed).add(key);
    },
    /** @returns {{ title: string, rows: Row[], note?: string }} */
    view() {
      return {
        title: tr("Remembered devices"),
        // A list that was read before a revocation arrives after it.
        rows: (list ?? [])
          .filter((d) => !revoked.has(d.id))
          .map(({ id, current, createdAt, expiresAt }) => ({
            key: id,
            label: (current ? tr("This browser") + " · " : "") + id.slice(0, 8),
            detail:
              date(createdAt, true) +
              " · " +
              tr("Expires") +
              " " +
              date(expiresAt, true),
            note: current
              ? tr("Sign in with your token to manage other devices.")
              : unconfirmed.has(id)
                ? tr("Not confirmed. This device may still have access.")
                : undefined,
            action: current
              ? undefined
              : {
                  label: unconfirmed.has(id) ? tr("Retry") : tr("Revoke"),
                  confirm: tr("Revoke access for this device?"),
                  busy: sending.has(id),
                },
          })),
        note: unavailable ? tr("Device list unavailable") : undefined,
      };
    },
  };
}
