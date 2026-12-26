import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ScrollView, View, type ScrollViewInstance } from "react-native";
import { Button } from "./Button";
import { Icon, type IconId } from "./Icon";
import { useBottom } from "./insets";
import { scrollOffset } from "./platform";
import { column, side } from "./sizes";
import { Text } from "./Text";
import { themed } from "./theme";

/** Whether a page shows again after another one. It then scrolls back. */
export const Resumed = createContext(false);
const places = new Map<string | undefined, number>();

/** The scrolling content of a screen in one centered column. */
export function Page(props: {
  id?: string;
  /** Of the column, if it is not as wide as that of most pages. */
  width?: number;
  /** A separate footer already covers the bottom inset. */
  hasFooter?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const bottom = useBottom();
  const { id } = props;
  const list = useRef<ScrollViewInstance>(null);
  const resumed = useContext(Resumed);
  // Where to go once the content is high enough.
  const [goal] = useState(() => ({ y: (resumed && places.get(id)) || 0 }));
  const last = useRef(0);
  useLayoutEffect(() => {
    const view = list.current!;
    return () => {
      // Save while the view is still attached. A throttled event can arrive
      // after the next visit and must not overwrite that visit's position.
      places.set(id, scrollOffset(view) ?? last.current);
    };
  }, [id]);
  const height = useRef(0);
  // The content can be shorter now, or still wait for an answer.
  function resume(content: number) {
    if (!goal.y) return;
    list.current?.scrollTo({ y: goal.y, animated: false });
    if (content >= goal.y + height.current) goal.y = 0;
  }
  return (
    <ScrollView
      ref={list}
      testID={id}
      scrollEventThrottle={64}
      onScroll={({ nativeEvent }) =>
        (last.current = nativeEvent.contentOffset.y)
      }
      onScrollBeginDrag={() => (goal.y = 0)}
      onLayout={(event) => (height.current = event.nativeEvent.layout.height)}
      onContentSizeChange={(_, content) => resume(content)}
      style={styles.scroll}
      contentContainerStyle={[
        styles.page,
        !!props.width && { maxWidth: props.width + 2 * side },
        { paddingBottom: props.hasFooter ? 16 : bottom + 36 },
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
