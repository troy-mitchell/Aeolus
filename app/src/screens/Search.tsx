import { memo, useEffect, useRef, useState } from "react";
import { ScrollView, View, type ScrollViewInstance } from "react-native";
import { search, type Excerpt, type Result } from "../../../client/search.js";
import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import {
  Field,
  Icon,
  radius,
  Row,
  Rows,
  Sheet,
  side,
  Span,
  Text,
  themed,
  touch,
} from "../ui";
import { rowKeys } from "../ui/platform";

/** Projects and messages that contain a text, or the last projects. */
export function Search({ close }: { close: () => void }) {
  const styles = useStyles();
  const { state } = useActions();
  const [query, setQuery] = useState("");
  const [{ groups, empty }, setFound] = useState(() => search(state(), ""));
  const list = useRef<ScrollViewInstance>(null);
  const looked = useRef(query);
  // Look through all messages once for a frame, however fast the input is,
  // and never because a snapshot arrived.
  useEffect(() => {
    if (looked.current === query) return;
    const frame = requestAnimationFrame(() => {
      looked.current = query;
      setFound(search(state(), query));
      list.current?.scrollTo({ y: 0, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [query, state]);
  return (
    <Sheet fixed title={tr("Search")} onClose={close}>
      <View {...rowKeys} style={styles.body}>
        <View style={styles.field}>
          <Icon name="search" tone="muted" />
          <View style={styles.input}>
            <Field
              bare
              autoFocus
              id="search"
              label={tr("Search")}
              placeholder={tr("Search projects and messages")}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              value={query}
              onChangeText={setQuery}
            />
          </View>
        </View>
        <ScrollView
          ref={list}
          testID="results"
          style={styles.list}
          contentContainerStyle={styles.groups}
          keyboardShouldPersistTaps="handled"
        >
          {groups.map(({ key, label, rows }) => (
            <View key={key}>
              <Text
                kind="small"
                accessibilityRole="header"
                style={styles.heading}
              >
                {label}
              </Text>
              <Rows>
                {rows.map((result) => (
                  <ResultRow key={result.key} result={result} />
                ))}
              </Rows>
            </View>
          ))}
          {empty && (
            <View accessibilityLiveRegion="polite" style={styles.empty}>
              <Text kind="label" style={styles.middle}>
                {empty.title}
              </Text>
              <Text kind="small" style={styles.middle}>
                {empty.hint}
              </Text>
            </View>
          )}
        </ScrollView>
      </View>
    </Sheet>
  );
}

const ResultRow = memo(function ResultRow({ result }: { result: Result }) {
  const { open, show } = useActions();
  const { key, kind, title, text, open: place } = result;
  return (
    <Row
      id={"result-" + key}
      icon={
        kind === "project"
          ? "project"
          : kind === "archived"
            ? "archive"
            : "chat"
      }
      title={<Found in={title} />}
      detail={<Found in={text} />}
      lines={kind === "message" ? 2 : 1}
      onPress={() =>
        kind === "archived"
          ? show("ArchivedConversation", { subject: place.id })
          : open(place.id, place.entry)
      }
    />
  );
});

function Found({ in: { before, match, after } }: { in: Excerpt }) {
  const styles = useStyles();
  return (
    <>
      {before}
      {!!match && <Span style={styles.match}>{match}</Span>}
      {after}
    </>
  );
}

const useStyles = themed((c) => ({
  body: { flex: 1 },
  field: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginHorizontal: side + 2,
    marginBottom: 6,
    paddingLeft: 12,
    paddingRight: 6,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: radius.control,
    backgroundColor: c.soft,
  },
  input: { flex: 1 },
  list: { flex: 1 },
  groups: { gap: 10, paddingHorizontal: side + 2, paddingBottom: 14 },
  heading: { paddingTop: 6, paddingBottom: 4, fontWeight: "500" },
  match: { color: c.accent, fontWeight: "600" },
  empty: { gap: 4, paddingTop: 56, paddingHorizontal: 12 },
  middle: { textAlign: "center" },
}));
