import { memo, useMemo, useRef, useState, type ComponentRef } from "react";
import { SectionList, View } from "react-native";
import {
  links,
  pending,
  sidebar,
  type Group,
  type Link,
  type Session,
} from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useHint } from "../keys";
import { useActions, useSession, type Page } from "../session";
import {
  bar,
  Chevron,
  currentRow,
  Dot,
  fold,
  Icon,
  IconButton,
  PanelButton,
  Press,
  radius,
  Row,
  Spinner,
  SubjectMark,
  Text,
  themed,
  touch,
  useDark,
  usePanels,
} from "../ui";
import { stands } from "../ui/motion";
import { line } from "../ui/platform";
import { ListCell, useListKeys, useOpening } from "./NavigatorKeys";

/** Below the last row. */
const END = 16;

/** The left panel: the console, every project by what it does, and pages. */
export function Navigator() {
  const styles = useStyles();
  const dark = useDark();
  const { drawer, go, open, setTheme, show } = useActions();
  const opening = useOpening();
  const { docked } = usePanels().left;
  const inbox = useSession((s) => s.page === "inbox");
  const pages = useSession((s) => links(s.state, s.page, s.subject));
  const groups = useSession((s) => sidebar(s.state, s.page, s.subject));
  // The panel keeps this while it is closed, and nothing else does.
  const [archive, setArchive] = useState(false);
  const sections = useMemo(
    () =>
      groups.map((group) => ({
        ...group,
        data: group.key === "archived" && !archive ? [] : group.rows,
      })),
    [groups, archive],
  );
  const visit = (page: Page) =>
    opening({ page, subject: "main" }, () =>
      page === "chat" ? open("main") : go(page),
    );
  // The archive opens at the end of the list, often below the edge. Bring in
  // as many of its rows as fit below the heading.
  const list =
    useRef<
      ComponentRef<typeof SectionList<Session, (typeof sections)[number]>>
    >(null);
  const folded = useRef({ height: 0, heading: 0, opens: false }).current;
  function reveal(_: number, height: number) {
    if (folded.opens)
      // The list stops at its end by itself.
      list.current?.getScrollResponder()?.scrollTo({
        y: folded.height - END - folded.heading,
        animated: !stands(),
      });
    folded.height = height;
    folded.opens = false;
  }
  const link = ({ key, label, icon, current }: Link) => (
    <Row
      key={key}
      id={key + "-link"}
      icon={icon}
      title={label}
      selected={current}
      low={docked}
      onPress={() =>
        key === "usage"
          ? show("Usage")
          : visit(key === "main" ? "chat" : (key as Page))
      }
    />
  );
  useListKeys(pages, sections);
  const [main, ...others] = pages;
  const settings = others.pop();
  return (
    <View style={styles.panel}>
      <View style={styles.brand}>
        {/* Where the header has the button that opened the panel. */}
        <PanelButton
          close
          side="left"
          id="hide-projects"
          label={tr("Hide sidebar")}
          icon="menu"
          onDrawer={() => drawer(undefined)}
        />
        <View style={styles.name}>
          <Icon name="wind" size={23} />
          <Text kind="title" lines={1} style={styles.shrink}>
            Aeolus
          </Text>
        </View>
        {!(fold && docked) && <SearchButton />}
        <IconButton
          id="new-project"
          label={tr("New project")}
          icon="new"
          onPress={() => show("NewProject")}
        />
      </View>
      {link(main)}
      <SectionList
        ref={list}
        testID="project-list"
        style={styles.list}
        contentContainerStyle={styles.rows}
        sections={sections}
        keyExtractor={(row) => row.key}
        stickySectionHeadersEnabled={false}
        CellRendererComponent={ListCell}
        initialNumToRender={20}
        onContentSizeChange={reveal}
        renderSectionHeader={({ section }) => (
          <Heading
            group={section}
            current={inbox}
            low={docked}
            unfolded={section.key === "archived" ? archive : undefined}
            onPress={
              section.key === "inbox"
                ? () => visit("inbox")
                : section.key === "archived"
                  ? () => {
                      folded.opens = !archive;
                      setArchive(!archive);
                    }
                  : undefined
            }
            onHeight={(height) => {
              folded.heading = height;
            }}
          />
        )}
        renderItem={({ item }) => <SessionRow session={item} low={docked} />}
        renderSectionFooter={({ section }) =>
          section.rows.length ? null : (
            <Text kind="small" style={styles.empty}>
              {section.empty}
            </Text>
          )
        }
      />
      <View style={styles.foot}>
        {others.map(link)}
        <View style={styles.line}>
          <View style={styles.grow}>{settings && link(settings)}</View>
          <IconButton
            id="theme"
            label={dark ? tr("Light") : tr("Dark")}
            icon={dark ? "sun" : "moon"}
            onPress={() => setTheme(dark ? "light" : "dark")}
          />
        </View>
      </View>
    </View>
  );
}

/** In the header if the docked panel can be hidden, otherwise in the panel. */
export function SearchButton() {
  const { show } = useActions();
  const shortcut = useHint("search");
  return (
    <IconButton
      id="search-projects"
      label={tr("Search")}
      shortcut={shortcut}
      icon="search"
      onPress={() => show("Search")}
    />
  );
}

/** The heading of the inbox opens its page, that of the archive its rows. */
function Heading(props: {
  group: Pick<Group, "key" | "label" | "count">;
  current: boolean;
  low: boolean;
  /** Whether its rows show, for a group that folds. */
  unfolded?: boolean;
  onHeight: (height: number) => void;
  onPress?: () => void;
}) {
  const styles = useStyles();
  const { group, low, unfolded, onPress } = props;
  const key = useHint("inbox");
  const hint = group.key === "inbox" ? key : undefined;
  const current = props.current && group.key === "inbox";
  const content = (
    <>
      <Text kind="small" tone={current ? "ink" : "muted"} style={styles.label}>
        {group.label}
      </Text>
      <Text kind="small">{group.count}</Text>
    </>
  );
  if (!onPress)
    return (
      <View
        accessibilityRole="header"
        style={[styles.heading, low && styles.low]}
      >
        {content}
      </View>
    );
  return (
    <Press
      id={"group-" + group.key}
      tip={hint && `${group.label} (${hint})`}
      accessibilityRole="button"
      accessibilityLabel={group.label + " " + group.count}
      {...currentRow(current)}
      aria-expanded={unfolded}
      onPress={onPress}
      onLayout={({ nativeEvent: { layout } }) => {
        if (unfolded === false) props.onHeight(layout.height);
      }}
      fill={current ? "tint" : "none"}
      style={[styles.heading, low && styles.low, current && styles.active]}
    >
      {content}
      <View style={styles.grow} />
      {unfolded === undefined ? (
        <Icon name="right" size={14} tone="muted" />
      ) : (
        <Chevron open={unfolded} size={14} />
      )}
    </Press>
  );
}

const SessionRow = memo(function SessionRow(props: {
  session: Session;
  low: boolean;
}) {
  const { drawer, peek, show, state } = useActions();
  const opening = useOpening();
  const styles = useStyles();
  const { key, title, label, hint, current, notice, ...row } = props.session;
  const { archived, delegation, status, question, open: place } = row;
  function press() {
    if (archived !== undefined)
      return show("ArchivedConversation", { subject: place.id });
    if (!question)
      return opening({ page: "chat", subject: place.id }, () =>
        peek(place.id, place.entry, place.visit),
      );
    // It may have been answered since this row was drawn.
    const now = pending(state(), question);
    if (now) show("Decision", { id: now.id });
    else drawer();
  }
  return (
    <Row
      id={key}
      title={title}
      detail={notice?.text ?? status?.reason ?? archived}
      label={[
        label,
        status?.reason ?? status?.label,
        notice?.text ?? archived,
        hint,
      ]
        .filter(Boolean)
        .join(" · ")}
      selected={current}
      low={props.low}
      leading={
        notice ? (
          <NoticeMark mark={notice.mark} />
        ) : (
          row.mark && <SubjectMark mark={row.mark} size={props.low ? 30 : 34} />
        )
      }
      trailing={
        <>
          {!!row.folder && (
            <Text kind="small" lines={1} style={styles.folder}>
              {row.folder}
            </Text>
          )}
          {delegation && <Undelegated finishing={delegation.finishing} />}
          {status &&
            (status.waiting ? (
              <Icon name="clock" size={15} tone="amber" />
            ) : (
              <Spinner />
            ))}
        </>
      }
      onPress={press}
    />
  );
});

function NoticeMark({ mark }: Pick<NonNullable<Session["notice"]>, "mark">) {
  const styles = useStyles();
  return (
    <View style={styles.notice}>
      {mark === "unread" ? (
        <Dot />
      ) : (
        <Icon name={mark} size={16} tone="amber" />
      )}
    </View>
  );
}

/** Delegation is off. Half a disc while executor jobs still finish. */
function Undelegated({ finishing }: { finishing: boolean }) {
  const styles = useStyles();
  if (!finishing)
    return (
      <Text testID="off-mark" tone="amber" style={styles.off}>
        −
      </Text>
    );
  return (
    <View testID="finishing-mark" style={styles.disc}>
      <View style={styles.half} />
    </View>
  );
}

const useStyles = themed((c) => ({
  panel: { flex: 1, paddingHorizontal: 12 },
  brand: {
    minHeight: bar,
    flexDirection: "row",
    alignItems: "center",
    marginHorizontal: -6,
  },
  name: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingLeft: 6,
  },
  shrink: { flexShrink: 1 },
  list: { flex: 1, marginTop: 4 },
  rows: { paddingBottom: END },
  heading: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
    paddingHorizontal: 11,
    borderRadius: radius.control,
  },
  low: { minHeight: line },
  label: { fontWeight: "500" },
  active: { backgroundColor: c.active },
  empty: { paddingHorizontal: 11, paddingBottom: 6 },
  notice: { width: 16, alignItems: "center" },
  folder: { maxWidth: "40%" },
  off: { width: 14, textAlign: "center", fontWeight: "700" },
  disc: {
    width: 12,
    height: 12,
    marginHorizontal: 1,
    justifyContent: "flex-end",
    borderWidth: 1.5,
    borderColor: c.amber,
    borderRadius: 6,
    overflow: "hidden",
  },
  half: { height: "50%", backgroundColor: c.amber },
  foot: { paddingTop: 6, borderTopWidth: 1, borderTopColor: c.line },
  line: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
}));
