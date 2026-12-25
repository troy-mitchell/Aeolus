import { memo, useCallback, useState } from "react";
import { View } from "react-native";
import {
  card,
  leads,
  outcome,
  type Outcome,
  type Target,
} from "../../../client/card.js";
import { finished } from "../../../client/model.js";
import type { Action } from "../../../client/run.js";
import type { Run } from "../../../client/snapshot.js";
import { usePlace } from "../place";
import { useActions, useSession } from "../session";
import { Button, Text, themed } from "../ui";
import { still, useRepaint } from "./RunCardLines";
import { OutcomeView, RunCardView } from "./RunCardView";

/** Opens the details of an attempt. */
export function useDetails() {
  const { show } = useActions();
  return useCallback((target: Target) => show("AttemptDetail", target), [show]);
}

/**
 * Opens a turn: its conversation, or its details where that is on the screen
 * already. See leads().
 */
export function useTurn(here: string) {
  const { peek, show, state } = useActions();
  return useCallback(
    (target: Target) => {
      const subject = leads(state(), here, target);
      if (subject) peek(subject);
      else show("AttemptDetail", target);
    },
    [here, peek, show, state],
  );
}

/** A turn wherever it is shown: a card until it is over, then one line. */
export const RunCard = memo(function RunCard(props: {
  run: Run;
  /** Its public reply stands above it already. */
  previewAbove?: boolean;
}) {
  return finished(props.run) ? (
    <Over run={props.run} />
  ) : (
    <Running {...props} />
  );
});

function Running(props: { run: Run; previewAbove?: boolean }) {
  const { run, previewAbove } = props;
  const styles = useStyles();
  const open = useTurn(usePlace().subject);
  const details = useDetails();
  const view = useSession((s) => {
    const { head, ...rest } = card(s.state, run);
    return {
      ...rest,
      head: { ...head, clock: head.clock && still(head.clock) },
    };
  });
  useRepaint(view.until);
  return (
    <RunCardView
      id={run.id}
      card={view}
      onOpen={open}
      onDetails={details}
      previewAbove={previewAbove}
    >
      {view.actions.length > 0 && (
        <View style={[styles.buttons, styles.decide]}>
          {view.actions.map((action) => (
            <ActionButton
              key={action.key + action.run}
              run={action.run}
              action={action}
            />
          ))}
        </View>
      )}
    </RunCardView>
  );
}

function Over({ run }: { run: Run }) {
  const view = useSession((s) => outcome(s.state, run));
  return <RunOutcome id={"run-" + run.id} outcome={view} />;
}

/** The line of a turn that is over. With `told` its reason stands below. */
export function RunOutcome(props: {
  id?: string;
  outcome: Outcome;
  told?: boolean;
}) {
  return <OutcomeView {...props} onOpen={useTurn(usePlace().subject)} />;
}

export function JobName(props: { name?: string; category?: string }) {
  const styles = useStyles();
  const { name, category } = props;
  if (!name && !category) return null;
  return (
    <View style={styles.job}>
      <Text kind="label" style={styles.name}>
        {name}
      </Text>
      {!!category && <Text kind="small">{category}</Text>}
    </View>
  );
}

/** What the details of an attempt offer, the danger at the far end. */
export function RunActions(props: { run: string; actions: Action[] }) {
  const styles = useStyles();
  return (
    <View style={[styles.buttons, styles.foot]}>
      {props.actions.map((action) => (
        <View key={action.key} style={action.danger && styles.apart}>
          <ActionButton run={props.run} action={action} />
        </View>
      ))}
    </View>
  );
}

function ActionButton({ run, action }: { run: string; action: Action }) {
  const { perform, show } = useActions();
  const [busy, setBusy] = useState(false);
  const { label, danger, input, confirm, request } = action;
  async function press() {
    if (input) return show("JobMessage", { run, action });
    setBusy(true);
    try {
      await perform({ ...request, confirm }, label, danger);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button
      id={action.key + "-" + run}
      kind={danger ? "danger" : "default"}
      label={label}
      busy={busy}
      onPress={() => void press()}
    />
  );
}

const useStyles = themed(() => ({
  name: { flexShrink: 1, fontWeight: "600" },
  job: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 10,
  },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  decide: { paddingTop: 4, paddingBottom: 4 },
  foot: { flex: 1 },
  apart: { marginLeft: "auto" },
}));
