import { icon } from "./icons.js";
import { connection } from "../client/connection.js";
import { platform } from "./platform.js";

// Start authentication independently of Markdown, translations and the
// workspace. Never expose a form until its submit handler is installed.
const trusted = document.documentElement.hasAttribute("data-tailnet");
const access = document.querySelector("#access"),
  login = document.querySelector("#login"),
  field = document.querySelector("#token"),
  remember = document.querySelector("#remember"),
  submit = login.querySelector("button"),
  status = document.querySelector("#access-status"),
  error = access.querySelector("[role=alert]"),
  recovery = document.querySelector("#access-retry"),
  retry = recovery.firstElementChild,
  replace = recovery.lastElementChild;
const deviceKey = "aeolus.device";
const deviceProof = /^device\.[a-f0-9]{24}\.[a-f0-9]{64}$/;
let view, client, phase, failure, device;
function tr(key) {
  return view?.tr(key) ?? key;
}
function paint(next, reason) {
  phase = next;
  failure = reason;
  const sending = next === "sending";
  access.hidden = next === "ready";
  login.hidden = next !== "form" && !sending;
  submit.disabled = field.disabled = remember.disabled = next !== "form";
  submit.textContent = sending ? tr("Connecting…") : tr("Connect");
  login.querySelector("label").textContent = tr("Access token");
  login.querySelector(".remember span").textContent = tr(
    "Remember this device for 30 days",
  );
  login.querySelector("small").textContent = tr(
    "Read web.token in the daemon state directory.",
  );
  status.hidden = next !== "restoring" && next !== "loading";
  status.textContent =
    next === "loading" ? tr("Loading conversations…") : tr("Connecting…");
  error.hidden = !reason;
  error.textContent = reason ? tr(reason) : "";
  recovery.hidden = next !== "failed" && next !== "unavailable";
  replace.hidden = trusted || next === "unavailable";
  replace.textContent = tr("Use another token");
  retry.textContent = next === "unavailable" ? tr("Reload") : tr("Retry");
}
function close() {
  client?.close();
  client = null;
  retry.onclick = null;
}
function signOut(reason) {
  close();
  view?.reset();
  if (device && localStorage.getItem(deviceKey) === device)
    localStorage.removeItem(deviceKey);
  device = undefined;
  remember.checked = false;
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith("aeolus.")) sessionStorage.removeItem(key);
  field.value = "";
  paint("form", reason);
  field.focus();
}
function logout() {
  // Close this browser immediately. Never make a network fault look like
  // a confirmation that the server has revoked the grant.
  const revoke =
    device &&
    client?.api("web/devices", { action: "revoke", id: device.split(".")[1] });
  signOut();
  revoke?.catch(() => {
    if (phase === "form")
      paint(
        "form",
        tr(
          "Signed out here. Device revocation was not confirmed. Check Settings after reconnecting.",
        ),
      );
  });
}
function unavailable() {
  close();
  view?.reset();
  paint("unavailable", tr("Could not load the workspace. Reload this page."));
  retry.onclick = () => location.reload();
}
const bundle = import("./app.js").then((module) => {
  view = module;
  paint(phase, failure);
  return module;
}, unavailable);
function start(token, manual = false) {
  close();
  device = deviceProof.test(token) ? token : undefined;
  paint(manual ? "sending" : "restoring");
  const target = connection(platform(), token, {
    async render(next) {
      const ui = view ?? (await bundle);
      if (target !== client || !ui) return;
      try {
        if (phase !== "ready") {
          if (token && !device) sessionStorage.setItem("aeolus.token", token);
          paint("ready");
        }
        ui.render(target, next);
      } catch {
        unavailable();
      }
    },
    offline(err) {
      if (target !== client) return;
      if (phase === "ready") return view.offline();
      close();
      paint(
        "failed",
        err?.kind === "timeout"
          ? tr("Connection timed out. Try again.")
          : tr("Connection failed. Check the daemon and your network."),
      );
      retry.onclick = () => start(token);
    },
    logout() {
      if (target === client)
        signOut(
          device
            ? tr(
                "Device access expired or was revoked. Enter your access token.",
              )
            : tr("Invalid access token"),
        );
    },
    loading() {
      if (target === client && phase !== "ready") paint("loading");
    },
  });
  target.logout = trusted ? null : logout;
  client = target;
}
async function enroll(token) {
  paint("sending");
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
    if (phase !== "sending") return;
    if (response.status === 401) return signOut(tr("Invalid access token"));
    if (!response.ok) throw Error("Enrollment failed");
    const { proof } = await response.json();
    if (phase !== "sending") return;
    if (!deviceProof.test(proof)) throw Error("Invalid grant");
    localStorage.setItem(deviceKey, proof);
    sessionStorage.removeItem("aeolus.token");
    start(proof, true);
  } catch {
    if (phase === "sending")
      paint(
        "form",
        tr(
          "Could not remember this device. Try again or connect without remembering it.",
        ),
      );
  }
}
access.querySelector("h1").prepend(icon("wind"));
login.onsubmit = (event) => {
  event.preventDefault();
  if (phase !== "form") return;
  const token = field.value.trim();
  field.value = "";
  if (token && remember.checked) void enroll(token);
  else if (token) start(token, true);
  else paint("form", tr("Invalid access token"));
};
replace.onclick = () => signOut();
window.addEventListener("storage", (event) => {
  if (
    device &&
    (!event.key || event.key === deviceKey) &&
    localStorage.getItem(deviceKey) !== device
  )
    signOut();
});
if (trusted) {
  sessionStorage.removeItem("aeolus.token");
  start("");
} else {
  const saved = localStorage.getItem(deviceKey);
  const cached =
    sessionStorage.getItem("aeolus.token") ||
    (deviceProof.test(saved) ? saved : null);
  if (cached) start(cached);
  else paint("form");
}
