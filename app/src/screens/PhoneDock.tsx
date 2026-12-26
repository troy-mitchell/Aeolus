import { createContext, useContext, useLayoutEffect } from "react";
import { View } from "react-native";
import { header, panelButton } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  ButtonBadge,
  currentRow,
  Dot,
  Frost,
  Glass,
  Icon,
  Press,
  Text,
  themed,
  touch,
} from "../ui";
import { controls } from "../ui/platform";

/** While the dock turns into a composer, keep both panels available in the
 * header. The next conversation has its own field and its own focus. */
export const Writing = createContext<(active: boolean) => void>(() => {});
export function useWriting(active: boolean) {
  const report = useContext(Writing);
  useLayoutEffect(() => {
    report(active);
    return () => report(false);
  }, [report, active]);
}

type Tab = "left" | "chat" | "right";
type Action = {
  id: string;
  label: string;
  hint?: string;
  icon: string;
  onPress: () => void;
};

/** In a conversation the last control is the live message field, supplied
 * by Composer. On either panel it is the local primary action. */
export function PhoneDock({ tab, action }: { tab: Tab; action?: Action }) {
  const { drawer, open } = useActions();
  const styles = useStyles();
  const working = useSession(
    ({ state, subject }) => header(state, "chat", subject).working,
  );
  const main = useSession((s) => s.page === "chat" && s.subject === "main");
  const projects = useSession((s) => panelButton(s.state));
  const links = [
    { key: "left", id: "projects", icon: "panels", label: tr("Projects") },
    { key: "chat", id: "to-console", icon: "chat", label: tr("Console") },
    { key: "right", id: "activity", icon: "pulse", label: tr("Activity") },
  ] as const;
  return (
    <View
      style={[styles.row, action ? styles.foot : styles.inline]}
      testID={"dock-" + tab}
    >
      <Glass style={styles.tabs}>
        {links.map(({ key, id, label, icon }) => {
          const chosen = key === tab;
          const title =
            key === "right"
              ? tr("Show activity") + (working ? " · " + tr("Running") : "")
              : key === "left" ? projects.label : label;
          return (
            <Press
              key={key}
              id={
                tab === "chat"
                  ? id
                  : tab === "left" && key === "chat"
                    ? "main-link"
                    : tab + "-" + id
              }
              accessibilityRole="button"
              accessibilityLabel={title}
              {...currentRow(chosen)}
              {...(key !== "chat" && controls(key, chosen))}
              onPress={() => {
                if (key === "chat") {
                  if (main) drawer();
                  else open("main");
                } else if (chosen) drawer();
                else drawer(key);
              }}
              fill={chosen ? "selected" : "none"}
              style={[styles.tab, chosen && styles.chosen]}
            >
              <View>
                <Icon name={icon} size={21} tone={chosen ? "ink" : "body"} />
                {key === "right" && working && (
                  <View style={styles.dot}>
                    <Dot tone="live" />
                  </View>
                )}
              </View>
              {key === "left" && tab === "chat" && main && projects.badge && (
                <ButtonBadge id={id} text={projects.badge.text} tone={projects.badge.urgent ? "amber" : "muted"} />
              )}
              <Text
                kind="small"
                tone="ink"
                lines={1}
                style={[styles.label, chosen && styles.strong]}
              >
                {label}
              </Text>
            </Press>
          );
        })}
      </Glass>
      {action && <DockAction {...action} />}
    </View>
  );
}

function DockAction({ id, label, hint, icon, onPress }: Action) {
  const styles = useStyles();
  return (
    <Press
      id={id}
      accessibilityRole="button"
      accessibilityLabel={hint ?? label}
      onPress={onPress}
      style={styles.action}
      fill="solid"
    >
      <Frost />
      <Icon name={icon} size={22} />
      <Text kind="small" tone="ink" lines={1} style={styles.label}>
        {label}
      </Text>
    </Press>
  );
}

const useStyles = themed((c) => ({
  inline: { flex: 1 },
  row: {
    minWidth: 0,
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
  },
  foot: {
    flexShrink: 0,
    marginTop: 10,
  },
  tabs: {
    flex: 1,
    minWidth: 0,
    padding: 4,
    flexDirection: "row",
    alignItems: "stretch",
  },
  tab: {
    flex: 1,
    minWidth: touch,
    minHeight: 58,
    borderRadius: 32,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 4,
    gap: 2,
  },
  action: {
    width: 66,
    minHeight: 66,
    borderRadius: 36,
    paddingHorizontal: 7,
    paddingVertical: 6,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  label: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    letterSpacing: -0.2,
  },
  strong: { fontWeight: "600" },
  dot: { position: "absolute", top: 0, right: -7 },
  chosen: { backgroundColor: c.active },
}));
