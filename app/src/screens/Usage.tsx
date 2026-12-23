import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, View } from "react-native";
import { tr } from "../../../client/text.js";
import {
  quotaReader,
  usage,
  type Refresh,
  type UsageCard,
} from "../../../client/usage.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  Button,
  Card,
  Fact,
  Icon,
  Meter,
  Page,
  Press,
  radius,
  Spinner,
  store,
  Text,
  themed,
  touch,
} from "../ui";

// One reader for each connection. It outlives the page, which can close
// during a request, and shows the last answer when the page opens again.
function createReader() {
  const reader = quotaReader();
  return { reader, shown: store(reader.view()) };
}
const readers = new WeakMap<object, ReturnType<typeof createReader>>();
function readerOf(connection: object) {
  const current = readers.get(connection) ?? createReader();
  readers.set(connection, current);
  return current;
}

function useQuota() {
  const { api, toast } = useActions();
  const online = useSession((s) => s.online);
  const connection = useSession((s) => s.connection)!;
  const [{ reader, shown }] = useState(() => readerOf(connection));
  const latest = useRef({ online, open: true });
  latest.current.online = online;
  // It stays the same, so that a card is only drawn for its own changes.
  const [refresh] = useState(() => async (target: string) => {
    if (!latest.current.online)
      return toast(tr("Offline. Try again after reconnecting."));
    const path = reader.begin(target);
    if (!path) return;
    shown.set(reader.view());
    const answer = await api(path).catch(() => undefined);
    reader.settle(answer);
    shown.set(reader.view());
    if (!answer && latest.current.open) toast(tr("Refresh failed"));
  });
  useEffect(() => {
    latest.current.open = true;
    if (latest.current.online) void refresh("poll=1");
    return () => void (latest.current.open = false);
  }, []);
  useEffect(() => {
    if (!online) return;
    const timer = setInterval(() => {
      if (AppState.currentState !== "background" && reader.due())
        void refresh("poll=1");
    }, 1000);
    return () => clearInterval(timer);
  }, [online]);
  const view = useSyncExternalStore(shown.subscribe, shown.get, shown.get);
  return { ...view, refresh };
}

/** What the architects and the executor accounts have left. */
export function Usage() {
  const styles = useStyles();
  const { quota, pending, refresh } = useQuota();
  const sections = useSession((s) => usage(s.state, quota, pending));
  const [width, setWidth] = useState(0);
  const half = width >= 2 * 310 + 15 && { width: (width - 15) / 2 };
  return (
    <Page id="usage">
      {sections.map((section) => (
        <View key={section.key} style={styles.section}>
          {!!section.label && (
            <View style={styles.head}>
              <Text kind="heading" style={styles.title}>
                {section.label}
              </Text>
              {section.refresh && (
                <Button
                  id={"refresh-" + section.refresh.target}
                  icon="refresh"
                  label={section.refresh.label}
                  busy={section.refresh.busy}
                  disabled={section.refresh.disabled}
                  onPress={() => refresh(section.refresh!.target)}
                />
              )}
            </View>
          )}
          <View
            style={styles.cards}
            onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          >
            {section.cards.map((card) => (
              <View key={card.key} style={half || styles.full}>
                <QuotaCard
                  card={card}
                  plain={section.key === "accounts"}
                  refresh={refresh}
                />
              </View>
            ))}
          </View>
        </View>
      ))}
    </Page>
  );
}

const QuotaCard = memo(function QuotaCard(props: {
  card: UsageCard;
  /** An amount without a limit is a fact here, not an unknown share. */
  plain: boolean;
  refresh: (target: string) => void;
}) {
  const styles = useStyles();
  const { card, plain } = props;
  return (
    <Card id={card.key} soft>
      <View style={styles.name}>
        {!!card.agent && <AgentMark agent={card.agent} />}
        <Text kind="heading" style={styles.title}>
          {card.title}
        </Text>
        <RefreshButton
          title={card.title}
          refresh={card.refresh}
          onPress={props.refresh}
        />
      </View>
      {card.notes.map((note) => (
        <Text key={note} kind="small">
          {note}
        </Text>
      ))}
      <View>
        {card.meters.map((meter) => (
          <View key={meter.key}>
            {plain && meter.ratio === null ? (
              <Fact label={meter.label}>{meter.text}</Fact>
            ) : (
              <View style={styles.meter}>
                <Meter {...meter} value={meter.text} />
              </View>
            )}
            {meter.details.map((line) => (
              <Fact key={line.key} label={line.label ?? ""}>
                {line.text}
              </Fact>
            ))}
          </View>
        ))}
        {card.lines.map((line) => (
          <Fact key={line.key} label={line.label ?? ""}>
            {[line.text, line.detail].filter(Boolean).join(" · ")}
          </Fact>
        ))}
      </View>
    </Card>
  );
});

// Also says how old the numbers are, so it is as quiet as a note.
function RefreshButton(props: {
  title: string;
  refresh: Refresh;
  onPress: (target: string) => void;
}) {
  const styles = useStyles();
  const { target, label, busy, disabled } = props.refresh;
  return (
    <Press
      id={"refresh-" + target}
      accessibilityRole="button"
      accessibilityLabel={props.title + " · " + label}
      aria-busy={busy}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={() => props.onPress(target)}
      style={styles.refresh}
    >
      {busy ? (
        <Spinner tone="muted" />
      ) : (
        <Icon name="refresh" size={14} tone="muted" />
      )}
      <Text kind="small">{label}</Text>
    </Press>
  );
}

const useStyles = themed((c) => ({
  section: { gap: 12 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  title: { flex: 1 },
  cards: { flexDirection: "row", flexWrap: "wrap", gap: 15 },
  full: { width: "100%" },
  name: { flexDirection: "row", alignItems: "center", gap: 8 },
  // The target reaches into the padding of the card.
  refresh: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginVertical: -10,
    marginRight: -8,
    paddingHorizontal: 8,
    borderRadius: radius.control,
  },
  meter: { paddingVertical: 7 },
}));
