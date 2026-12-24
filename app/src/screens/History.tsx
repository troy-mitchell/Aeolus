import { memo, useState } from "react";
import { View } from "react-native";
import { outcome } from "../../../client/card.js";
import { history } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Brand,
  Button,
  Empty,
  Field,
  IconButton,
  Sheet,
  SubjectMark,
  Text,
  radius,
  themed,
} from "../ui";
import { useDetails } from "./RunCard";
import { OutcomeView } from "./RunCardView";
import { still } from "./RunCardLines";

const page = 20;

/** The runs of the open conversation, or all of them in the console. */
export function History({ close }: { close: () => void }) {
  const styles = useStyles();
  const { state } = useActions();
  const [limit, setLimit] = useState(page);
  const [query, setQuery] = useState<string>();
  const [before] = useState(() => state().runs.length);
  const { rows, more } = useSession((s) => {
    // A new run must not push the last one out from under the reader.
    const count = limit + Math.max(0, s.state.runs.length - before);
    const rows = history(s.state, s.page, s.subject, count + 1, query);
    return { rows: rows.slice(0, count), more: rows.length > count };
  });
  const title = tr("Activity history");
  const searching = query !== undefined;
  function change(text?: string) {
    setQuery(text);
    setLimit(page);
  }
  return (
    <Sheet
      title={title}
      onClose={close}
      steady
      heading={
        <>
          {searching ? (
            <View style={styles.filter}>
              <Field
                bare
                autoFocus
                id="history-query"
                label={tr("Search activity")}
                placeholder={tr("Project, task or agent")}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="search"
                value={query}
                onChangeText={change}
              />
            </View>
          ) : (
            <Text kind="title" lines={2} style={styles.name}>
              {title}
            </Text>
          )}
          <IconButton
            small
            id="history-search"
            label={searching ? tr("Close search") : tr("Search activity")}
            icon={searching ? "back" : "search"}
            onPress={() => change(searching ? undefined : "")}
          />
        </>
      }
    >
      {rows.map((row) => (
        <PastRun key={row.key} row={row} />
      ))}
      {more && (
        <Button
          id="earlier"
          label={tr("Earlier runs")}
          onPress={() => setLimit(limit + page)}
        />
      )}
      {!rows.length && (
        <Empty
          icon={query?.trim() ? "search" : "history"}
          title={query?.trim() ? tr("No matching runs") : tr("No activity")}
        />
      )}
    </Sheet>
  );
}

const PastRun = memo(function PastRun({
  row,
}: {
  row: ReturnType<typeof history>[number];
}) {
  const styles = useStyles();
  const { title, mark, time, day, run } = row;
  const view = useSession((s) => {
    const { head, ...rest } = outcome(s.state, run);
    return {
      ...rest,
      head: { ...head, clock: head.clock && still(head.clock) },
    };
  });
  return (
    <View style={styles.row}>
      {!!day && (
        <Text kind="small" accessibilityRole="header">
          {day}
        </Text>
      )}
      <View style={styles.line}>
        {mark ? <SubjectMark mark={mark} /> : <Brand size={34} />}
        <Text kind="label" lines={1} style={styles.name}>
          {title}
        </Text>
        {!!time && <Text kind="small">{time}</Text>}
      </View>
      <OutcomeView id={"run-" + run.id} outcome={view} onOpen={useDetails()} />
    </View>
  );
});

const useStyles = themed((c) => ({
  row: { gap: 8 },
  name: { flex: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  filter: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 12,
    backgroundColor: c.raised,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.control,
  },
}));
