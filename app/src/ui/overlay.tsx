import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  Keyboard,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type ViewInstance,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tr } from "../../../client/text.js";
import { useBack } from "./back";
import { Button, IconButton } from "./Button";
import { useBottom } from "./insets";
import { move } from "./motion";
import { dialog, touched, useSurface, veil } from "./platform";
import { column, docked, radius, side } from "./sizes";
import { store } from "./store";
import { Text } from "./Text";
import { themed } from "./theme";

type Layer = {
  id: string;
  title: string;
  onClose: () => void;
  /** A small question in the middle instead of a sheet. */
  question?: boolean;
  footer?: ReactNode;
  children?: ReactNode;
  steady?: boolean;
  /** Its owner is gone. It only finishes its animation. */
  leaving?: boolean;
};

const layers = store<Layer[]>([]);
const messages = store<{ text: string; above: boolean } | undefined>(undefined);

function put(layer: Layer) {
  const list = layers.get();
  if (list.some((l) => l.id === layer.id))
    layers.set(list.map((l) => (l.id === layer.id ? layer : l)));
  else {
    // Before the content mounts, so that a field in it can take the focus.
    Keyboard.dismiss();
    layers.set([...list, layer]);
  }
}
function leave(id: string) {
  // At once, so that what appears instead can take the focus.
  Keyboard.dismiss();
  layers.set(
    layers.get().map((l) => (l.id === id ? { ...l, leaving: true } : l)),
  );
}
const remove = (id: string) =>
  layers.set(layers.get().filter((l) => l.id !== id));

/**
 * A sheet from the lower edge, or a dialog on a wide screen. It is open while
 * it is mounted and shows above everything, wherever it is mounted:
 * `{open && <Sheet title="…" onClose={() => setOpen(false)}>…</Sheet>}`.
 * The close button, a swipe down, a press outside and the back action call
 * `onClose`. The content scrolls and `footer` stays below it.
 */
export function Sheet(props: {
  title: string;
  onClose: () => void;
  footer?: ReactNode;
  children?: ReactNode;
  /**
   * Hold the first visible child in place while those above it change. On
   * the web the browser does this by itself.
   */
  steady?: boolean;
}) {
  const id = useId();
  useLayoutEffect(() => put({ id, ...props }));
  useLayoutEffect(() => () => leave(id), [id]);
  return null;
}

let questions = 0;
/** Ask before an action. Resolves to false for everything but the action. */
export function confirm(question: {
  title: string;
  text?: string;
  /** Names what happens, for example "Cancel run". */
  action: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const id = "question-" + questions++;
    const answer = (value: boolean) => {
      leave(id);
      resolve(value);
    };
    put({
      id,
      title: question.title,
      question: true,
      onClose: () => answer(false),
      children: !!question.text && <Text tone="mid">{question.text}</Text>,
      footer: (
        <>
          <Button
            id="dismiss"
            kind="quiet"
            label={tr("Cancel")}
            onPress={() => answer(false)}
          />
          <Button
            id="confirm"
            kind={question.danger ? "danger" : "primary"}
            label={question.action}
            onPress={() => answer(true)}
          />
        </>
      ),
    });
  });
}

/**
 * A short message that disappears by itself. A newer one replaces it. It
 * keeps clear of the composer, or of the fields of an open sheet.
 */
export const toast = (text: string) => messages.set({ text, above: covered() });

/** Take back every question and message, for example after signing out. */
export function withdraw() {
  for (const layer of layers.get())
    if (layer.question && !layer.leaving) layer.onClose();
  messages.set(undefined);
}

/** True while something covers the screen, for example to pause read receipts. */
export const useCovered = () =>
  useSyncExternalStore(layers.subscribe, covered, covered);
const covered = () => layers.get().some((l) => !l.leaving);

/** Draws the screens and everything above them. Mount it once. */
export function Overlays({ children }: { children: ReactNode }) {
  const list = useSyncExternalStore(layers.subscribe, layers.get, layers.get);
  const hidden = list.some((l) => !l.leaving);
  return (
    <View style={StyleSheet.absoluteFill}>
      <View style={styles.fill} {...useSurface(hidden)}>
        {children}
      </View>
      {list.map((layer, i) => (
        <LayerView
          key={layer.id}
          layer={layer}
          hidden={list.slice(i + 1).some((l) => !l.leaving)}
        />
      ))}
      <Toast />
    </View>
  );
}

const LayerView = memo(function LayerView(props: {
  layer: Layer;
  hidden: boolean;
}) {
  const { layer } = props;
  const { question, leaving } = layer;
  const themedStyles = useStyles();
  const insets = useSafeAreaInsets();
  const bottom = useBottom();
  const window = useWindowDimensions();
  const centered = question || window.width > docked.left;
  const heading = useRef<ViewInstance>(null);
  // Distance from the open position. The height is unknown until layout.
  const y = useRef(new Animated.Value(0)).current;
  const [height, setHeight] = useState(0);
  const reported = useRef(0);
  const [content, setContent] = useState(0);
  const [room, setRoom] = useState(0);
  const latest = useRef({ layer, height });
  latest.current = { layer, height };
  useBack(!leaving, () => latest.current.layer.onClose());

  useEffect(() => {
    // It can be closed before it was laid out.
    if (!height || leaving) return;
    move(y, 0, "enter");
    // Moves a screen reader into the sheet.
    if (heading.current)
      AccessibilityInfo.sendAccessibilityEvent?.(heading.current, "focus");
  }, [!height]);
  useEffect(() => {
    if (!leaving) return;
    move(y, height, "leave", () => remove(layer.id));
  }, [leaving, !height]);

  const pan = useMemo(() => {
    const settle = (dy: number, vy: number) => {
      const { layer, height } = latest.current;
      if (dy > Math.min(110, height / 3) || (vy > 0.6 && dy > 12))
        layer.onClose();
      // The owner may keep it open, and unmounting it takes a moment.
      setTimeout(() => {
        if (layers.get().some((l) => l.id === layer.id && !l.leaving))
          move(y, 0, "settle");
      }, 40);
    };
    return PanResponder.create({
      onMoveShouldSetPanResponder: (event, { dx, dy }) =>
        dy > 8 && dy > Math.abs(dx) * 1.5 && touched(event),
      onPanResponderMove: (_, { dy }) => y.setValue(Math.max(0, dy)),
      onPanResponderRelease: (_, { dy, vy }) => settle(dy, vy),
      onPanResponderTerminate: () => settle(0, 0),
    });
  }, [y]);
  // A scrolling content keeps the gesture. Then only the heading drags.
  const scrolls = content > room + 1;
  const range = Math.max(1, height);
  const shown = y.interpolate({
    inputRange: [0, range],
    outputRange: [1, 0],
    extrapolate: "clamp",
  });
  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents={leaving ? "none" : "box-none"}
      {...useSurface(props.hidden || !!leaving, true)}
    >
      <Animated.View
        style={[themedStyles.veil, { opacity: height ? shown : 0 }]}
      >
        <Pressable
          {...veil}
          style={styles.fill}
          accessibilityRole="button"
          accessibilityLabel={tr("Close")}
          onPress={() => layer.onClose()}
        />
      </Animated.View>
      <View
        pointerEvents="box-none"
        style={[
          styles.place,
          centered ? styles.middle : styles.lower,
          {
            paddingTop: Math.max(insets.top + 10, window.height * 0.06),
            paddingLeft: centered ? side : insets.left,
            paddingRight: centered ? side : insets.right,
            paddingBottom: centered ? bottom + side : 0,
          },
        ]}
      >
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole={question ? "alert" : undefined}
          onAccessibilityEscape={layer.onClose}
          {...dialog(layer.title)}
          onLayout={({ nativeEvent }) => {
            const next = nativeEvent.layout.height;
            // A browser can give a second report to the handler of the first
            // one. Setting the value again would stop the sheet on its way.
            if (!reported.current) y.setValue(next);
            reported.current = next;
            setHeight(next);
          }}
          {...(!centered && !scrolls && pan.panHandlers)}
          style={[
            themedStyles.sheet,
            centered ? themedStyles.dialog : themedStyles.drawer,
            question && styles.question,
            !centered && { paddingBottom: bottom },
            { opacity: height ? (centered ? shown : 1) : 0 },
            {
              transform: [
                {
                  translateY: centered
                    ? y.interpolate({
                        inputRange: [0, range],
                        outputRange: [0, 14],
                      })
                    : y,
                },
              ],
            },
          ]}
        >
          <View
            ref={heading}
            {...(!centered && scrolls && pan.panHandlers)}
            style={[styles.head, question && styles.asked]}
          >
            {!centered && <View style={themedStyles.grabber} />}
            <Text
              kind={question ? "heading" : "title"}
              lines={question ? undefined : 2}
              style={styles.title}
            >
              {layer.title}
            </Text>
            {!question && (
              <IconButton
                id="close"
                label={tr("Close")}
                icon="close"
                onPress={layer.onClose}
              />
            )}
          </View>
          {!!layer.children && (
            <ScrollView
              style={styles.scroll}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
              scrollEnabled={scrolls}
              maintainVisibleContentPosition={
                layer.steady ? { minIndexForVisible: 0 } : undefined
              }
              onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
              onContentSizeChange={(_, height) => setContent(height)}
            >
              {layer.children}
            </ScrollView>
          )}
          {!!layer.footer && (
            <View style={[styles.footer, scrolls && themedStyles.lined]}>
              {layer.footer}
            </View>
          )}
        </Animated.View>
      </View>
    </View>
  );
});

function Toast() {
  const themedStyles = useStyles();
  const { top } = useSafeAreaInsets();
  const bottom = useBottom();
  const message = useSyncExternalStore(
    messages.subscribe,
    messages.get,
    messages.get,
  );
  const [shown, setShown] = useState(message);
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!message) return move(at, 0, "leave", () => setShown(undefined));
    setShown(message);
    move(at, 1, "enter");
    AccessibilityInfo.announceForAccessibility(message.text);
    const timer = setTimeout(() => messages.set(undefined), 5000);
    return () => clearTimeout(timer);
  }, [message, at]);
  if (!shown) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.message,
        shown.above ? { top: top + 10 } : { bottom: bottom + 128 },
      ]}
    >
      <Animated.View
        style={{
          opacity: at,
          transform: [
            {
              translateY: at.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
          ],
        }}
      >
        <Pressable
          accessibilityLiveRegion="polite"
          onPress={() => messages.set(undefined)}
          style={themedStyles.toast}
        >
          <Text tone="bg">{(message ?? shown).text}</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  place: { ...StyleSheet.absoluteFill, alignItems: "center" },
  lower: { justifyContent: "flex-end" },
  middle: { justifyContent: "center" },
  question: { maxWidth: 380 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: side + 2,
    paddingRight: 8,
    paddingTop: 15,
    paddingBottom: 4,
  },
  asked: { paddingRight: side + 2, paddingBottom: 6 },
  title: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12, paddingHorizontal: side + 2, paddingBottom: 18 },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: side + 2,
    paddingTop: 6,
    paddingBottom: 16,
  },
  message: {
    position: "absolute",
    left: side,
    right: side,
    alignItems: "center",
  },
});
const useStyles = themed((c) => ({
  veil: { ...StyleSheet.absoluteFill, backgroundColor: c.veil },
  sheet: {
    width: "100%",
    maxHeight: "100%",
    backgroundColor: c.sheet,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
  drawer: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
  },
  dialog: {
    maxWidth: column.dialog,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 18,
  },
  lined: { paddingTop: 12, borderTopWidth: 1, borderTopColor: c.line },
  grabber: {
    position: "absolute",
    top: 7,
    left: "50%",
    width: 34,
    height: 4,
    marginLeft: -17,
    borderRadius: 2,
    backgroundColor: c.edge,
  },
  toast: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 12,
    backgroundColor: c.ink,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
}));
