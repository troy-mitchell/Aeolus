import { refusal } from "../client/commands.js";
import { delegationSwitch } from "../client/delegation.js";
import { configurable, facts } from "../client/navigation.js";
import { agentIcon } from "./icons.js";
import { dialog, el, row, small, tr } from "./render.js";

export const requestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
const fact = ({ key, label, text, actor }) =>
  row(
    el("span", "", label),
    key === "architect"
      ? el("span", "row", agentIcon(actor), small(text))
      : small(text),
  );
// Avoid repeating an unchanged live region or description.
function put(node, text = "") {
  if (node.textContent !== text) node.textContent = text;
}

let follow;
// Repaint the open dialog in place from the latest snapshot.
export function refreshConversation(state, online) {
  follow?.(state, online);
}

export function conversationSettings(ctx, id, online) {
  let state = ctx.current(),
    shown;
  if (!configurable(state, id)) return;
  const opener = document.activeElement;
  const change = delegationSwitch(id);
  const about = el("div", "facts"),
    value = el("span", ""),
    effect = el("small", ""),
    note = el("small", "error");
  const track = el("span", "track");
  track.setAttribute("aria-hidden", "true");
  effect.id = "delegation-effect";
  note.setAttribute("role", "alert");
  const control = el(
    "button",
    "switch",
    el("span", "", tr("Delegation")),
    value,
    track,
  );
  control.type = "button";
  control.autofocus = true;
  control.setAttribute("role", "switch");
  control.setAttribute("aria-label", tr("Delegation"));
  control.setAttribute("aria-describedby", effect.id);

  function paint() {
    const { title, rows } = facts(state, id),
      key = JSON.stringify([title, rows]);
    if (shown !== key) {
      shown = key;
      about.replaceChildren(el("b", "", title), ...rows.map(fact));
    }
    const now = change.describe(state, online);
    put(value, tr(now.label));
    put(effect, tr(now.effect));
    put(note, now.note && tr(now.note));
    control.setAttribute("aria-checked", String(now.on));
    // A disabled button would drop keyboard focus while a change is saved.
    control.setAttribute("aria-disabled", String(!now.enabled));
  }
  control.onclick = async () => {
    const request = change.begin(state, online, requestId);
    if (!request) return;
    paint();
    await ctx.api("subjects/" + id + "/configure", request).then(
      (receipt) => change.accept(state, receipt),
      (e) => change.fail(state, refusal(e)),
    );
    paint();
  };
  // Holding Enter must not send one change after another.
  control.onkeydown = (e) => {
    if (e.repeat) e.preventDefault();
  };

  paint();
  const d = dialog(tr("Conversation settings"), about, control, effect, note);
  function update(next, connected) {
    // Signing out removes dialogs without closing them.
    if (!d.isConnected) {
      follow = undefined;
      return;
    }
    if (!configurable(next, id)) return d.close();
    state = next;
    online = connected;
    change.observe(state);
    paint();
  }
  follow = update;
  d.addEventListener("close", () => {
    if (follow === update) follow = undefined;
    // The header may have been rebuilt since the dialog opened.
    if (!opener?.isConnected)
      document
        .querySelector('header [data-key="conversation"]')
        ?.focus({ preventScroll: true });
  });
}
