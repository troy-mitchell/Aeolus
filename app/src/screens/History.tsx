import { memo, useState } from "react";
import { View } from "react-native";
import { history } from "../../../client/navigation.js";
import type { Run } from "../../../client/snapshot.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Empty, Sheet, Text } from "../ui";
import { RunCard } from "./RunCard";

const page = 20;

/** The runs of the open conversation, or all of them in the console. */
export function History({ close }: { close: () => void }) {
  const { state } = useActions();
  const [limit, setLimit] = useState(page);
  const [before] = useState(() => state().runs.length);
  const { rows, more } = useSession((s) => {
    // A new run must not push the last one out from under the reader.
    const count = limit + Math.max(0, s.state.runs.length - before);
    const rows = history(s.state, s.page, s.subject, count + 1);
    return { rows: rows.slice(0, count), more: rows.length > count };
  });
  return (
    <Sheet title={tr("Activity history")} onClose={close} steady>
      {rows.map(({ key, title, run }) => (
        <PastRun key={key} title={title} run={run} />
      ))}
      {more && (
        <Button
          id="earlier"
          label={tr("Earlier runs")}
          onPress={() => setLimit(limit + page)}
        />
      )}
      {!rows.length && <Empty icon="history" title={tr("No activity")} />}
    </Sheet>
  );
}

const PastRun = memo(function PastRun(props: { title: string; run: Run }) {
  return (
    <View style={{ gap: 6 }}>
      <Text kind="small">{props.title}</Text>
      <RunCard run={props.run} />
    </View>
  );
});
