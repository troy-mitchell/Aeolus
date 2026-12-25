import { View } from "react-native";
import { shortcuts } from "../../../client/keys.js";
import { tr } from "../../../client/text.js";
import { seek, useShortcuts } from "../keys";
import { useActions, useSession } from "../session";
import { fold, Sheet, Text, themed, usePanels } from "../ui";
import { mono } from "../ui/platform";

/**
 * The keys that work everywhere. The screen mounts this, and so does a project
 * that is `floating` above it. The topmost of them answers.
 */
export function useEverywhere(floating = false) {
  const { drawer, go, land, place, show, state } = useActions();
  const { docked, shown } = usePanels().left;
  const open = useSession((s) => !!s.drawer);
  useShortcuts({
    inbox() {
      const there = place().page === "inbox" && !floating && !open;
      if (!there) go("inbox");
      return !there;
    },
    usage() {
      if (!state().quotaEnabled) return false;
      show("Usage");
      return true;
    },
    projects() {
      if (floating) land();
      if (!docked) drawer("left");
      else if (!shown) fold?.("left", false);
      seek("projects");
      return true;
    },
    search() {
      show("Search");
      return true;
    },
    keys() {
      show("Shortcuts");
      return true;
    },
  });
}

/** Every key that works. */
export function Shortcuts({ close }: { close: () => void }) {
  const styles = useStyles();
  const single = useSession((s) => s.preferences.keys);
  return (
    <Sheet title={tr("Keyboard shortcuts")} onClose={close}>
      <Text kind="small">
        {single
          ? tr("Keys without Ctrl work while no text field has the focus.")
          : tr("Single-key shortcuts are off. Turn them on in the settings.")}
      </Text>
      {shortcuts(single).map(({ key, title, rows }) => (
        <View key={key} style={styles.group}>
          <Text kind="label" accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {rows.map((row) => (
            <View key={row.name} testID={"key-" + row.name} style={styles.row}>
              <Text style={styles.label}>{row.label}</Text>
              <View style={styles.key}>
                <Text kind="small" tone="ink" style={styles.letter}>
                  {row.key}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ))}
    </Sheet>
  );
}

const useStyles = themed((c) => ({
  group: { gap: 4 },
  title: { fontWeight: "600" },
  row: {
    minHeight: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 18,
  },
  label: { flexShrink: 1 },
  key: {
    minWidth: 26,
    alignItems: "center",
    paddingHorizontal: 7,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: c.edge,
    borderRadius: 6,
    backgroundColor: c.soft,
  },
  letter: { fontFamily: mono },
}));
