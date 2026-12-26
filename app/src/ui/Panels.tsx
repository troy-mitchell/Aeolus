import {
  Activity,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Animated,
  Keyboard,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { tr } from "../../../client/text.js";
import { useBack } from "./back";
import { IconButton } from "./Button";
import type { IconId } from "./Icon";
import { Sky, SlidingDrawer } from "./Surfaces";
import { useBottom } from "./insets";
import { move, useReducedMotion } from "./motion";
import {
  fold,
  folded,
  landmark,
  panel,
  slide,
  touched,
  useSurface,
  veil,
} from "./platform";
import { docked as from, type Side } from "./sizes";
import { themed, type Tone } from "./theme";

const sides: Side[] = ["left", "right"];
// Android's own back gesture takes the outermost 24 to 40 points.
const edge = 96;

/**
 * How wide each panel is, whether this window has room for it beside the
 * content, and whether it is `shown` there. Only a browser can hide it.
 */
export function usePanels() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const hidden = useSyncExternalStore(folded.subscribe, folded.get, folded.get);
  const phone = width < 600;
  const narrow = width < from.left;
  const wide = width >= from.right;
  // Give wider panels room for secondary lines without squeezing the
  // reading pane. From 1280 to 1440 it grows from 794 to 802 points.
  const extra = Math.min(1, Math.max(0, (width - 1280) / 160));
  return {
    phone,
    gutter: phone ? 18 : 16 + 8 * extra,
    left: {
      docked: !narrow,
      shown: !narrow && !hidden.left,
      // A camera beside the content takes nothing from it.
      width:
        insets.left +
        (narrow
          ? phone
            ? width - insets.left
            : Math.min(304, width * 0.85)
          : 234 + 58 * extra),
    },
    right: {
      docked: wide,
      shown: wide && !hidden.right,
      width:
        insets.right +
        (wide
          ? 252 + 94 * extra
          : phone
            ? width - insets.right
            : Math.min(348, width * 0.91)),
    },
  };
}

/**
 * The button beside the content that opens a panel or, with `close`, the one
 * in the panel that closes it. It is there only while it has something to do.
 */
export function PanelButton(props: {
  side: Side;
  close?: boolean;
  id: string;
  label: string;
  icon: IconId;
  mark?: Tone;
  badge?: { text: string; tone: Tone };
  shortcut?: string;
  /** Open or close the drawer. A docked panel does it by itself. */
  onDrawer: () => void;
}) {
  const { side, close = false, onDrawer, ...button } = props;
  const { docked, shown } = usePanels()[side];
  if (docked && (close ? !fold : shown)) return null;
  return (
    <IconButton
      glass={!docked || !close}
      {...button}
      // The left one has its place in the panel where it is beside it.
      icon={close && !docked && side === "right" ? "close" : props.icon}
      panel={{ side, open: close }}
      onPress={() => (docked ? fold?.(side, close) : onDrawer())}
    />
  );
}

/**
 * The screen between two side panels. A panel is a drawer that a button or
 * a swipe from the edge opens, or stays open on a wide window. A closed
 * drawer keeps its state and receives no updates.
 */
export function Panels(props: {
  left: ReactNode;
  /** Omit it on a screen without this panel. */
  right?: ReactNode;
  /** Announced for each panel. */
  names: Record<Side, string>;
  /** The open drawer. A docked panel ignores it. */
  open: Side | undefined;
  onOpen: (side: Side | undefined) => void;
  children: ReactNode;
}) {
  const themedStyles = useStyles();
  const panels = usePanels();
  const { width: window } = useWindowDimensions();
  const drawer =
    props.open && !panels[props.open].docked && props[props.open]
      ? props.open
      : undefined;
  // From 0, closed, to 1, open.
  const [at] = useState(() => ({
    left: new Animated.Value(panels.left.shown ? 1 : 0),
    right: new Animated.Value(panels.right.shown ? 1 : 0),
  }));
  // Keep a panel drawn while it moves. One that closes must stay from the
  // start, or it would take the focus along before the content can have it.
  const [moving, setMoving] = useState<Side>();
  const still = useReducedMotion();
  const [seen, setSeen] = useState({ drawer, panels });
  const [turned, setTurned] = useState<{
    side: Side;
    shown: boolean;
    /** It turned back before it had arrived. */
    midway: boolean;
  }>();
  const differs = (side: Side) =>
    seen.panels[side].shown !== panels[side].shown;
  const resized = (side: Side) =>
    seen.panels[side].docked !== panels[side].docked;
  if (seen.drawer !== drawer || sides.some(differs) || sides.some(resized)) {
    setSeen({ drawer, panels });
    if (moving && resized(moving)) setMoving(undefined);
    const before = seen.drawer;
    if (before && before !== drawer && !panels[before].docked)
      setMoving(before);
    else if (!before && drawer && panels.phone && !moving && !still)
      setMoving(drawer);
    // A docked panel slides when it is hidden or shown again, but not when
    // the window changes.
    const side = sides.find(
      (side) =>
        seen.panels[side].docked && panels[side].docked && differs(side),
    );
    if (side) {
      setMoving(side);
      setTurned({ side, ...panels[side], midway: moving === side });
    }
  }
  useLayoutEffect(() => {
    if (!turned) return;
    const { side, shown, midway } = turned;
    if (!midway) at[side].setValue(shown ? 0 : 1);
    move(at[side], shown ? 1 : 0, "enter", () => {
      if (latest.current.moving === side) setMoving(undefined);
    });
  }, [turned]);
  // A drawer that a finger lets go of already moves.
  const swiped = useRef(false);
  const settle = (side: Side, open: boolean) => {
    const kind = open ? "enter" : swiped.current ? "settle" : "close";
    swiped.current = false;
    move(at[side], open ? 1 : 0, kind, () => {
      // React keeps an update that changes nothing for the next render. There
      // it would undo the setMoving() above, and the panel would not move.
      if (latest.current.moving === side) setMoving(undefined);
    });
  };
  const latest = useRef({ props, panels, window, drawer, moving, settle });
  latest.current = { props, panels, window, drawer, moving, settle };
  // Keep one position for the drawer and the dock. Replacing a native
  // animation with a static zero can leave the closed drawer off screen
  // after rotation. Stop just that side's motion before the new frame.
  const layout = useRef(panels);
  useLayoutEffect(() => {
    for (const side of sides)
      if (layout.current[side].docked !== panels[side].docked)
        at[side].setValue(panels[side].shown || drawer === side ? 1 : 0);
    layout.current = panels;
  }, [panels.left.docked, panels.right.docked]);
  const last = useRef(drawer);
  useEffect(() => {
    const before = last.current;
    last.current = drawer;
    if (before && before !== drawer && !panels[before].docked)
      settle(before, false);
    if (drawer) {
      Keyboard.dismiss();
      settle(drawer, true);
    }
  }, [drawer]);
  useBack(!!drawer, () => props.onOpen(undefined));
  // Do not let a drawer reappear after the window was wide for a while.
  const obsolete = !!props.open && !drawer;
  useEffect(() => {
    if (obsolete) props.onOpen(undefined);
  }, [obsolete]);

  const pan = useMemo(() => {
    let side: Side | undefined;
    const position = (dx: number) => {
      const { drawer, panels } = latest.current;
      const moved = (side === "left" ? dx : -dx) / panels[side!].width;
      return Math.max(0, Math.min(1, (drawer ? 1 : 0) + moved));
    };
    function end(dx: number, vx: number) {
      if (!side) return;
      if (latest.current.panels[side].docked) {
        side = undefined;
        return;
      }
      const { props, drawer, settle } = latest.current;
      const speed = side === "left" ? vx : -vx;
      const open = Math.abs(speed) > 0.35 ? speed > 0 : position(dx) > 0.5;
      swiped.current = true;
      if (open === !!drawer) {
        if (!open) setMoving(side);
        settle(side, open);
      } else props.onOpen(open ? side : undefined);
      side = undefined;
    }
    return PanResponder.create({
      onMoveShouldSetPanResponder(event, { moveX, dx, dy }) {
        const { drawer, panels, window, props } = latest.current;
        // Its own `x0` is 0 until this handler has accepted the gesture.
        const start = moveX - dx;
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.5)
          return false;
        if (!touched(event)) return false;
        const next: Side | undefined = drawer
          ? drawer
          : start < edge && dx > 0
            ? "left"
            : start > window - edge && dx < 0
              ? "right"
              : undefined;
        if (!next || panels[next].docked || !props[next]) return false;
        side = next;
        return true;
      },
      onPanResponderGrant: () => setMoving(side),
      onPanResponderMove: (_, { dx }) => {
        if (side && !latest.current.panels[side].docked)
          at[side].setValue(position(dx));
      },
      onPanResponderRelease: (_, { dx, vx }) => end(dx, vx),
      onPanResponderTerminate: () => end(0, 0),
    });
  }, [at]);

  const sliding = panels.phone && !!moving && !still;
  return (
    <View style={styles.fill} {...pan.panHandlers}>
      <View
        {...useSurface(!!drawer)}
        style={[
          styles.fill,
          moving && panels[moving].docked && !still && slide,
          {
            marginLeft: panels.left.shown
              ? panels.left.width
              : panels.left.docked
                ? panels.gutter
                : 0,
            marginRight:
              panels.right.shown && props.right
                ? panels.right.width
                : panels.left.docked && props.right
                  ? panels.gutter
                  : 0,
          },
        ]}
      >
        {/* An opaque phone panel covers the whole workspace. There is no
            reason to restore the filters underneath until it leaves. */}
        <SlidingDrawer value={sliding || (panels.phone && !!drawer)}>
          {props.children}
        </SlidingDrawer>
      </View>
      {sides.map((side) => {
        const { docked, width, ...now } = panels[side];
        const shown =
          !!props[side] && (now.shown || moving === side || drawer === side);
        const hidden = side === "left" ? -width - 1 : width + 1;
        return (
          <Activity key={side} mode={shown ? "visible" : "hidden"}>
            {!docked && (
              <Animated.View
                style={[themedStyles.veil, { opacity: at[side] }]}
                pointerEvents={drawer === side ? "auto" : "none"}
              >
                <Pressable
                  {...veil}
                  style={styles.fill}
                  accessibilityRole="button"
                  accessibilityLabel={tr("Close")}
                  onPress={() => props.onOpen(undefined)}
                />
              </Animated.View>
            )}
            <Animated.View
              testID={"panel-" + side}
              {...panel(side, props.names[side], docked)}
              accessibilityViewIsModal={!docked}
              style={[
                themedStyles.panel,
                themedStyles[side],
                !docked && !panels.phone && themedStyles.raised,
                { width },
                {
                  transform: [
                    {
                      translateX: at[side].interpolate({
                        inputRange: [0, 1],
                        outputRange: [hidden, 0],
                      }),
                    },
                  ],
                },
              ]}
            >
              {!docked && <Sky drawer={side} />}
              <PanelContent
                side={side}
                name={props.names[side]}
                open={drawer === side}
                covered={docked ? !now.shown : drawer !== side}
              >
                <SlidingDrawer value={sliding}>{props[side]}</SlidingDrawer>
              </PanelContent>
            </Animated.View>
          </Activity>
        );
      })}
    </View>
  );
}

// Keep the content clear of the system bars and a rounded screen.
function PanelContent(props: {
  side: Side;
  name: string;
  /** As a drawer above the screen */
  open: boolean;
  covered: boolean;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const bottom = useBottom();
  const { phone } = usePanels();
  return (
    <View
      {...useSurface(props.covered, props.open)}
      {...landmark(props.name)}
      style={{
        flex: 1,
        paddingTop: insets.top,
        paddingBottom: Math.max(phone ? 12 : 8, bottom),
        paddingLeft: phone || props.side === "left" ? insets.left : 0,
        paddingRight: phone || props.side === "right" ? insets.right : 0,
      }}
    >
      {props.children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
const useStyles = themed((c) => ({
  veil: { ...StyleSheet.absoluteFill, backgroundColor: c.veil },
  panel: {
    position: "absolute",
    top: 0,
    bottom: 0,
  },
  left: { left: 0 },
  right: { right: 0 },
  raised: { backgroundColor: c.panel, boxShadow: `0 10px 46px ${c.shade}` },
}));
