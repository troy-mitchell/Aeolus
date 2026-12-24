import { SidePage } from "./SidePage";
import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  inbox,
  type InboxRow,
  type InboxSection,
} from "../../../client/decision.js";
import { identity } from "../../../client/appearance.js";
import { tr, number } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  SubjectMark,
  CompactButton,
  Dot,
  Empty,
  Icon,
  LiveRows,
  Press,
  radius,
  Text,
  themed,
  usePanels,
} from "../ui";

/** What waits for the user and what is new. */
export function Inbox() {
  const sections = useSession((s) => inbox(s.state));
  return (
    <SidePage id="inbox">
      {!!sections.length && <Summary sections={sections} />}
      <LiveRows
        rows={sections}
        empty={<Empty icon="inbox" title={tr("All caught up")} />}
      >
        {(section) => <Notices section={section} />}
      </LiveRows>
    </SidePage>
  );
}

function Summary({ sections }: { sections: InboxSection[] }) {
  const styles = useStyles();
  const count = (key: string) =>
    number(sections.find((section) => section.key === key)?.rows.length ?? 0);
  return (
    <View style={styles.summary}>
      <View style={styles.stat}>
        <View style={styles.caption}>
          <Icon name="question" size={16} tone="amber" />
          <Text kind="small" tone="mid" style={styles.shrink}>
            {tr("Needs you")}
          </Text>
        </View>
        <Text kind="hero" testID="total-needs">
          {count("needs")}
        </Text>
      </View>
      <View style={styles.stat}>
        <View style={styles.caption}>
          <Icon name="mail" size={16} tone="accent" />
          <Text kind="small" tone="mid" style={styles.shrink}>
            {tr("Unread")}
          </Text>
        </View>
        <Text kind="hero" testID="total-unread">
          {count("unread")}
        </Text>
      </View>
    </View>
  );
}

const Notices = memo(function Notices({ section }: { section: InboxSection }) {
  const styles = useStyles();
  const { submit } = useActions();
  const [busy, setBusy] = useState(false);
  const { key, label, rows, all } = section;
  async function settle() {
    setBusy(true);
    for (const { path, body } of all?.requests ?? [])
      if (!(await submit(path, body))) break;
    setBusy(false);
  }
  return (
    <View testID={"inbox-" + key} style={styles.section}>
      <View style={styles.head}>
        <Text
          accessibilityRole="header"
          kind="small"
          tone="mid"
          style={styles.heading}
        >
          {label}
        </Text>
        {(all || busy) && (
          <CompactButton
            id={"all-" + key}
            label={tr("Mark all read")}
            busy={busy}
            onPress={() => void settle()}
          />
        )}
      </View>
      <View style={styles.paper}>
        <LiveRows rows={rows}>
          {(row, i) => <Notice row={row} first={!i} waits={busy} />}
        </LiveRows>
      </View>
    </View>
  );
});

function ProjectGlyph({ subject }: { subject: string }) {
  const mark = useSession(({ state }) => {
    const match = state.subjects.find((s) => s.id === subject);
    return match && identity(match);
  });
  return mark ? (
    <SubjectMark mark={mark} size={36} />
  ) : (
    <Icon name="wind" tone="mid" />
  );
}

const Notice = memo(function Notice(props: {
  row: InboxRow;
  first: boolean;
  /** All of them are on their way. */
  waits: boolean;
}) {
  const styles = useStyles();
  const { peek, show, submit } = useActions();
  const wide = usePanels().left.docked;
  const [busy, setBusy] = useState<string>();
  const { key, mark, title, source, text, time, label, ...row } = props.row;
  const { decide, actions } = row;
  function press() {
    if (decide) show("Decision", { id: decide.id });
    else peek(row.open.subject, row.open.entry, true);
  }
  async function send(key: string, path: string, body: object) {
    setBusy(key);
    await submit(path, body);
    setBusy(undefined);
  }
  const from = source && (
    <View style={styles.source}>
      <AgentMark agent={source.agent} size={13} />
      <Text kind="small" lines={1} style={styles.shrink}>
        {source.text}
      </Text>
    </View>
  );
  const buttons = actions.length > 0 && (
    <View style={styles.actions}>
      {actions.map(({ key: action, label, primary, request }) => (
        <CompactButton
          key={action}
          id={action + "-" + key}
          kind={primary ? "primary" : "default"}
          label={label}
          busy={busy === action}
          disabled={!!busy || (props.waits && !!request)}
          onPress={() =>
            request ? void send(action, request.path, request.body) : press()
          }
        />
      ))}
    </View>
  );
  return (
    <View style={[styles.item, !props.first && styles.next]}>
      {/* The whole row opens it. Only the buttons lie above this. */}
      <Press
        id={"item-" + key}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={press}
        style={styles.target}
      />
      <View
        pointerEvents="none"
        aria-hidden
        style={[styles.mark, props.row.mark !== "unread" && styles.symbol]}
      >
        {mark === "unread" ? (
          <Dot tone="accent" />
        ) : (
          <ProjectGlyph subject={row.open.subject} />
        )}
      </View>
      <View pointerEvents="box-none" style={styles.body}>
        <View pointerEvents="none" aria-hidden style={styles.text}>
          <View style={[styles.line, wide ? styles.center : styles.wrap]}>
            <Text
              kind="label"
              lines={wide ? 1 : 2}
              style={[styles.title, !wide && styles.long]}
            >
              {title}
            </Text>
            {mark !== "unread" && (
              <Icon
                name={mark === "quiet" ? "clock" : mark}
                tone="amber"
                size={15}
              />
            )}
            {wide && from}
            {wide && <View style={styles.fill} />}
            <Text kind="small" style={styles.time}>
              {time}
            </Text>
          </View>
          {!!text && (
            <Text tone="mid" lines={2}>
              {text}
            </Text>
          )}
        </View>
        {!wide && (from || buttons) && (
          <View
            pointerEvents="box-none"
            style={[styles.foot, buttons ? styles.raised : styles.alone]}
          >
            <View pointerEvents="none" aria-hidden style={styles.origin}>
              {from}
            </View>
            {buttons}
          </View>
        )}
      </View>
      {wide && buttons && <View style={styles.beside}>{buttons}</View>}
    </View>
  );
});

const useStyles = themed((c) => ({
  summary: { flexDirection: "row", gap: 12 },
  stat: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 18,
    paddingVertical: 15,
    backgroundColor: c.paper,
    borderRadius: radius.card,
    gap: 3,
  },
  caption: { flexDirection: "row", alignItems: "center", gap: 7 },
  section: { gap: 5, paddingBottom: 12 },
  paper: {
    backgroundColor: c.paper,
    borderRadius: radius.card,
    paddingHorizontal: 18,
    paddingVertical: 4,
  },
  head: {
    paddingHorizontal: 16,
    minHeight: 26,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  heading: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
  fill: { flex: 1 },
  shrink: { flexShrink: 1 },
  item: { flexDirection: "row", gap: 11, paddingVertical: 10 },
  next: { borderTopWidth: 1, borderTopColor: c.line },
  target: {
    ...StyleSheet.absoluteFill,
    marginHorizontal: -8,
    borderRadius: radius.control,
  },
  // Beside the first line.
  symbol: { width: 36, height: 36, marginTop: 3 },
  mark: {
    width: 10,
    height: 21,
    alignItems: "center",
    justifyContent: "center",
  },
  body: { flex: 1, minWidth: 0 },
  text: { gap: 3 },
  line: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  center: { alignItems: "center" },
  // A large font moves the time below the title, and the buttons below the
  // source.
  wrap: { flexWrap: "wrap" },
  long: { flexGrow: 1, flexBasis: 120 },
  origin: { flexGrow: 1, flexShrink: 1, flexBasis: 110 },
  title: { flexShrink: 1, fontWeight: "600" },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  source: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  foot: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    columnGap: 8,
  },
  // The visible part of a button ends as far from the line as the title.
  raised: { marginBottom: -5 },
  alone: { marginTop: 3 },
  beside: { alignSelf: "center", marginVertical: -5 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 6,
  },
}));
