import { useState, type ReactNode } from "react";
import { View } from "react-native";
import { Appear, Chevron } from "./Appear";
import { Press } from "./Press";
import { radius, touch } from "./sizes";
import { Badge } from "./Status";
import { Text } from "./Text";
import { themed, useColors, type Tone } from "./theme";

/** A bordered group. A `tone` marks its left edge, `soft` tints it. */
export function Card(props: {
  id?: string;
  tone?: Tone;
  soft?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const colors = useColors();
  return (
    <View
      testID={props.id}
      style={[
        styles.card,
        props.soft && styles.soft,
        props.tone && {
          borderLeftWidth: 3,
          borderLeftColor: colors[props.tone],
        },
      ]}
    >
      {props.children}
    </View>
  );
}

/** A heading with an optional count and action above its content. */
export function Section(props: {
  title: string;
  count?: number;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <View style={styles.head}>
        <Text kind="heading" style={styles.title}>
          {props.title}
        </Text>
        {props.count !== undefined && <Badge count={props.count} />}
        <View style={styles.space} />
        {props.action}
      </View>
      {props.children}
    </View>
  );
}

/** A section that opens and closes. The content mounts when it opens. */
export function Fold(props: {
  id?: string;
  title: string;
  detail?: string;
  /** Initially open */
  open?: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(!!props.open);
  const [pressed, setPressed] = useState(false);
  return (
    <View>
      <Press
        id={props.id}
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => {
          setPressed(true);
          setOpen(!open);
        }}
        style={styles.fold}
      >
        <Chevron open={open} />
        <Text kind="label" style={styles.title}>
          {props.title}
        </Text>
        <View style={styles.space} />
        {!!props.detail && <Text kind="small">{props.detail}</Text>}
      </Press>
      {open && (
        <Appear still={!pressed} style={styles.folded}>
          {props.children}
        </Appear>
      )}
    </View>
  );
}

const useStyles = themed((c) => ({
  card: {
    gap: 8,
    padding: 14,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
  },
  soft: { backgroundColor: c.soft },
  section: { gap: 10 },
  head: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  title: { flexShrink: 1 },
  space: { flex: 1 },
  fold: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: radius.control,
  },
  folded: { gap: 8, paddingBottom: 6 },
}));
