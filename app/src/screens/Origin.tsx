import type { ReactNode } from "react";
import { View } from "react-native";
import { tr } from "../../../client/text.js";
import type { Identity } from "../../../client/appearance.js";
import type { Place } from "../../../client/transcript.js";
import { useActions } from "../session";
import { CompactButton, SubjectMark, Text, themed } from "../ui";

/** The first line of a sheet: whose it is, and the way to its conversation. */
export function Origin(props: {
  id?: string;
  /** Omit it while the conversation is on the screen anyway. */
  open?: Place;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { peek } = useActions();
  const place = props.open;
  return (
    <View style={styles.line}>
      <View testID={props.id} style={styles.text}>
        {props.children}
      </View>
      {place && (
        <View style={styles.link}>
          <CompactButton
            id="open-conversation"
            kind="quiet"
            icon="link"
            label={tr("Open conversation")}
            onPress={() => peek(place.id, place.entry, place.visit)}
          />
        </View>
      )}
    </View>
  );
}

/** The target of a restore or deletion. Never elide the directory. */
export function ConversationTarget({
  mark,
  title,
  directory,
}: {
  mark?: Identity;
  title: string;
  directory: string;
}) {
  const styles = useStyles();
  return (
    <View testID="conversation-target" style={styles.target}>
      {mark && <SubjectMark mark={mark} size={40} />}
      <View style={styles.words}>
        <Text kind="heading">{title}</Text>
        {!!directory && (
          <Text kind="small" selectable>
            {directory}
          </Text>
        )}
      </View>
    </View>
  );
}

const useStyles = themed(() => ({
  target: { flexDirection: "row", alignItems: "center", gap: 12 },
  words: { flex: 1, minWidth: 0, gap: 3 },
  // A large font moves the link below the text.
  line: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  text: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 150,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  // Its text, not the edge of the button, ends with the content.
  link: { marginVertical: -10, marginRight: -11 },
}));
