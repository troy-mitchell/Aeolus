import { createContext, memo, useContext, useId, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { backdrop, canBlur, useSolidControls } from "./platform";
import { radius } from "./sizes";
import { themed, useColors } from "./theme";

/** One stationary sky for the window and one for each sliding drawer.
 * The reader never scrolls its sky. Each SVG has its own paint servers. */
export const Sky = memo(function Sky({
  drawer,
}: {
  drawer?: "left" | "right";
}) {
  const c = useColors();
  const key = "sky" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const lights = [
    [c.skyRose, 112, -8, 58],
    [c.skyLilac, 87, -13, 62],
    [c.skyBlue, 10, -6, 66],
  ] as const;
  return (
    <View
      testID={drawer ? "sky-" + drawer : "sky"}
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]}
      aria-hidden
    >
      <Svg
        width="100%"
        height="60%"
        viewBox="0 0 100 60"
        preserveAspectRatio="none"
      >
        <Defs>
          {lights.map(([color, cx, cy, r], i) => (
            <RadialGradient
              key={i}
              id={key + i}
              gradientUnits="userSpaceOnUse"
              cx={cx}
              cy={cy}
              r={r}
            >
              <Stop offset="0" stopColor={color} />
              <Stop offset="1" stopColor={color} stopOpacity={0} />
            </RadialGradient>
          ))}
        </Defs>
        {lights.map((_, i) => (
          <Rect key={i} width={100} height={60} fill={`url(#${key}${i})`} />
        ))}
      </Svg>
    </View>
  );
});

// While a drawer covers or reveals the whole phone, neither layer should
// keep sampling its background. Keep the rim and a legible tint in motion.
export const SlidingDrawer = createContext(false);

/** A single optical layer behind a control. Use thin only against the sky.
 * A denser fallback keeps controls legible even over a scrolling message. */
export function Frost({
  thin = false,
  round = radius.pill,
}: {
  thin?: boolean;
  round?: number;
}) {
  const styles = useStyles();
  const solid = useSolidControls();
  const sliding = useContext(SlidingDrawer);
  return (
    <View
      pointerEvents="none"
      aria-hidden
      style={[
        styles.frost,
        !sliding && !solid && backdrop,
        !sliding && (thin ? styles.lightShadow : styles.shadow),
        sliding && styles.still,
        thin && styles.thin,
        solid && styles.solid,
        { borderRadius: round },
      ]}
    />
  );
}

/** Navigation and floating controls, never a body of text. */
export function Glass(props: {
  id?: string;
  style?: StyleProp<ViewStyle>;
  thin?: boolean;
  round?: number;
  children: ReactNode;
}) {
  return (
    <View testID={props.id} style={props.style}>
      <Frost thin={props.thin} round={props.round} />
      {props.children}
    </View>
  );
}

const useStyles = themed((c) => ({
  frost: {
    ...StyleSheet.absoluteFill,
    backgroundColor: canBlur ? c.glass : c.stillGlass,
    borderWidth: 1,
    borderTopColor: c.glint,
    borderLeftColor: c.rim,
    borderRightColor: c.rim,
    borderBottomColor: c.reflection,
  },
  shadow: {
    boxShadow: `0 9px 28px ${c.shade}, 0 2px 6px ${c.lift}, inset 0 2px 5px ${c.reflection}, inset 0 -1px 2px ${c.lift}`,
  },
  thin: { backgroundColor: c.thinGlass },
  still: { backgroundColor: c.stillGlass },
  lightShadow: {
    boxShadow: `0 4px 14px ${c.lift}, 0 1px 2px ${c.lift}, inset 0 1px 6px ${c.reflection}`,
  },
  solid: { backgroundColor: c.paper },
}));
