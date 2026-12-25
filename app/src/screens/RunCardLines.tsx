import { memo, useEffect, useReducer, useState } from "react";
import { View } from "react-native";
import type { Child, Children, Line } from "../../../client/progress.js";
import { Elapsed, Emphasis, Text, themed, useTip } from "../ui";
import { RunMark } from "./RunMark";

/**
 * Draw the calling component again when `at` passes, for a caption that
 * expires or a line that appears then. Pass nothing once it has passed.
 */
export function useRepaint(at: number | undefined) {
  const [count, repaint] = useReducer((n: number) => n + 1, 0);
  // A timer can fire early, and it cannot wait longer than 24 days. Drawing
  // again then sets the next one.
  useEffect(() => {
    if (at === undefined) return;
    const left = Math.max(0, at - Date.now());
    const timer = setTimeout(repaint, Math.min(left, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [at, count]);
}

/** `Elapsed` moves a clock. Its text would change the view every second. */
export const still = <T extends { text: string; since?: number }>(clock: T) =>
  clock.since ? { ...clock, text: "" } : clock;

/** Text, or a caption with its value on the right. */
export const LineView = memo(function LineView({ line }: { line: Line }) {
  const styles = useStyles();
  const { key, label, text, nodes, ms, since, after } = line;
  const early = after !== undefined && after > Date.now();
  useRepaint(early ? after : undefined);
  if (early) return null;
  // A public update of the agent. The history shows all of it.
  if (key === "update")
    return <Text lines={2}>{nodes ? <Emphasis nodes={nodes} /> : text}</Text>;
  if (label === undefined)
    return (
      <Text kind="small" selectable>
        {text}
      </Text>
    );
  return (
    <View style={styles.line}>
      <Text style={styles.label}>{label}</Text>
      {since ? (
        <Elapsed since={since} elapsed={ms} />
      ) : (
        <Text kind="small" selectable style={styles.value}>
          {text}
        </Text>
      )}
    </View>
  );
});

export const Lines = ({ lines }: { lines: Line[] }) =>
  lines.map((line) => <LineView key={line.key} line={line} />);

/** The native subagents of an attempt. Its owner reads them again at `until`. */
export function Subagents({ view }: { view: Children | undefined }) {
  const styles = useStyles();
  const [width, setWidth] = useState(0);
  if (!view) return null;
  const { total, running, rows, previous, more } = view;
  return (
    <View
      style={styles.children}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      {!!total && (
        <View style={styles.line}>
          <Text kind="label" style={[styles.number, styles.strong]}>
            {total}
          </Text>
          {!!running && (
            <Text kind="small" style={styles.number}>
              {running}
            </Text>
          )}
        </View>
      )}
      {rows.map((child) => (
        <Subagent key={child.key} child={child} wide={width > 430} />
      ))}
      {previous && (
        <View style={[styles.previous, !!rows.length && styles.apart]}>
          <Text kind="label" tone="muted" style={styles.strong}>
            {previous.label}
          </Text>
          {previous.rows.map(({ key, text }) => (
            <Text key={key} tone="muted" lines={1}>
              {text}
            </Text>
          ))}
        </View>
      )}
      {!!more && <Text kind="small">{more}</Text>}
    </View>
  );
}

const Subagent = memo(function Subagent(props: {
  child: Child;
  wide: boolean;
}) {
  const styles = useStyles();
  const { label, text, mark, detail, tokens, accessible } = props.child;
  return (
    <View
      {...useTip(accessible)}
      accessible
      accessibilityLabel={accessible}
      style={styles.child}
    >
      <View style={styles.mark}>
        <RunMark mark={mark} size={12} />
      </View>
      <Text kind="label" tone="muted" style={styles.slot}>
        {label}
      </Text>
      <Text
        lines={1}
        tone={mark === "failed" ? "red" : undefined}
        style={styles.caption}
      >
        {text}
      </Text>
      {props.wide && !!detail && (
        <Text kind="small" lines={1} style={styles.detail}>
          {detail}
        </Text>
      )}
      <Text kind="small" lines={1} style={styles.number}>
        {tokens}
      </Text>
    </View>
  );
});

const useStyles = themed((c) => ({
  line: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 10,
  },
  label: { flexShrink: 1 },
  value: { flexShrink: 1, maxWidth: "70%", textAlign: "right" },
  number: { fontVariant: ["tabular-nums"] },
  strong: { fontWeight: "600" },
  children: {
    gap: 6,
    marginVertical: 2,
    paddingVertical: 8,
    borderColor: c.line,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  child: { flexDirection: "row", alignItems: "center", gap: 8 },
  mark: { width: 14, alignItems: "center" },
  slot: { minWidth: 24, fontVariant: ["tabular-nums"] },
  caption: { flex: 1 },
  detail: { maxWidth: "32%", flexShrink: 0 },
  previous: { gap: 4 },
  apart: { paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line },
}));
