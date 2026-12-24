import { memo, useId } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, G, LinearGradient, Rect, Stop } from "react-native-svg";
import type { Identity } from "../../../client/appearance.js";
import { gradients } from "../../../client/theme.js";
import { Glyph } from "./Icon";
import { useColors } from "./theme";

/** A decorative mark. Keep the conversation's title beside it. */
export const SubjectMark = memo(function SubjectMark({
  mark,
  size = 34,
  swatch = false,
}: {
  mark: Identity;
  size?: number;
  swatch?: boolean;
}) {
  return (
    <Tile
      name={mark.icon}
      size={size}
      tones={gradients[mark.color]}
      swatch={swatch}
    />
  );
});

/** The two-tone wind mark, on a darker tile in the light scheme. */
export function Brand({ size = 34 }: { size?: number }) {
  const c = useColors();
  return (
    <Tile name="wind" size={size} tones={[c.brandTop, c.brandBottom]} brand />
  );
}

function Tile({
  name,
  size,
  swatch,
  tones,
  brand,
}: {
  name: string;
  size: number;
  swatch?: boolean;
  tones: string[];
  brand?: boolean;
}) {
  const id = "mark" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [start, end] = tones;
  const { white, brandInk } = useColors();
  return (
    <View
      pointerEvents="none"
      aria-hidden
      style={[styles.tile, { width: size, height: size }]}
    >
      <Svg
        style={StyleSheet.absoluteFill}
        width={size}
        height={size}
        viewBox="0 0 32 32"
      >
        <Defs>
          <LinearGradient id={id} x1="22%" y1="0%" x2="78%" y2="100%">
            <Stop offset="0" stopColor={start} />
            <Stop offset="1" stopColor={end} />
          </LinearGradient>
        </Defs>
        <Rect
          x="0"
          y="0"
          width="32"
          height="32"
          rx={swatch ? 16 : 10}
          fill={`url(#${id})`}
        />
        <Rect
          x=".7"
          y=".7"
          width="30.6"
          height="30.6"
          rx={swatch ? 15.3 : 9.3}
          stroke={white}
          strokeOpacity=".19"
          strokeWidth="1.4"
          fill="none"
        />
        {!swatch && (
          <G
            transform={
              brand
                ? "translate(3 3) scale(1.08)"
                : "translate(5.8 5.8) scale(.85)"
            }
            fill="none"
            stroke={brand ? brandInk : white}
            strokeWidth={brand ? 2.2 : 1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <Glyph name={name} />
          </G>
        )}
      </Svg>
    </View>
  );
}
const styles = StyleSheet.create({
  tile: { flexShrink: 0, alignItems: "center", justifyContent: "center" },
});
