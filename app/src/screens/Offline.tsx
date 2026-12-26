import { useEffect, useState } from "react";
import { View, useWindowDimensions } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Icon, radius, side, Text, themed, useKeyboard } from "../ui";

/** Keep a short socket repair from displacing the conversation. The
 * header reports even those losses, and the transport always retries. */
export function Offline() {
  const online = useSession((s) => s.online);
  return online ? null : <Reconnect />;
}

function Reconnect() {
  const { reconnect } = useActions();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const styles = useStyles();
  const { height, width, fontScale } = useWindowDimensions();
  const compact = useKeyboard() || height < 580 || fontScale > 1.35;
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), 1200);
    return () => clearTimeout(timer);
  }, []);
  if (!ready) return null;
  return (
    <View
      testID="offline-banner"
      style={[styles.banner, compact && styles.tight]}
    >
      {width >= 365 && !compact && (
        <View style={styles.symbol}>
          <Icon name="disconnected" tone="amber" size={21} />
        </View>
      )}
      <View style={styles.words} accessibilityLiveRegion="polite">
        <Text kind="label">
          {compact ? tr("Reconnecting…") : tr("Connection interrupted")}
        </Text>
        {!compact && (
          <Text kind="small">
            {tr("Retrying automatically. Work may still be running.")}
          </Text>
        )}
      </View>
      <Button
        id="reconnect"
        label={tr("Reconnect")}
        busy={busy}
        kind="contrast"
        onPress={async () => {
          setBusy(true);
          try {
            await reconnect();
          } finally {
            setBusy(false);
          }
        }}
      />
    </View>
  );
}

const useStyles = themed((c) => ({
  banner: {
    backgroundColor: c.paper,
    borderRadius: radius.card,
    marginHorizontal: side,
    marginBottom: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  tight: { paddingVertical: 4, paddingRight: 4, marginBottom: 4 },
  words: { flex: 1, gap: 3 },
  symbol: {
    alignItems: "center",
    justifyContent: "center",
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    backgroundColor: c.caution,
  },
}));
