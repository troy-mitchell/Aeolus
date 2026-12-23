import type { ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { Button } from "./Button";
import { Icon, type IconId } from "./Icon";
import { useBottom } from "./insets";
import { column, side } from "./sizes";
import { Text } from "./Text";
import { themed } from "./theme";

/** The scrolling content of a screen in one centered column. */
export function Page(props: {
  id?: string;
  /** Of the column, if it is not as wide as that of most pages. */
  width?: number;
  children: ReactNode;
}) {
  const styles = useStyles();
  const bottom = useBottom();
  return (
    <ScrollView
      testID={props.id}
      style={styles.scroll}
      contentContainerStyle={[
        styles.page,
        !!props.width && { maxWidth: props.width + 2 * side },
        { paddingBottom: bottom + 36 },
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {props.children}
    </ScrollView>
  );
}

/** What a list shows without rows. */
export function Empty(props: {
  icon?: IconId;
  title: string;
  detail?: string;
  action?: { label: string; icon?: IconId; onPress: () => void };
}) {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      {props.icon && <Icon name={props.icon} size={30} tone="muted" />}
      <Text kind="heading" style={styles.center}>
        {props.title}
      </Text>
      {!!props.detail && (
        <Text tone="muted" style={styles.center}>
          {props.detail}
        </Text>
      )}
      {props.action && (
        <View style={styles.action}>
          <Button {...props.action} />
        </View>
      )}
    </View>
  );
}

const useStyles = themed(() => ({
  scroll: { flex: 1 },
  page: {
    flexGrow: 1,
    width: "100%",
    maxWidth: column.page + 2 * side,
    alignSelf: "center",
    gap: 18,
    paddingHorizontal: side,
    paddingTop: 14,
  },
  empty: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    padding: 28,
  },
  center: { textAlign: "center" },
  action: { marginTop: 10 },
}));
