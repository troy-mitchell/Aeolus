import type { ReactNode } from "react";
import { View } from "react-native";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Dot,
  Glass,
  Icon,
  Page,
  Press,
  radius,
  side,
  Text,
  themed,
  useBottom,
  useKeyboard,
  usePanels,
} from "../ui";

/** On a phone the return control takes the place of the conversation dock.
 * Give the last scrollable row enough clearance to stay fully tappable. */
export function SidePage({
  children,
  ...props
}: {
  id: string;
  width?: number;
  children: ReactNode;
}) {
  const { phone } = usePanels();
  const compact = useKeyboard();
  const bottom = useBottom();
  const styles = useStyles();
  const { back } = useActions();

  return (
    <>
      <Page {...props} hasFooter={phone}>
        {children}
      </Page>
      {phone && (
        <View
          pointerEvents="box-none"
          style={[
            styles.foot,
            { paddingBottom: Math.max(compact ? 4 : 14, bottom) },
          ]}
        >
          <Glass>
            <Press
              id="back"
              accessibilityRole="button"
              accessibilityLabel={tr("Back")}
              tip={tr("Back")}
              onPress={back}
              style={[styles.back, compact && styles.compact]}
            >
              <Icon name="back" size={22} />
            </Press>
          </Glass>
          <WorkspaceStatus phone />
        </View>
      )}
    </>
  );
}

/** The connection stays visible on a secondary page even with no subtitle. */
export function WorkspaceStatus({ phone = false }: { phone?: boolean }) {
  const styles = useStyles();
  const online = useSession((s) => s.online);
  const secondary = useSession((s) => s.page !== "chat");
  const host = useSession((s) => s.connection?.host);
  return (
    <View style={[styles.connection, phone ? styles.phone : styles.panel]}>
      <Dot tone={online ? "green" : "red"} />
      <Text
        testID={secondary ? "status" : undefined}
        kind="small"
        tone={online ? "mid" : "red"}
        accessibilityLiveRegion="polite"
        lines={1}
      >
        {online ? tr("Connected") : tr("Offline")}
      </Text>
      {!!host && (
        <Text kind="small" style={styles.host} lines={1}>
          {phone ? "· " : ""}
          {host}
        </Text>
      )}
    </View>
  );
}

const useStyles = themed(() => ({
  foot: {
    paddingHorizontal: side,
    gap: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
  },
  back: {
    width: 58,
    minHeight: 58,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
  },
  compact: { width: 44, minHeight: 44 },
  connection: { flexDirection: "row", alignItems: "center", gap: 6 },
  panel: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    justifyContent: "space-between",
  },
  phone: { flex: 1, justifyContent: "center", marginRight: 68 },
  host: { flexShrink: 1, minWidth: 0, fontSize: 11.5 },
}));
