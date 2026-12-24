import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { tr } from "../../../client/text.js";
import { Brand, Icon, Page, radius, Text, themed, useKeyboard } from "../ui";

/** Leave the fields mounted when a keyboard takes the place of the artwork. */
export function Welcome({
  children,
  description,
  host,
}: {
  children: ReactNode;
  description?: string;
  host?: string;
}) {
  const { width, height } = useWindowDimensions();
  const keyboard = useKeyboard();
  const styles = useStyles();
  const wide = width >= 880;
  const compact = !wide && (keyboard || height < 640);
  return (
    <Page id="setup" width={990}>
      <View style={[styles.main, wide && styles.spread]}>
        <View style={[styles.identity, wide && styles.left]}>
          {compact ? <Brand size={36} /> : <Orbit desktop={wide} />}
          {!compact && (
            <Text kind="hero" style={wide ? styles.name : styles.mobileName}>
              Aeolus
            </Text>
          )}
          {wide && (
            <Text tone="mid" style={styles.tagline}>
              {tr("A single console for your projects.")}
            </Text>
          )}
        </View>
        <View style={[styles.panel, wide && styles.desktop]}>
          {!!description && (
            <View style={styles.intro}>
              <Text kind="title" style={wide ? styles.head : styles.mobileHead}>
                {tr("Connect to Aeolus")}
              </Text>
              <Text tone="mid">{description}</Text>
            </View>
          )}
          {children}
        </View>
      </View>
      {!!host && !wide && !compact && (
        <View style={styles.host}>
          <Icon name="globe" size={13} tone="muted" />
          <Text kind="small" lines={1} style={styles.hostname}>
            {host}
          </Text>
        </View>
      )}
    </Page>
  );
}

/** Scale the whole motif, including its glyphs and the weight of the orbits. */
export function Orbit({ desktop }: { desktop: boolean }) {
  const styles = useStyles();
  const { width, height } = useWindowDimensions();
  const scale = desktop
    ? 1.23
    : Math.min(1, (width - 42) / 282, Math.max(0.53, (height - 575) / 162));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      pointerEvents="none"
      style={[styles.orbit, { height: 162 * scale, transform: [{ scale }] }]}
    >
      <View style={styles.ring} />
      <View style={[styles.ring, styles.inner]} />
      <View style={[styles.tile, styles.blue]} />
      <View style={[styles.tile, styles.ice]} />
      <View style={styles.brand}>
        <Brand size={92} />
      </View>
      <View style={[styles.moon, styles.shell]}>
        <Icon name="terminal" tone="accent" size={17} />
      </View>
      <View style={[styles.moon, styles.talk]}>
        <Icon name="chat" tone="green" size={16} />
      </View>
      <View style={[styles.moon, styles.stack]}>
        <Icon name="layers" tone="violet" size={14} />
      </View>
      <View style={[styles.star, { left: 39, top: "43%" }]} />
      <View style={[styles.star, { right: 49, top: "65%" }]} />
      <View style={[styles.star, { left: 99, top: "14%" }]} />
    </View>
  );
}

export function TokenHint() {
  return (
    <Text kind="small" style={useStyles().hint}>
      {tr("Read web.token in the daemon state directory.")}
    </Text>
  );
}

const useStyles = themed((c) => ({
  main: {
    flexGrow: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: 20,
  },
  spread: { flexDirection: "row", justifyContent: "space-evenly", gap: 44 },
  identity: { alignItems: "center", gap: 10 },
  left: { flexShrink: 1, gap: 16 },
  name: { fontSize: 54, lineHeight: 62, letterSpacing: -2.6 },
  mobileName: { fontSize: 38, lineHeight: 44, letterSpacing: -1.8 },
  tagline: { fontSize: 18, lineHeight: 25, textAlign: "center" },
  panel: {
    width: "100%",
    maxWidth: 440,
    gap: 18,
    paddingHorizontal: 22,
    paddingVertical: 24,
    borderRadius: radius.pane,
    backgroundColor: c.paper,
    boxShadow: "0 4px 16px " + c.lift,
  },
  desktop: {
    paddingHorizontal: 38,
    paddingVertical: 36,
    borderRadius: radius.sheet,
    gap: 22,
    boxShadow: "0 16px 54px " + c.lift,
  },
  intro: { gap: 7 },
  head: { fontSize: 28, lineHeight: 34, letterSpacing: -1.05 },
  mobileHead: { fontSize: 24, lineHeight: 30 },
  host: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  hostname: { flexShrink: 1 },
  hint: { textAlign: "center" },
  orbit: { width: 282, alignItems: "center", justifyContent: "center" },
  ring: {
    position: "absolute",
    width: 290,
    height: 120,
    borderWidth: 1,
    borderColor: c.edge,
    borderTopColor: c.rim,
    borderRadius: "50%",
    transform: [{ rotate: "-20deg" }],
  },
  inner: {
    width: 256,
    height: 96,
    opacity: 0.68,
    transform: [{ rotate: "-18deg" }],
  },
  tile: {
    position: "absolute",
    height: 104,
    width: 104,
    borderRadius: 32,
    borderColor: c.rim,
    borderWidth: 1,
    boxShadow: "0 6px 19px " + c.shade,
  },
  blue: {
    backgroundColor: c.skyBlue,
    transform: [{ translateX: -9 }, { rotate: "-16deg" }],
  },
  ice: {
    backgroundColor: c.thinGlass,
    transform: [{ translateX: 8 }, { translateY: -5 }, { rotate: "12deg" }],
  },
  brand: { borderRadius: 28, boxShadow: "0 8px 18px " + c.shade },
  moon: {
    position: "absolute",
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.glass,
    borderWidth: 1,
    borderColor: c.rim,
    boxShadow: "0 4px 14px " + c.shade,
  },
  shell: { left: 3, top: "53%", transform: [{ rotate: "-7deg" }] },
  talk: { right: 15, top: "18%" },
  stack: { right: 57, top: "77%", height: 29, width: 29 },
  star: {
    position: "absolute",
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.white,
  },
}));
