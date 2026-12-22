// The conversation's delegation switch as data. The daemon owns the value.
// This module has no page, storage or network access, so any client can use
// it. Labels, effects and notes are interface strings for the caller to
// translate, except a refusal, which is the daemon's own message.
const OFF = "off",
  INHERIT = "inherit";

export function supported(state) {
  return !!state?.features?.subjects?.includes("configure");
}

function storedOff(state, id) {
  return state.subjects.find((s) => s.id === id)?.delegation === OFF;
}

// A delegated turn, or a child job that has not settled.
function unfinished(run) {
  return run.parent
    ? ["running", "queued", "waiting_quota", "uncertain"].includes(run.status)
    : run.status === "delegated";
}

// Conversations with delegation off. The value tells whether delegated work
// is still in flight. Stored state counts even if the switch is unsupported.
export function marks(state) {
  const off = new Map(
    state.subjects
      .filter((s) => s.delegation === OFF)
      .map((s) => [s.id, false]),
  );
  for (const run of state.runs)
    if (off.has(run.subject) && unfinished(run)) off.set(run.subject, true);
  return off;
}

export function view(state, id, off = storedOff(state, id)) {
  const inFlight = state.runs.some((r) => r.subject === id && unfinished(r));
  if (off)
    return {
      value: "off",
      inFlight,
      effect: inFlight
        ? "Delegation is off. Running jobs finish first, then the architect takes over. Jobs not yet started are withdrawn."
        : "Aeolus jobs are off. Native subagents may still run.",
    };
  if (state.delegationAvailable === false)
    return {
      value: "unavailable",
      inFlight,
      effect: "No assignments are configured in delegation.yaml.",
    };
  return {
    value: "on",
    inFlight,
    effect: "The architect may delegate according to delegation.yaml.",
  };
}

// Track the changes made from one open settings view. `begin` returns the
// request to post, if any. Settle it with exactly one `accept` or `fail`.
// The shown value changes only when a snapshot reports it.
export function delegationSwitch(id) {
  let sending, saving, through, retry, error;
  const enabled = (state, online) =>
    online && !sending && !saving && view(state, id).value !== "unavailable";

  function observe(state) {
    const off = storedOff(state, id);
    if (saving) {
      const matches = (saving === OFF) === off;
      // Older daemons omit the receipt cursor. In that case only the
      // requested value can confirm a change.
      const settled = Number.isSafeInteger(through)
        ? state.throughSeq >= through
        : matches;
      if (!settled) return;
      saving = through = undefined;
      if (!matches)
        error = "Delegation changed again. Showing the latest value.";
    } else if (retry && (retry.delegation === OFF) === off) {
      // The lost response had committed, or another client chose the same
      // value. The next press toggles it, so stop offering a retry.
      retry = error = undefined;
    }
  }

  return {
    observe,
    describe(state, online) {
      const current = view(state, id);
      return {
        on: current.value === "on",
        enabled: enabled(state, online),
        label:
          sending || saving
            ? "Saving…"
            : { on: "On", off: "Off", unavailable: "Not configured" }[
                current.value
              ],
        effect: saving
          ? view(state, id, saving === OFF).effect
          : current.effect,
        note: online ? error : "Offline. Try again after reconnecting.",
      };
    },
    begin(state, online, newId) {
      if (!enabled(state, online)) return;
      const delegation = view(state, id).value === "off" ? INHERIT : OFF;
      // Only the same value may reuse the identity of an unconfirmed request.
      sending =
        retry?.delegation === delegation
          ? retry
          : { requestId: newId(), delegation };
      retry = error = undefined;
      return sending;
    },
    accept(state, receipt) {
      saving = sending.delegation;
      through = receipt?.throughSeq;
      sending = undefined;
      observe(state);
    },
    // Pass the daemon's message for a refusal. Without one the outcome is
    // unknown and the next press for the same value repeats the request.
    fail(state, refusal) {
      if (refusal === undefined) retry = sending;
      error =
        refusal ?? "Not confirmed. Switch again to retry the same change.";
      sending = undefined;
      observe(state);
    },
  };
}
