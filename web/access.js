import { icon } from "./icons.js";
import { connection } from "./model.js";

// Start authentication independently of Markdown, translations and the
// workspace. Never expose a form until its submit handler is installed.
const trusted = document.documentElement.hasAttribute("data-tailnet");
const access = document.querySelector("#access"),
  login = document.querySelector("#login"),
  field = document.querySelector("#token"),
  submit = login.querySelector("button"),
  status = document.querySelector("#access-status"),
  error = access.querySelector("[role=alert]"),
  recovery = document.querySelector("#access-retry"),
  retry = recovery.firstElementChild,
  replace = recovery.lastElementChild;
let view, client, phase, failure;
function tr(key) {
  return view?.tr(key) ?? key;
}
function paint(next, reason) {
  phase = next;
  failure = reason;
  const sending = next === "sending";
  access.hidden = next === "ready";
  login.hidden = next !== "form" && !sending;
  submit.disabled = field.disabled = next !== "form";
  submit.textContent = sending ? tr("Connecting…") : tr("Connect");
  login.querySelector("label").textContent = tr("Access token");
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
  for (const key of Object.keys(sessionStorage))
    if (key.startsWith("aeolus.")) sessionStorage.removeItem(key);
  field.value = "";
  paint("form", reason);
  field.focus();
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
  paint(manual ? "sending" : "restoring");
  const target = connection(
    token,
    async (next) => {
      const ui = view ?? (await bundle);
      if (target !== client || !ui) return;
      try {
        if (phase !== "ready") {
          if (token) sessionStorage.setItem("aeolus.token", token);
          paint("ready");
        }
        ui.render(target, next);
      } catch {
        unavailable();
      }
    },
    (err) => {
      if (target !== client) return;
      if (phase === "ready") return view.offline();
      close();
      paint(
        "failed",
        err?.name === "TimeoutError"
          ? tr("Connection timed out. Try again.")
          : tr("Connection failed. Check the daemon and your network."),
      );
      retry.onclick = () => start(token);
    },
    () => {
      if (target === client) signOut(tr("Invalid access token"));
    },
    () => {
      if (target === client && phase !== "ready") paint("loading");
    },
  );
  target.logout = trusted ? null : () => signOut();
  client = target;
}
access.querySelector("h1").prepend(icon("wind"));
login.onsubmit = (event) => {
  event.preventDefault();
  if (phase !== "form") return;
  const token = field.value.trim();
  field.value = "";
  if (token) start(token, true);
  else paint("form", tr("Invalid access token"));
};
replace.onclick = () => signOut();
if (trusted) {
  sessionStorage.removeItem("aeolus.token");
  start("");
} else {
  const cached = sessionStorage.getItem("aeolus.token");
  if (cached) start(cached);
  else paint("form");
}
