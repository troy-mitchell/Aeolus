// The states of the usage strip that the gallery shows, in each of its forms.
import { useState } from "react";
import { View } from "react-native";
import type { State } from "../../client/snapshot.js";
import { overview, type Quota } from "../../client/usage.js";
import { UsageBars } from "./screens/UsageStrip";
import { Text, themed } from "./ui";

const minute = 60000;
const profiles = ["claude", "codex", "agy"].map((adapter) => ({
  adapter,
  levels: [],
}));

/** Each architect and each account with what it has used, in percent. */
function quota(now: number, architects: number[], accounts: number[]): Quota {
  const resetsAt = Math.floor((now + 130 * minute) / 1000);
  const sample = (usedPercent: number, checkedAt = now) => ({
    checkedAt,
    windows: [{ minutes: 300, usedPercent, resetsAt }],
  });
  return {
    ...Object.fromEntries(
      architects.map((used, i) => [profiles[i].adapter, sample(used)]),
    ),
    executorAccounts: accounts.map((used, i) => ({
      id: "account" + i,
      checkedAt: now,
      budgets: [{ id: "daily", total: 100, remaining: 100 - used }],
    })),
  };
}

export function Strips() {
  const styles = useStyles();
  const [now] = useState(Date.now);
  const answers: Record<string, Quota | undefined> = {
    "Before the first answer": undefined,
    Enough: quota(now, [30, 48, 14], [38, 17]),
    Low: quota(now, [71, 92, 14], [38, 87]),
    Empty: quota(now, [100, 100, 50], [100, 100]),
    Unknown: quota(now, [30], [45]),
    "Many accounts": quota(now, [0, 0, 0], [0, 10, 20, 30, 40, 50, 90, 100]),
  };
  const strip = (name: string, delegationAvailable = true, online = true) =>
    (["line", "rows", "bars"] as const).map((form) => (
      <UsageBars
        key={form}
        form={form}
        now={now}
        roles={overview(answers[name], {
          state: { ...state, delegationAvailable },
          online,
          now,
        })}
        onPress={() => {}}
      />
    ));
  return (
    <View>
      {Object.keys(answers).map((name) => (
        <View key={name}>
          <Text kind="small">{name}</Text>
          <View style={styles.forms}>{strip(name)}</View>
        </View>
      ))}
      <Text kind="small">No executors</Text>
      <View style={styles.forms}>{strip("Low", false)}</View>
      <Text kind="small">Offline</Text>
      <View style={styles.forms}>{strip("Low", true, false)}</View>
    </View>
  );
}
const state = { quotaEnabled: true, profiles } as unknown as State;

const useStyles = themed(() => ({
  forms: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
}));
