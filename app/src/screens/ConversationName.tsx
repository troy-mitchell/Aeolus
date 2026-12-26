import { View } from "react-native";
import { header } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession, type Page } from "../session";
import {
  bar,
  Dot,
  Icon,
  Press,
  radius,
  Text,
  themed,
  usePanels,
  useTip,
} from "../ui";
import { spoken } from "../ui/platform";

/**
 * The name of a place with its directory, or what the connection is up to. A
 * press opens the settings of a conversation. `prefix` keeps the test IDs of
 * a floating one apart from those of the header.
 */
export function ConversationName(props: {
  page: Page;
  subject: string;
  prefix?: string;
  dock?: boolean;
  compact?: boolean;
}) {
  const styles = useStyles();
  const { page, subject, prefix = "" } = props;
  const panels = usePanels();
  const { show } = useActions();
  const online = useSession((s) => s.online);
  const { title, hint, crumb, configurable, working, peers } = useSession((s) =>
    header(s.state, page, subject),
  );
  const status = online ? tr("Connected") : tr("Offline");
  const project = page === "chat" && subject !== "main";
  const footer =
    !prefix && (panels.right.shown || (panels.phone && page !== "chat"));
  const subtitle = footer
    ? crumb
    : online
      ? props.dock && peers
        ? peers
        : (crumb ?? status)
      : status;
  return (
    <View
      {...useTip(hint)}
      style={[styles.name, props.compact && styles.compact]}
    >
      {configurable && (
        <Press
          id={prefix + "conversation"}
          tip={tr("Conversation settings")}
          accessibilityRole="button"
          accessibilityLabel={tr("Conversation settings")}
          onPress={() => show("ConversationSettings", { subject })}
          style={styles.button}
        />
      )}
      <View pointerEvents="none" style={styles.line}>
        <Text
          testID={prefix + "title"}
          // Another place can open while the focus is nowhere. What floats has
          // the focus and says its name with that.
          {...(!prefix && spoken)}
          kind={project ? "title" : "hero"}
          lines={1}
          maxFontSizeMultiplier={1.6}
          adjustsFontSizeToFit={props.compact}
          style={[
            styles.title,
            props.compact || (project && (prefix || panels.phone))
              ? styles.smallTitle
              : undefined,
          ]}
        >
          {title}
        </Text>
        {configurable && <Icon name="down" size={14} tone="muted" />}
      </View>
      {!!subtitle && (
        <View style={styles.subline}>
          <Dot tone={online ? (working ? "live" : "green") : "red"} />
          <Text
            adjustsFontSizeToFit={props.compact}
            testID={footer ? undefined : prefix + "status"}
            kind="small"
            tone={online || footer ? "mid" : "red"}
            lines={1}
            maxFontSizeMultiplier={1.6}
            accessibilityLiveRegion="polite"
            style={styles.status}
          >
            {subtitle}
          </Text>
        </View>
      )}
    </View>
  );
}

const useStyles = themed(() => ({
  name: {
    minHeight: bar,
    maxWidth: "100%",
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  // Below the text, so that a message about the connection stays one.
  button: {
    position: "absolute",
    top: 4,
    bottom: 4,
    left: 0,
    right: 0,
    borderRadius: radius.control,
  },
  line: { flexDirection: "row", alignItems: "center", gap: 5 },
  title: { flexShrink: 1 },
  compact: { paddingHorizontal: 2 },
  smallTitle: { fontSize: 20, lineHeight: 24 },
  subline: { flexDirection: "row", alignItems: "center", gap: 6 },
  status: { flexShrink: 1, pointerEvents: "none" },
}));
