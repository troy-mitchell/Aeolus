import { memo, useEffect, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { search } from "../../../client/search.js";
import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import { Field, Icon, radius, Row, Rows, Sheet, themed, touch } from "../ui";

type Result = ReturnType<typeof search>[number];

/** Projects and messages that contain a text. */
export function Search({ close }: { close: () => void }) {
  const styles = useStyles();
  const { height } = useWindowDimensions();
  const { state } = useActions();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  // Look through all messages once for a frame, however fast the input is,
  // and never because a snapshot arrived.
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      setResults(search(state(), query)),
    );
    return () => cancelAnimationFrame(frame);
  }, [query, state]);
  return (
    <Sheet title={tr("Search")} onClose={close}>
      <View style={styles.field}>
        <Icon name="search" tone="muted" />
        <View style={styles.input}>
          <Field
            bare
            autoFocus
            id="search"
            label={tr("Search")}
            placeholder={tr("Search messages")}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            value={query}
            onChangeText={setQuery}
          />
        </View>
      </View>
      {/* The field stays where it is while the results change. */}
      <View style={{ minHeight: height * 0.4 }}>
        <Rows>
          {results.map((result) => (
            <ResultRow key={result.key} result={result} />
          ))}
        </Rows>
      </View>
    </Sheet>
  );
}

const ResultRow = memo(function ResultRow({ result }: { result: Result }) {
  const { open } = useActions();
  const { key, kind, title, text, open: place } = result;
  return (
    <Row
      id={"result-" + key}
      icon={kind === "project" ? "project" : "chat"}
      title={title}
      detail={text}
      lines={2}
      onPress={() => open(place.id, place.entry)}
    />
  );
});

const useStyles = themed((c) => ({
  field: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 12,
    paddingRight: 6,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: radius.control,
    backgroundColor: c.soft,
  },
  input: { flex: 1 },
}));
