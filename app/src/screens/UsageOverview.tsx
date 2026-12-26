import { View, useWindowDimensions } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { tr } from "../../../client/text.js";
import { focusUsage, type UsageCard } from "../../../client/usage.js";
import {
  AgentMark,
  Icon,
  Segments,
  Text,
  radius,
  themed,
  useColors,
} from "../ui";

export type Scope = "overview" | "architects" | "executors";

export function UsageScope(props: {
  value: Scope;
  onChange: (scope: Scope) => void;
}) {
  return (
    <Segments<Scope>
      {...props}
      id="usage-scope"
      label={tr("Usage view")}
      options={[
        { value: "overview", label: tr("Overview") },
        { value: "architects", label: tr("Architects") },
        { value: "executors", label: tr("Executors") },
      ]}
    />
  );
}

type Reading = NonNullable<ReturnType<typeof focusUsage>>["first"];

/** Keep the arc and the figure on the same scale. A round cap must not
 * suggest a balance at zero or close the last gap near a full circle. */
function Arc({ reading }: { reading: Reading }) {
  const { ratio, low } = reading;
  const color = useColors();
  const track = low ? color.amber : color.live;
  const circle = 2 * Math.PI * 108;
  return (
    <Svg
      width="100%"
      height="100%"
      viewBox="0 0 234 234"
      fill="none"
      strokeWidth={17}
    >
      <Circle cx={117} cy={117} r={108} stroke={track} strokeOpacity={0.15} />
      {ratio > 0 && (
        <Circle
          cx={117}
          cy={117}
          r={108}
          stroke={track}
          transform="rotate(-90 117 117)"
          strokeLinecap={ratio < 0.03 || ratio > 0.97 ? "butt" : "round"}
          strokeDasharray={[circle * ratio, circle * (1 - ratio)]}
        />
      )}
    </Svg>
  );
}

function Gauge({ reading }: { reading: Reading }) {
  const styles = useStyles();
  const { title, label, note, agent, share, status } = reading;
  const { fontScale } = useWindowDimensions();
  const large = fontScale > 1.18 || title.length > 18 || label.length > 19;
  const left = tr("{window} left").replace("{window}", label);
  return (
    <View
      testID="usage-focus"
      style={styles.focus}
      accessible
      accessibilityLabel={[title, left, share, status, note]
        .filter(Boolean)
        .join(" · ")}
    >
      <View style={[styles.gauge, large && styles.large]}>
        <View
          style={[styles.ring, large && styles.smallRing]}
          pointerEvents="none"
        >
          <Arc reading={reading} />
        </View>
        <View style={[styles.figures, large && styles.outside]}>
          <View style={styles.line}>
            {agent ? (
              <AgentMark agent={agent} size={16} />
            ) : (
              <Icon name="wallet" size={17} tone="accent" />
            )}
            <Text kind="label" style={styles.name}>
              {title}
            </Text>
          </View>
          <Text
            kind="hero"
            accessibilityRole="text"
            style={[
              styles.amount,
              {
                fontSize: large
                  ? 36
                  : share.length < 5
                    ? 60
                    : share.length < 7
                      ? 44
                      : 34,
              },
            ]}
          >
            {share}
          </Text>
          <Text tone="mid" style={styles.center}>
            {left}
          </Text>
        </View>
      </View>
      <View style={styles.notes}>
        {!!note && (
          <View style={styles.line}>
            <Icon name={agent ? "clock" : "wallet"} tone="mid" size={14} />
            <Text kind="small" tone="body" style={styles.name}>
              {note}
            </Text>
          </View>
        )}
        {!!status && (
          <Text kind="small" style={styles.center}>
            {status}
          </Text>
        )}
      </View>
    </View>
  );
}

function Measure({ reading }: { reading: Reading }) {
  const styles = useStyles();
  return (
    <View style={styles.tile}>
      <View style={styles.line}>
        <Icon
          name={reading.budget ? "wallet" : "calendar"}
          size={16}
          tone={reading.budget ? "green" : "accent"}
        />
        <Text kind="small" style={styles.name}>
          {reading.label}
        </Text>
      </View>
      <Text kind="hero" accessibilityRole="text" style={styles.value}>
        {reading.share}
      </Text>
      <Text kind="small">{reading.title}</Text>
      {!!reading.note && <Text kind="small">{reading.note}</Text>}
      {!!reading.budget && !!reading.status && (
        <Text kind="small">{reading.status}</Text>
      )}
    </View>
  );
}

export function UsageOverview({ cards }: { cards: UsageCard[] }) {
  const styles = useStyles();
  const focus = focusUsage(cards);
  if (!focus) return null;
  return (
    <View testID="usage-overview" style={styles.overview}>
      <Gauge reading={focus.first} />
      {!!focus.others.length && (
        <View style={styles.tiles}>
          {focus.others.map((reading) => (
            <Measure key={reading.key} reading={reading} />
          ))}
        </View>
      )}
    </View>
  );
}

const useStyles = themed((c) => ({
  overview: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 15,
    alignItems: "center",
  },
  focus: { flexGrow: 1, flexBasis: 300, alignItems: "center", gap: 10 },
  gauge: {
    width: 234,
    height: 234,
    alignItems: "center",
    justifyContent: "center",
  },
  large: { height: "auto", width: "100%", gap: 8 },
  ring: { position: "absolute", width: 234, height: 234 },
  smallRing: { position: "relative", width: 92, height: 92 },
  figures: { width: 169, alignItems: "center", gap: 4 },
  outside: { width: "100%" },
  amount: { lineHeight: 67, letterSpacing: -1.8, textAlign: "center" },
  notes: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  center: { textAlign: "center" },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
  },
  name: { flexShrink: 1 },
  tiles: {
    flexGrow: 1,
    flexBasis: 280,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  tile: {
    flexGrow: 1,
    flexBasis: 130,
    padding: 15,
    backgroundColor: c.paper,
    gap: 3,
    borderRadius: radius.card,
  },
  value: { letterSpacing: -0.8 },
}));
