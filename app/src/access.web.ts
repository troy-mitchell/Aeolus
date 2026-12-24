import type { Access, Door, Outcome } from "./access";
import { clear, deviceKey, local, tab, tokenKey, trusted } from "./browser";
import type { Problem } from "./session";
import { withdraw } from "./ui";

// The listener serves this page, so its address is known. browser.ts holds
// the credentials.
const isProof = (token: string) =>
  /^device\.[a-f0-9]{24}\.[a-f0-9]{64}$/.test(token);

/** The address of the page and its daemon. */
export const here = { host: location.hostname, port: Number(location.port) };

function stored() {
  if (trusted) {
    tab.remove(tokenKey);
    return "";
  }
  const proof = local.get(deviceKey);
  return tab.get(tokenKey) || (proof && isProof(proof) ? proof : undefined);
}
// Whoever signs in has to know that the browser refused to store it.
function save({ token }: { token: string }) {
  if (token && !isProof(token)) sessionStorage.setItem(tokenKey, token);
}
/** Drop the credential in use, and with it what was kept for its session. */
function forget(token?: string) {
  const device = local.get(deviceKey);
  // A tab with the token has nothing outside of itself. A newer proof stays,
  // with what was kept for it.
  const shares = token === "" || (!!token && isProof(token));
  clear(shares && (!device || device === token));
}

/** Exchange the token for a device proof and keep only that. */
async function enroll(
  token: string,
): Promise<{ proof: string } | { problem: Problem }> {
  try {
    const response = await fetch("/v1/web/devices", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(16000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "remember" }),
    });
    if (response.status === 401) return { problem: "token" };
    if (!response.ok) throw Error("Enrollment failed");
    const { proof } = await response.json();
    if (!isProof(proof)) throw Error("Invalid grant");
    localStorage.setItem(deviceKey, proof);
    sessionStorage.removeItem(tokenKey);
    return { proof };
  } catch {
    return { problem: "enrollment" };
  }
}

function browser({ view, update, dial, cancel, leave, api }: Door): Access {
  // What the last attempt used. A failed one can be repeated with it.
  let current: string | undefined;

  function out(problem?: Problem) {
    const token = current;
    current = undefined;
    leave({ problem, progress: undefined });
    withdraw();
    forget(token);
  }
  const refused = () => out(current && isProof(current) ? "device" : "token");

  async function open(token: string): Promise<Outcome> {
    current = token;
    update({
      connection: here,
      problem: undefined,
      progress: "connecting",
    });
    const outcome = await dial(
      { ...here, token },
      { save, loading: () => update({ progress: "loading" }) },
    );
    const { connected, problem } = outcome;
    if (problem === "token") refused();
    else if (problem)
      // The page came from this address. The network or the daemon failed.
      update({
        phase: "starting",
        progress: undefined,
        problem: ["timeout", "storage"].includes(problem)
          ? problem
          : "unreachable",
      });
    else if (connected) update({ progress: undefined });
    return outcome;
  }

  // Another tab signed this browser out.
  window.addEventListener("storage", () => {
    if (current && isProof(current) && local.get(deviceKey) !== current) out();
  });

  return {
    resume() {
      const token = current ?? stored();
      if (token === undefined) {
        // An older page or a listener without sign-in can have left something.
        clear(true);
        return update({ phase: "setup" });
      }
      update({ phase: "starting" });
      void open(token);
    },
    edit: () => out(),
    async connect({ token }, remember) {
      if (view().progress) return { connected: false };
      if (!token) {
        update({ problem: "empty" });
        return { connected: false, problem: "empty" };
      }
      if (!remember) return open(token);
      update({
        connection: here,
        problem: undefined,
        progress: "connecting",
      });
      const grant = await enroll(token);
      if ("proof" in grant) return open(grant.proof);
      const { problem } = grant;
      if (problem === "token") out(problem);
      else update({ progress: undefined, problem });
      return { connected: false, problem };
    },
    cancel,
    signOut() {
      // Close this browser at once. A network fault must not look like a
      // confirmation that the daemon has revoked the grant.
      const revoked =
        current &&
        isProof(current) &&
        api("web/devices", { action: "revoke", id: current.split(".")[1] });
      out();
      if (revoked)
        revoked.catch(() => {
          const { phase, progress } = view();
          if (phase === "setup" && !progress) update({ problem: "revocation" });
        });
    },
    refused,
  };
}

// The app's own setup with its address form, only for its scenarios. The
// compiler replaces the switch and drops the other branch.
export const access: (door: Door) => Access =
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? require("./access.ts").access
    : browser;
