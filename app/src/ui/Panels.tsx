import {
  Activity,
  useEffect,
  useMemo,
  useRef,
  useState,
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
import { useBottom } from "./insets";
import { move } from "./motion";
import { touched, useSurface, veil } from "./platform";
import { docked as from } from "./sizes";
import { themed } from "./theme";

type Side = "left" | "right";
const sides: Side[] = ["left", "right"];
// Android's own back gesture takes the outermost 24 to 40 points.
const edge = 96;

/** How wide each panel is, and whether it stays open at this window width. */
export function usePanels() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const narrow = width < from.left;
  return {
    left: {
      docked: !narrow,
      // A camera beside the content takes nothing from it.
      width:
        insets.left +
        (narrow
          ? Math.min(304, width * 0.85)
          : Math.min(286, Math.max(234, width * 0.187))),
    },
    right: {
      docked: width >= from.right,
      width:
        insets.right +
        (width < from.right
          ? Math.min(348, width * 0.91)
          : Math.min(322, Math.max(252, width * 0.204))),
    },
  };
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
  const at = useRef({
    left: new Animated.Value(0),
    right: new Animated.Value(0),
  }).current;
  // Keep a drawer drawn while it moves.
  const [moving, setMoving] = useState<Side>();
  const settle = (side: Side, open: boolean) =>
    move(at[side], open ? 1 : 0, open ? "enter" : "settle", () =>
      setMoving(undefined),
    );
  const last = useRef(drawer);
  useEffect(() => {
    const before = last.current;
    last.current = drawer;
    if (before && before !== drawer) {
      setMoving(before);
      settle(before, false);
    }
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

  const latest = useRef({ props, panels, window, drawer, settle });
  latest.current = { props, panels, window, drawer, settle };
  const pan = useMemo(() => {
    let side: Side | undefined;
    const position = (dx: number) => {
      const { drawer, panels } = latest.current;
      const moved = (side === "left" ? dx : -dx) / panels[side!].width;
      return Math.max(0, Math.min(1, (drawer ? 1 : 0) + moved));
    };
    function end(dx: number, vx: number) {
      if (!side) return;
      const { props, drawer, settle } = latest.current;
      const speed = side === "left" ? vx : -vx;
      const open = Math.abs(speed) > 0.35 ? speed > 0 : position(dx) > 0.5;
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
      onPanResponderMove: (_, { dx }) => at[side!].setValue(position(dx)),
      onPanResponderRelease: (_, { dx, vx }) => end(dx, vx),
      onPanResponderTerminate: () => end(0, 0),
    });
  }, [at]);

  return (
    <View style={styles.fill} {...pan.panHandlers}>
      <View
        {...useSurface(!!drawer)}
        style={[
          styles.fill,
          {
            marginLeft: panels.left.docked ? panels.left.width : 0,
            marginRight:
              panels.right.docked && props.right ? panels.right.width : 0,
          },
        ]}
      >
        {props.children}
      </View>
      {sides.map((side) => {
        const { docked, width } = panels[side];
        const shown =
          !!props[side] && (docked || moving === side || drawer === side);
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
              accessibilityViewIsModal={!docked}
              style={[
                themedStyles.panel,
                themedStyles[side],
                !docked && themedStyles.raised,
                { width },
                {
                  transform: [
                    {
                      translateX: docked
                        ? 0
                        : at[side].interpolate({
                            inputRange: [0, 1],
                            outputRange: [hidden, 0],
                          }),
                    },
                  ],
                },
              ]}
            >
              <PanelContent
                side={side}
                open={drawer === side}
                covered={!docked && drawer !== side}
              >
                {props[side]}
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
  /** As a drawer above the screen */
  open: boolean;
  covered: boolean;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const bottom = useBottom();
  return (
    <View
      {...useSurface(props.covered, props.open)}
      style={{
        flex: 1,
        paddingTop: insets.top,
        paddingBottom: Math.max(8, bottom),
        paddingLeft: props.side === "left" ? insets.left : 0,
        paddingRight: props.side === "right" ? insets.right : 0,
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
    borderColor: c.line,
    backgroundColor: c.panel,
  },
  left: { left: 0, borderRightWidth: 1 },
  right: { right: 0, borderLeftWidth: 1 },
  raised: { boxShadow: `0 10px 46px ${c.shade}` },
}));
