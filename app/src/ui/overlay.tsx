import {
  createContext,
  createRef,
  memo,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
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
import { Icon } from "./Icon";
import { useBottom } from "./insets";
import { move } from "./motion";
import {
  dialog,
  rowKeys,
  sheetFrame,
  touched,
  useSolidControls,
  useSurface,
  veil,
  veilFilter,
} from "./platform";
import { Press } from "./Press";
import { bar, column, docked, radius, side, touch } from "./sizes";
import { store } from "./store";
import { Text } from "./Text";
import { themed } from "./theme";

type Look = {
  title: string;
  /** A search field can replace the visible title. Keep the dialog label. */
  heading?: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  children?: ReactNode;
  /**
   * Hold the first visible child in place while those above it change. On
   * the web the browser does this by itself.
   */
  steady?: boolean;
  /** Rows to choose from. On a wide window they open below MenuPlace. */
  menu?: boolean;
  /** One height whatever it shows. The content fills it and scrolls itself. */
  fixed?: boolean;
  /** On a wide window it is as wide as a page, for two columns. */
  wide?: boolean;
  /**
   * A whole screen above the one it was opened from. On a wide window it
   * stands at the right edge below the header, so the screen beside it stays
   * readable. It has one height, and what is in it scrolls itself and keeps
   * clear of the lower edge.
   */
  float?: {
    /** In place of the title, which then only names the dialog. */
    heading: ReactNode;
    /**
     * Asked as it goes. Once this settles, the screen behind shows the same,
     * and the sheet only fades. Undefined lets it close as usual.
     */
    yields?: () => Promise<void> | undefined;
  };
};
type Layer = Look & {
  id: string;
  /** A confirmation centers its title and names both outcomes. */
  question?: boolean;
  danger?: boolean;
  /** Its owner is gone. It only finishes its animation. */
  leaving?: boolean;
  /** What a floating sheet waits for before it fades in place. */
  yielded?: Promise<void>;
};

/** A menu keeps this distance from the edges of the window. */
const margin = 8;
/**
 * What is open above one drawing of the app. Android can draw the app anew in
 * the same process, for example for another text size, and begin with that
 * before the former drawing ends. The sheets of that one belong to a session
 * that is over, so each drawing has a list of its own.
 */
const drawing = () =>
  Object.assign(store<Layer[]>([]), {
    corner: store<Corner | undefined>(undefined),
  });
type Layers = ReturnType<typeof drawing>;
/** The newest one, for a question that no component asks. */
let latest = drawing();
const Above = createContext(latest);
/** What a toast offers beside its text, for example "Undo". */
type Offer = {
  label: string;
  run: () => void;
  /** Withdraw an action that no longer applies, even on another device. */
  watch?: (withdraw: () => void) => () => void;
};
type Message = { text: string; path?: string; offer?: Offer };
const messages = store<Message | undefined>(undefined);
function dismiss(message: Message) {
  if (messages.get() !== message) return false;
  messages.set(undefined);
  return true;
}
/** Where the content of the floating sheet begins. */
type Corner = { top: number; left: number };
/** The layer that something is in. Undefined on the screen. */
const Within = createContext<string | undefined>(undefined);

function put(layers: Layers, layer: Layer) {
  const list = layers.get();
  if (list.some((l) => l.id === layer.id))
    layers.set(list.map((l) => (l.id === layer.id ? layer : l)));
  else {
    // Before the content mounts, so that a field in it can take the focus.
    Keyboard.dismiss();
    layers.set([...list, layer]);
  }
}
function leave(layers: Layers, id: string) {
  const yielded = layers
    .get()
    .find((l) => l.id === id)
    ?.float?.yields?.();
  // At once, so that what appears instead can take the focus. The same field
  // on the screen behind keeps the keyboard.
  if (!yielded) Keyboard.dismiss();
  layers.set(
    layers
      .get()
      .map((l) => (l.id === id ? { ...l, leaving: true, yielded } : l)),
  );
}
const remove = (layers: Layers, id: string) =>
  layers.set(layers.get().filter((l) => l.id !== id));

/**
 * A sheet from the lower edge, or a dialog on a wide screen. It is open while
 * it is mounted and shows above everything, wherever it is mounted:
 * `{open && <Sheet title="…" onClose={() => setOpen(false)}>…</Sheet>}`.
 * The close button, a swipe down, a press outside and the back action call
 * `onClose`. The content scrolls and `footer` stays below it.
 */
export function Sheet(props: Look) {
  const id = useId();
  const layers = useContext(Above);
  useLayoutEffect(() => put(layers, { id, ...props }));
  useLayoutEffect(() => () => leave(layers, id), [layers, id]);
  return null;
}

const place = createRef<ViewInstance>();
/** Goes around the button that opens the `menu` of the screen. */
export const MenuPlace = ({ children }: { children: ReactNode }) => (
  <View ref={place} collapsable={false}>
    {children}
  </View>
);

let questions = 0;
/** Ask before an action. Resolves to false for everything but the action. */
export function confirm(question: {
  title: string;
  text?: string;
  /** Names what happens, for example "Stop task". */
  action: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    const id = "question-" + questions++;
    const layers = latest;
    const answer = (value: boolean) => {
      leave(layers, id);
      resolve(value);
    };
    put(layers, {
      id,
      title: question.title,
      question: true,
      danger: question.danger,
      onClose: () => answer(false),
      children: !!question.text && (
        <Text tone="mid" style={styles.center}>
          {question.text}
        </Text>
      ),
      footer: <Answers {...question} onAnswer={answer} />,
    });
  });
}

/**
 * The footer of a question: back or go on. On a phone both share the width,
 * so that a thumb reaches either.
 */
export function Answers(props: {
  action: string;
  danger?: boolean;
  disabled?: boolean;
  busy?: boolean;
  onAnswer: (value: boolean) => void;
}) {
  const { onAnswer } = props;
  const wide = useWide();
  return (
    <>
      <View style={!wide && styles.half}>
        <Button
          id="dismiss"
          large={!wide}
          kind={wide ? "quiet" : "default"}
          label={tr("Back")}
          onPress={() => onAnswer(false)}
        />
      </View>
      <View style={!wide && styles.half}>
        <Button
          id="confirm"
          large={!wide}
          kind={props.danger ? "danger" : "primary"}
          label={props.action}
          disabled={props.disabled}
          busy={props.busy}
          onPress={() => onAnswer(true)}
        />
      </View>
    </>
  );
}

/**
 * A short message that disappears by itself. A newer one replaces it. It
 * keeps clear of the composer, of the fields of an open sheet and of the
 * heading and the composer of a floating one. With an `offer` it stays
 * longer. The same must be possible elsewhere.
 */
export const toast = (text: string, offer?: Offer) =>
  messages.set({ text, offer });

/** Retire a failed send's notice as soon as its retry lands. A concurrent
 * reply, a toast about a different action or a copy confirmation stays. */
export function commandNotice(path: string, note?: string) {
  if (note) messages.set({ text: note, path });
  else if (messages.get()?.path === path) messages.set(undefined);
}

/** Take back every question and message, for example after signing out. */
export function withdraw() {
  for (const layer of latest.get())
    if (layer.question && !layer.leaving) layer.onClose();
  messages.set(undefined);
}

/** A sheet publishes its children in a layout effect, after its owner renders. */
export function useInSheet() {
  return useContext(Within) !== undefined;
}

/**
 * True while something covers the screen or the sheet that asks, for example
 * to pause read receipts. A sheet that closes counts as covered.
 */
export function useCovered() {
  const id = useContext(Within);
  const layers = useContext(Above);
  const covered = () => {
    const list = layers.get();
    if (id === undefined) return list.some((l) => !l.leaving);
    const at = list.findIndex((l) => l.id === id && !l.leaving);
    return at < 0 || list.slice(at + 1).some((l) => !l.leaving);
  };
  return useSyncExternalStore(layers.subscribe, covered, covered);
}

/** Whether a floating sheet is drawn, also while it closes. */
export function useFloating() {
  const layers = useContext(Above);
  const floats = () => layers.get().some((l) => l.float && !l.yielded);
  return useSyncExternalStore(layers.subscribe, floats, floats);
}

/** Draws the screens and everything above them. Mount it once. */
export function Overlays({ children }: { children: ReactNode }) {
  const [layers] = useState(drawing);
  useLayoutEffect(() => {
    latest = layers;
  }, [layers]);
  const list = useSyncExternalStore(layers.subscribe, layers.get, layers.get);
  const hidden = list.some((l) => !l.leaving);
  const wide = useWide();
  return (
    <Above.Provider value={layers}>
      <View style={StyleSheet.absoluteFill}>
        <View style={styles.fill} {...useSurface(hidden)}>
          {children}
        </View>
        {list.map((layer, i) => (
          <Within.Provider key={layer.id} value={layer.id}>
            <LayerView
              layer={layer}
              hidden={list.slice(i + 1).some((l) => !l.leaving)}
              relieves={list
                .slice(0, i)
                .some((l) => !!l.leaving && !(l.menu && wide))}
            />
          </Within.Provider>
        ))}
        <Toast front={list.filter((layer) => !layer.leaving).at(-1)} />
      </View>
    </Above.Provider>
  );
}

const useWide = () => useWindowDimensions().width >= docked.left;
/** How far below its place a floating sheet begins on a narrow window. */
const NEAR = 96;
/** How much of the veil lies beside a floating sheet. */
const PALE = 0.4;

/** Where a menu opens: below its button and aligned with its right edge. */
function useMenuPlace(wanted: boolean, layer: RefObject<ViewInstance | null>) {
  const { width, height } = useWindowDimensions();
  const [found, setFound] = useState<{ top: number; right: number }>();
  useLayoutEffect(() => {
    if (!wanted) return;
    place.current?.measureInWindow((x, y, across, down) =>
      // Android can count from below the status bar, for both the same way.
      layer.current?.measureInWindow((left, top, whole) =>
        setFound({
          top: y + down - top + (bar - touch) / 2,
          right: Math.max(margin, left + whole - x - across),
        }),
      ),
    );
  }, [wanted, width, height]);
  return wanted ? found : undefined;
}

/**
 * Anchor the frame to the bottom of the window. Animate the body inside
 * it when content changes. A native sheet needs room to grow from the
 * start, including when the first measurement is just a spinner.
 */
const LayerView = memo(function LayerView(props: {
  layer: Layer;
  hidden: boolean;
  /** One below it leaves. */
  relieves: boolean;
}) {
  const { layer } = props;
  const layers = useContext(Above);
  const { children, float, footer, leaving, question } = layer;
  const fixed = layer.fixed || !!float;
  const solid = useSolidControls();
  const themedStyles = useStyles();
  const insets = useSafeAreaInsets();
  const lower = useBottom();
  // A composer keeps clear of it by itself.
  const bottom = float ? 0 : lower;
  const window = useWindowDimensions();
  const wide = useWide();
  const menu = !!layer.menu && wide && !!place.current;
  const drawer = !wide;
  const aside = wide && !!float;
  const area = useRef<ViewInstance>(null);
  const heading = useRef<ViewInstance>(null);
  const spot = useMenuPlace(menu, area);
  const [size, setSize] = useState({ area: 0, head: 0, content: 0, foot: 0 });
  // Preserve a view of the workspace behind a fixed search sheet. A short
  // window or an open keyboard gives its height back to the results. A
  // native keyboard can shrink the layout without resizing the window.
  const available = size.area || window.height;
  const above =
    drawer && fixed && !float
      ? Math.max(available * 0.06, Math.min(available * 0.36, available - 514))
      : available * (wide && !question ? 0.08 : 0.06);
  const around = drawer
    ? { left: insets.left, right: insets.right, bottom: 0 }
    : { left: side, right: side, bottom: bottom + side };
  const free = {
    paddingTop: Math.max(insets.top + 10, above),
    paddingLeft: around.left,
    paddingRight: around.right,
    paddingBottom: around.bottom,
    ...(menu && { paddingTop: spot?.top, paddingRight: spot?.right }),
    ...(aside && {
      paddingTop: insets.top + bar,
      paddingLeft: 0,
      paddingRight: 0,
      paddingBottom: 0,
    }),
  };

  const measure = (part: keyof typeof size, height: number) =>
    setSize((old) => (old[part] === height ? old : { ...old, [part]: height }));
  const foot = footer ? size.foot : 0;
  const needed = (menu ? 0 : size.head) + size.content + foot;
  const room =
    size.area -
    (free.paddingTop ?? 0) -
    free.paddingBottom -
    (drawer ? bottom : aside ? 0 : 2);
  const opened = useRef(0);
  const { top: over } = insets;
  // A message of the floating sheet appears below its heading.
  useLayoutEffect(() => {
    if (!float || leaving) return;
    const top = (aside ? over + bar : Math.max(over + 10, above)) + size.head;
    const own = { top, left: aside ? window.width - column.float : 0 };
    layers.corner.set(own);
    return () => {
      if (layers.corner.get() === own) layers.corner.set(undefined);
    };
  }, [layers, !float, leaving, aside, over, above, size.head, window.width]);
  // A part that is added later does not hide the others again.
  const ready =
    !!opened.current ||
    (!!size.area &&
      (menu ? !!spot : !!size.head) &&
      (!footer || !!foot) &&
      (!children || fixed || !!size.content));
  const height = fixed ? room : Math.min(needed, room);
  // A scrolling content keeps the gesture. Then only the heading drags.
  const scrolls = fixed || needed > room + 1;
  if (ready && !opened.current) opened.current = height;
  const frame =
    drawer && !fixed && opened.current && sheetFrame(opened.current, room);
  const grown = frame ? frame - height : 0;

  // Distance from the open position, and of a sheet from its first height. One
  // that floats has its size at once. It is seen in the first frame and comes
  // only a part of the way, since drawing its content can hold up the rest.
  const range = float ? window.height : Math.max(1, height + bottom);
  const y = useRef(
    new Animated.Value(!float ? 0 : aside ? range / 2 : NEAR),
  ).current;
  const lift = useRef(new Animated.Value(0)).current;
  const dim = useRef(new Animated.Value(float ? 0 : 1)).current;
  const now = useRef({ layer, range });
  now.current = { layer, range };
  useBack(!leaving, () => now.current.layer.onClose());
  // Until then it is in its place but not visible, so that a field in it can
  // take the focus without scrolling the page.
  const [shown, setShown] = useState(!!float);
  useLayoutEffect(() => {
    // It can be closed before it was laid out.
    if (!ready || leaving || float) return;
    y.setValue(range);
    setShown(true);
  }, [ready]);
  useEffect(() => {
    if (!shown || leaving) return;
    move(y, 0, menu ? "appear" : "enter");
    move(dim, 1, "appear");
    // Moves a screen reader into the sheet.
    if (heading.current)
      AccessibilityInfo.sendAccessibilityEvent?.(heading.current, "focus");
  }, [shown]);
  // What is behind a floating sheet shows the same by then.
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!leaving) return;
    const done = () => remove(layers, layer.id);
    if (!layer.yielded) move(y, range, menu ? "appear" : "close", done);
    else void layer.yielded.then(() => move(fade, 0, "appear", done));
  }, [leaving]);
  // On first layout and when the keyboard resizes the frame, align the
  // body with its footer at once. Animate content changes in between.
  useLayoutEffect(() => lift.setValue(grown), [frame]);
  useEffect(() => move(lift, grown, "settle"), [lift, grown]);

  const pan = useMemo(() => {
    const settle = (dy: number, vy: number) => {
      const { layer, range } = now.current;
      if (dy > Math.min(110, range / 3) || (vy > 0.6 && dy > 12))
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
  /** From closed to open, which begins `from` this distance. */
  const between = (closed: number, open: number, from = 0) =>
    y.interpolate({
      inputRange: [from, range],
      outputRange: [open, closed],
      extrapolate: "clamp",
    });
  // Two veils that fade at the same time would be darker than one. So what
  // replaces another layer takes over its veil at once. Below a layer that was
  // already open it fades.
  const [covered, setCovered] = useState(false);
  useEffect(() => {
    if (leaving) return;
    const frame = requestAnimationFrame(() => setCovered(props.hidden));
    return () => cancelAnimationFrame(frame);
  }, [leaving, props.hidden]);
  const replaces = useRef(false);
  if (props.relieves) replaces.current = true;
  const veiled = !(leaving && props.hidden && !covered);
  const shade = aside ? PALE : 1;
  const dimmed =
    replaces.current && !leaving ? shade : shown ? between(0, shade) : 0;
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, !!float && { opacity: fade }]}
      pointerEvents={leaving ? "none" : "box-none"}
      {...useSurface(props.hidden || !!leaving, true)}
    >
      {veiled && (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            !menu && themedStyles.veil,
            !menu && !props.hidden && !solid && veilFilter,
            { opacity: Animated.multiply(dimmed, dim) },
          ]}
        >
          <Pressable
            {...veil}
            style={styles.fill}
            accessibilityRole="button"
            accessibilityLabel={tr("Close")}
            onPress={() => layer.onClose()}
          />
        </Animated.View>
      )}
      <View
        ref={area}
        collapsable={false}
        pointerEvents="box-none"
        onLayout={(event) => measure("area", event.nativeEvent.layout.height)}
        style={[
          styles.area,
          question && !drawer && styles.middle,
          drawer && styles.lower,
          (menu || aside) && styles.corner,
          free,
        ]}
      >
        <Animated.View
          testID={float && "float"}
          accessibilityViewIsModal
          accessibilityRole={question ? "alert" : undefined}
          onAccessibilityEscape={layer.onClose}
          pointerEvents={drawer ? "box-none" : "auto"}
          {...dialog(layer.title)}
          {...(layer.menu && rowKeys)}
          {...(drawer && !scrolls && pan.panHandlers)}
          style={[
            styles.frame,
            !drawer && [
              themedStyles.sheet,
              aside ? themedStyles.aside : themedStyles.dialog,
            ],
            aside && {
              maxWidth: column.float + insets.right,
              paddingRight: insets.right,
            },
            layer.wide && !drawer && styles.wide,
            question && wide && styles.question,
            menu && styles.menu,
            fixed && (drawer || aside ? styles.whole : styles.fixed),
            !!frame && { height: frame + bottom },
            {
              opacity: !shown
                ? 0
                : drawer
                  ? 1
                  : between(0, 1, aside ? range / 2 : 0),
            },
            {
              transform: [
                menu
                  ? { scale: between(0.94, 1) }
                  : aside
                    ? { translateX: between(28, 0) }
                    : { translateY: drawer ? y : between(14, 0) },
              ],
            },
          ]}
        >
          <View pointerEvents="box-none" style={styles.slot}>
            <Animated.View
              style={[
                drawer && [themedStyles.sheet, themedStyles.drawer],
                fixed && styles.fill,
                frame ? { maxHeight: room - foot } : styles.shrink,
                { transform: [{ translateY: lift }] },
              ]}
            >
              {!menu && (
                <View
                  ref={heading}
                  onLayout={(event) =>
                    measure("head", event.nativeEvent.layout.height)
                  }
                  {...(drawer && scrolls && pan.panHandlers)}
                  style={[
                    styles.head,
                    question && styles.asked,
                    !!float && [styles.name, drawer && styles.held],
                  ]}
                >
                  {drawer && <View style={themedStyles.grabber} />}
                  {question && available > 500 && (
                    <View
                      style={[
                        themedStyles.emblem,
                        layer.danger && themedStyles.danger,
                      ]}
                    >
                      <Icon
                        name={layer.danger ? "alert" : "question"}
                        tone={layer.danger ? "red" : "accent"}
                        size={26}
                      />
                    </View>
                  )}
                  {float ? (
                    <View style={styles.title}>{float.heading}</View>
                  ) : (
                    (layer.heading ?? (
                      <Text
                        kind="title"
                        lines={question ? undefined : 2}
                        style={question ? styles.center : styles.title}
                      >
                        {layer.title}
                      </Text>
                    ))
                  )}
                  {!question && (
                    <IconButton
                      id="close"
                      kind="default"
                      small
                      label={tr("Close")}
                      icon="close"
                      onPress={layer.onClose}
                    />
                  )}
                </View>
              )}
              {fixed ? (
                <View style={styles.fill}>{children}</View>
              ) : (
                !!children && (
                  <ScrollView
                    style={styles.scroll}
                    contentContainerStyle={
                      menu ? styles.choices : styles.content
                    }
                    keyboardShouldPersistTaps="handled"
                    scrollEnabled={scrolls}
                    maintainVisibleContentPosition={
                      layer.steady ? { minIndexForVisible: 0 } : undefined
                    }
                    onContentSizeChange={(_, height) =>
                      measure("content", height)
                    }
                  >
                    {children}
                  </ScrollView>
                )
              )}
              {drawer && (
                <View
                  pointerEvents="none"
                  style={[themedStyles.below, { height: window.height }]}
                />
              )}
            </Animated.View>
          </View>
          <View
            style={drawer && [themedStyles.sheet, { paddingBottom: bottom }]}
          >
            {!!footer && (
              <View
                onLayout={(event) =>
                  measure("foot", event.nativeEvent.layout.height)
                }
                style={[styles.footer, scrolls && themedStyles.lined]}
              >
                {footer}
              </View>
            )}
          </View>
        </Animated.View>
      </View>
    </Animated.View>
  );
});

/** Follow the front sheet as it opens, resizes or leaves. Moving an
 * existing message must not restart its timer or announce it again. */
function Toast({ front }: { front?: Layer }) {
  const themedStyles = useStyles();
  const { corner } = useContext(Above);
  const origin = useSyncExternalStore(corner.subscribe, corner.get, corner.get);
  const under = front?.float && origin;
  const { top } = useSafeAreaInsets();
  const bottom = useBottom();
  const message = useSyncExternalStore(
    messages.subscribe,
    messages.get,
    messages.get,
  );
  const [shown, setShown] = useState<Message>();
  const at = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!message) return move(at, 0, "leave", () => setShown(undefined));
    setShown(message);
    move(at, 1, "enter");
    AccessibilityInfo.announceForAccessibility(message.text);
    const retire = () => dismiss(message);
    const off = message.offer?.watch?.(retire);
    const timer = setTimeout(retire, message.offer ? 10_000 : 5000);
    return () => {
      off?.();
      clearTimeout(timer);
    };
  }, [message, at]);
  if (!shown) return null;
  const active = message ?? shown;
  const { text, offer } = active;
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.message,
        under
          ? { top: under.top + 6, left: under.left + side }
          : front
            ? { top: top + 10 }
            : { bottom: bottom + 128 },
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
          onPress={() => dismiss(active)}
          style={themedStyles.toast}
        >
          <Text tone="bg" style={styles.shrink}>
            {text}
          </Text>
          {offer && (
            <Press
              id="toast-action"
              accessibilityRole="button"
              onPress={() => {
                if (dismiss(active)) offer.run();
              }}
              fill="solid"
              style={themedStyles.offer}
            >
              <Text kind="label" tone="ink">
                {offer.label}
              </Text>
            </Press>
          )}
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  area: { ...StyleSheet.absoluteFill, alignItems: "center" },
  lower: { justifyContent: "flex-end" },
  middle: { justifyContent: "center" },
  corner: { alignItems: "flex-end" },
  frame: { width: "100%", flexShrink: 1 },
  // One style for every sheet. Yoga keeps the basis of an earlier one, and its
  // `flex: 1` does not shrink.
  slot: { flexGrow: 1, flexShrink: 1 },
  question: { maxWidth: 380 },
  wide: { maxWidth: column.page },
  menu: {
    maxWidth: 300,
    borderRadius: radius.card,
    transformOrigin: "top right",
  },
  fixed: { height: 600 },
  whole: { height: "100%" },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: side + 2,
    paddingRight: 8,
    paddingTop: 15,
    paddingBottom: 4,
  },
  asked: {
    flexDirection: "column",
    paddingRight: side + 2,
    paddingTop: 25,
    paddingBottom: 12,
    gap: 12,
  },
  center: { textAlign: "center" },
  // As in the header of the screen.
  name: { minHeight: bar, paddingTop: 0, paddingBottom: 0, paddingLeft: 12 },
  held: { paddingTop: 8 },
  title: { flex: 1 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12, paddingHorizontal: side + 2, paddingBottom: 18 },
  // The rows reach six points beyond it on both sides.
  choices: { gap: 6, paddingHorizontal: 17, paddingVertical: 6 },
  footer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingHorizontal: side + 2,
    paddingTop: 6,
    paddingBottom: 16,
  },
  half: { flex: 1 },
  message: {
    position: "absolute",
    left: side,
    right: side,
    alignItems: "center",
  },
});
const useStyles = themed((c) => ({
  veil: { backgroundColor: c.veil },
  emblem: {
    alignItems: "center",
    justifyContent: "center",
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: c.skyTint,
  },
  danger: { backgroundColor: c.negative },
  sheet: { backgroundColor: c.sheet },
  drawer: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
  dialog: {
    maxWidth: column.dialog,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.pane,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
  aside: {
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderColor: c.line,
    borderTopLeftRadius: 18,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
  // Below the sheet while it moves to a smaller height.
  below: {
    position: "absolute",
    top: "100%",
    left: 0,
    right: 0,
    backgroundColor: c.sheet,
  },
  lined: { paddingTop: 12, borderTopWidth: 1, borderTopColor: c.line },
  grabber: {
    position: "absolute",
    top: 7,
    left: "50%",
    width: 38,
    height: 4,
    marginLeft: -19,
    borderRadius: 2,
    backgroundColor: c.edge,
  },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: radius.card,
    backgroundColor: c.ink,
    boxShadow: `0 10px 46px ${c.shade}`,
  },
  offer: {
    minHeight: touch,
    justifyContent: "center",
    marginVertical: -5,
    marginRight: -10,
    paddingHorizontal: 14,
    borderRadius: radius.control,
    backgroundColor: c.bg,
  },
}));
