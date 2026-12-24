import { memo } from "react";
import Svg, { Circle, Line, Path, Polyline, Rect } from "react-native-svg";
import { agentMark, icon, type IconName } from "../../../client/icons.js";
import { useColors, type Tone } from "./theme";

const elements = {
  path: Path,
  circle: Circle,
  rect: Rect,
  line: Line,
  polyline: Polyline,
} as const;

// A browser would rather make it smaller than cut the text beside it.
// Stay above an absolutely positioned glass layer in a browser too.
const fixed = { flexShrink: 0, position: "relative" } as const;

/** The shared models name an icon with a plain string. */
export type IconId = IconName | (string & {});

/** A 24-point drawing that can share an SVG with a colored ground. */
export function Glyph({ name }: { name: IconId }) {
  return icon(name).map(([tag, attributes], i) => {
    const Element = elements[tag] as typeof Path;
    return <Element key={i} {...attributes} />;
  });
}

/** Decoration. Label the control around it. An unknown name draws the logo. */
export const Icon = memo(function Icon(props: {
  name: IconId;
  size?: number;
  tone?: Tone;
}) {
  const { size = 18, tone = "ink" } = props;
  const color = useColors()[tone];
  return (
    <Svg
      width={size}
      height={size}
      style={fixed}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <Glyph name={props.name} />
    </Svg>
  );
});

/** The glyph of an architect, or the logo for anything else. */
export const AgentMark = memo(function AgentMark(props: {
  agent: string | null | undefined;
  size?: number;
}) {
  const { size = 18 } = props;
  const colors = useColors();
  const mark = agentMark(props.agent);
  if (!mark) return <Icon name="wind" size={size} />;
  const color = colors[mark.tone];
  return (
    <Svg
      width={size}
      height={size}
      style={fixed}
      viewBox={`0 0 ${mark.size} ${mark.size}`}
      fill={mark.filled ? color : "none"}
      stroke={mark.filled ? "none" : color}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {mark.paths.map(({ d, angle }) => (
        <Path
          key={angle}
          d={d}
          rotation={angle}
          originX={mark.size / 2}
          originY={mark.size / 2}
        />
      ))}
    </Svg>
  );
});
