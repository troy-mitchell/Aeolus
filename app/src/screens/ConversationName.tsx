import { View } from "react-native";
import { header } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession, type Page } from "../session";
import { bar, Icon, Press, radius, Text, themed, useTip } from "../ui";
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
}) {
  const styles = useStyles();
  const { page, subject, prefix = "" } = props;
  const { show } = useActions();
  const online = useSession((s) => s.online);
  const { title, hint, crumb, configurable } = useSession((s) =>
    header(s.state, page, subject),
  );
  const status = online ? tr("Connected") : tr("Offline");
  return (
    <View {...useTip(hint)} style={styles.name}>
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
          kind="title"
          lines={1}
          maxFontSizeMultiplier={1.6}
          style={styles.title}
        >
          {title}
        </Text>
        {configurable && <Icon name="down" size={14} tone="muted" />}
      </View>
      <Text
        testID={prefix + "status"}
        kind="small"
        tone={online ? "muted" : "red"}
        lines={1}
        maxFontSizeMultiplier={1.6}
        accessibilityLiveRegion="polite"
        style={styles.status}
      >
        {online ? (crumb ?? status) : status}
      </Text>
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
  title: { flexShrink: 1, fontSize: 16, lineHeight: 21 },
  status: { pointerEvents: "none" },
}));
