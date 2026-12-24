import { area, erase } from "../../client/kept.js";

// What this browser keeps for the page, and which session that belongs to. A
// tab holds the token as long as it lives. A remembered browser holds a device
// proof, which counts only together with a cookie that no script can read.
// Older pages wrote the same keys, and other tabs still do.
export const tokenKey = "aeolus.token";
export const deviceKey = "aeolus.device";

/** The storage of this tab. */
export const tab = area(() => sessionStorage);
/** The storage that every tab of this address shares. Never the token. */
export const local = area(() => localStorage);

/** A listener that signs everyone in. It marks its page. */
export const trusted = document.documentElement.hasAttribute("data-tailnet");
/** Whether this browser holds a device proof instead of the token. */
export const remembered = () => !tab.get(tokenKey) && !!local.get(deviceKey);
/** Whether drafts outlive the tab. A tab with the token takes them along. */
export const keeps = () => trusted || remembered();

/**
 * Drop everything of the session but the preferences. `all` includes what the
 * tabs share. Without the proof the other tabs add nothing to that any more.
 */
export function clear(all: boolean) {
  if (all) {
    local.remove(deviceKey);
    erase(local);
  }
  erase(tab);
}
