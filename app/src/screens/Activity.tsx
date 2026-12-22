import { ScrollView, View } from "react-native";
import { title } from "../../../client/model.js";
import { status } from "../../../client/run.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Badge,
  bar,
  Elapsed,
  Empty,
  Icon,
  Row,
  Spinner,
  Text,
  themed,
} from "../ui";

/** The right panel. Placeholder of the activity task. */
export function Activity() {
  const styles = useStyles();
  const { show } = useActions();
  const runs = useSession((s) =>
    s.state.runs
      .filter(
        (r) =>
          !r.parent &&
          ["running", "delegated"].includes(r.status) &&
          (s.subject === "main" || r.subject === s.subject),
      )
      .map((r) => ({
        id: r.id,
        attempt: r.attempt,
        since: r.started,
        title: title(s.state, r.subject),
        status: status(r),
      })),
  );
  return (
    <View style={styles.panel}>
      <View style={styles.head}>
        <Icon name="pulse" tone="mid" />
        <Text kind="heading">{tr("Activity")}</Text>
        <Badge count={runs.length} />
      </View>
      {runs.length ? (
        <ScrollView>
          {runs.map((r) => (
            <Row
              key={r.id}
              title={r.title}
              detail={r.status}
              leading={<Spinner />}
              trailing={<Elapsed since={r.since} />}
              onPress={() =>
                show("AttemptDetail", { run: r.id, attempt: r.attempt })
              }
            />
          ))}
        </ScrollView>
      ) : (
        <Empty
          icon="pulse"
          title={tr("No active work")}
          action={{
            label: tr("Activity history"),
            icon: "history",
            onPress: () => show("History"),
          }}
        />
      )}
    </View>
  );
}

const useStyles = themed(() => ({
  panel: { flex: 1, paddingHorizontal: 8 },
  head: {
    minHeight: bar,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 11,
  },
}));
