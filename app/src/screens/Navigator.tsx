import { memo, useMemo, useRef, useState, type ComponentRef } from "react";
import { SectionList, useWindowDimensions, View } from "react-native";
import {
  links,
  pending,
  sidebar,
  withInbox,
  type Group,
  type Link,
  type Session,
} from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useHint } from "../keys";
import { useActions, useSession, type Page } from "../session";
import {
  headerHeight,
  Chevron,
  Brand,
  Frost,
  currentRow,
  Dot,
  Icon,
  IconButton,
  PanelButton,
  Press,
  radius,
  Row,
  SubjectMark,
  Text,
  themed,
  touch,
  useDark,
  usePanels,
} from "../ui";
import { stands } from "../ui/motion";
import { PhoneDock } from "./PhoneDock";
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
  const { phone, gutter, left } = usePanels();
  const { docked } = left;
  const { height, fontScale } = useWindowDimensions();
  const short = height < 520;
  const inbox = useSession((s) => s.page === "inbox");
  const pages = useSession((s) => links(s.state, s.page, s.subject));
  const groups = useSession((s) => sidebar(s.state, s.page, s.subject));
  // The panel keeps this while it is closed, and nothing else does.
  const [archive, setArchive] = useState(false);
  const [expanded, setExpanded] = useState<"needs" | "unread">();
  const sections = useMemo(
    () =>
      withInbox(groups, expanded).map((group) =>
        group.key === "archived" && !archive ? { ...group, data: [] } : group,
      ),
    [groups, expanded, archive],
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
  const link = ({ key, label, icon, current }: Link) => {
    const onPress = () =>
      key === "usage"
        ? show("Usage")
        : visit(key === "main" ? "chat" : (key as Page));
    // Leave room for the list on a short screen, even with large text.
    if (short && key !== "main")
      return (
        <Press
          key={key}
          id={key + "-link"}
          accessibilityRole="button"
          accessibilityLabel={label}
          tip={label}
          {...currentRow(current)}
          onPress={onPress}
          fill={current ? "selected" : "none"}
          style={[styles.compact, current && styles.active]}
        >
          <Icon name={icon} tone="mid" />
          {left.width >= 330 * fontScale && (
            <Text lines={1} style={styles.shrink}>
              {label}
            </Text>
          )}
        </Press>
      );
    return (
      <Row
        key={key}
        id={key + "-link"}
        icon={icon}
        title={label}
        selected={current}
        low={docked}
        onPress={onPress}
      />
    );
  };
  useListKeys(pages, sections);
  const [main, ...others] = pages;
  const settings = others.pop();
  return (
    <View style={[styles.panel, { paddingHorizontal: gutter }]}>
      <View style={[styles.brand, docked && styles.tall]}>
        <View style={styles.name}>
          {!phone && <Brand size={32} />}
          <Text kind={phone ? "hero" : "title"} lines={1} style={styles.shrink}>
            {phone ? tr("Projects") : "Aeolus"}
          </Text>
        </View>
        {phone && <SearchButton compact />}
        {!phone && (
          <IconButton
            glass
            id="new-project"
            label={tr("New project")}
            icon="new"
            onPress={() => show("NewProject")}
          />
        )}
        <PanelButton
          close
          side="left"
          id="hide-projects"
          label={tr("Hide sidebar")}
          icon={phone ? "close" : "menu"}
          onDrawer={() => drawer(undefined)}
        />
      </View>
      {!phone && <SearchButton />}
      {!phone && link(main)}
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
          <>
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
            {section.counts && (
              <View style={!docked && styles.paper}>
                {section.counts.map(({ key, count, label }) => {
                  const tone = key === "needs" ? "amber" : "accent";
                  return (
                    <Press
                      key={key}
                      id={"summary-" + key}
                      accessibilityRole="button"
                      accessibilityLabel={label + " " + count}
                      aria-expanded={expanded === key}
                      style={[
                        styles.summary,
                        expanded === key && styles.active,
                      ]}
                      fill={expanded === key ? "selected" : "none"}
                      onPress={() =>
                        setExpanded(expanded === key ? undefined : key)
                      }
                    >
                      <Icon
                        name={key === "needs" ? "question" : "mail"}
                        size={18}
                        tone={tone}
                      />
                      <Text kind="label" style={styles.grow}>
                        {label}
                      </Text>
                      <Text kind="label" tone={tone}>
                        {count}
                      </Text>
                    </Press>
                  );
                })}
              </View>
            )}
          </>
        )}
        renderItem={({ item, index, section }) => (
          <View
            style={
              !docked && [
                styles.grouped,
                index === 0 && styles.first,
                index === section.data.length - 1 && styles.last,
              ]
            }
          >
            <SessionRow session={item} low={docked} />
          </View>
        )}
        renderSectionFooter={({ section }) =>
          section.key === "archived" ||
          section.data.length ||
          (section.counts && !expanded) ? null : (
            <Text kind="small" style={styles.empty}>
              {section.counts ? tr("All caught up") : section.empty}
            </Text>
          )
        }
      />
      <View
        style={[
          styles.foot,
          !docked && styles.paper,
          !docked && styles.separate,
        ]}
      >
        {!short && others.map(link)}
        <View style={styles.line}>
          {short && others.map(link)}
          {short ? (
            settings && link(settings)
          ) : (
            <View style={styles.grow}>{settings && link(settings)}</View>
          )}
          <IconButton
            id="theme"
            label={dark ? tr("Light") : tr("Dark")}
            icon={dark ? "sun" : "moon"}
            onPress={() => setTheme(dark ? "light" : "dark")}
          />
        </View>
      </View>
      {phone && (
        <PhoneDock
          tab="left"
          action={{
            id: "new-project",
            label: tr("New"),
            hint: tr("New project"),
            icon: "add",
            onPress: () => show("NewProject"),
          }}
        />
      )}
    </View>
  );
}

/** In the header if the docked panel can be hidden, otherwise in the panel. */
export function SearchButton({ compact = false }: { compact?: boolean }) {
  const { show } = useActions();
  const shortcut = useHint("search");
  const styles = useStyles();
  if (!compact)
    return (
      <Press
        id="search-projects"
        accessibilityRole="button"
        accessibilityLabel={tr("Search")}
        tip={shortcut ? `${tr("Search")} (${shortcut})` : tr("Search")}
        onPress={() => show("Search")}
        style={styles.search}
        fill="solid"
      >
        <Frost thin />
        <Icon name="search" size={16} tone="mid" />
        <Text tone="mid" style={styles.grow}>
          {tr("Search")}
        </Text>
        {shortcut && (
          <Text tone="mid" kind="small">
            {shortcut}
          </Text>
        )}
      </Press>
    );
  return (
    <IconButton
      glass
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
      {(!onPress || unfolded !== undefined) && (
        <Text kind="small">{group.count}</Text>
      )}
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
      fill={current ? "selected" : "none"}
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
  const { key, title, current, notice, ...row } = props.session;
  const { delegation, status, shortcut } = row;
  const describe = (s: Session) =>
    [
      s.label,
      s.status?.reason ?? s.status?.label,
      s.archived,
      s.notice?.text,
      s.hint,
    ]
      .filter(Boolean)
      .join(" · ");
  function press({ question, archived, open: place }: Session) {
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
    <View style={styles.line}>
      <View style={styles.grow}>
        <Row
          id={key}
          title={title}
          detail={
            notice?.text ??
            row.archived ??
            status?.reason ??
            (!props.low ? row.directory : undefined)
          }
          label={describe(props.session)}
          selected={current}
          low={props.low}
          oneLine={props.low && !notice && !row.archived && !status?.reason}
          leading={
            notice ? (
              <NoticeMark mark={notice.mark} />
            ) : (
              row.mark && (
                <SubjectMark mark={row.mark} size={props.low ? 31 : 37} />
              )
            )
          }
          trailing={
            <>
              {!!row.folder && (props.low || notice) && (
                <Text kind="small" lines={1} style={styles.folder}>
                  {row.folder}
                </Text>
              )}
              {delegation && <Undelegated finishing={delegation.finishing} />}
              {status &&
                (status.waiting ? (
                  <Icon name="clock" size={15} tone="muted" />
                ) : (
                  <View style={styles.live}>
                    <Dot tone="live" />
                  </View>
                ))}
            </>
          }
          onPress={() => press(props.session)}
        />
      </View>
      {shortcut?.notice && (
        <Press
          id={shortcut.key}
          accessibilityRole="button"
          accessibilityLabel={describe(shortcut)}
          tip={describe(shortcut)}
          onPress={() => press(shortcut)}
          style={styles.shortcut}
        >
          <NoticeMark mark={shortcut.notice.mark} />
        </Press>
      )}
    </View>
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
  panel: { flex: 1 },
  tall: { minHeight: headerHeight.desktop },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderRadius: 24,
    minHeight: touch,
    paddingHorizontal: 15,
    paddingVertical: 7,
    marginBottom: 10,
  },
  grouped: {
    backgroundColor: c.paper,
    paddingVertical: 1,
    paddingHorizontal: 5,
  },
  first: {
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    paddingTop: 5,
  },
  last: {
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
    paddingBottom: 5,
  },
  live: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.positive,
  },
  separate: { marginTop: 10 },
  paper: {
    backgroundColor: c.paper,
    borderRadius: radius.card,
    paddingHorizontal: 6,
    paddingBottom: 6,
    borderTopWidth: 0,
  },
  brand: {
    minHeight: headerHeight.compact,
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
    paddingLeft: 8,
  },
  shrink: { flexShrink: 1 },
  list: { flex: 1, marginTop: 5 },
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
  low: { minHeight: Math.max(36, line) },
  label: { fontWeight: "600" },
  active: { backgroundColor: c.selected },
  empty: { paddingHorizontal: 11, paddingBottom: 6 },
  summary: {
    minHeight: 46,
    paddingHorizontal: 14,
    alignItems: "center",
    gap: 12,
    flexDirection: "row",
    borderRadius: radius.control,
  },
  shortcut: {
    minHeight: touch,
    width: touch,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: touch / 2,
  },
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
  foot: { paddingTop: 9, borderTopWidth: 1, borderTopColor: c.line },
  compact: {
    flex: 1,
    flexDirection: "row",
    justifyContent: "center",
    minHeight: touch,
    alignItems: "center",
    gap: 6,
    borderRadius: radius.pill,
  },
  line: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1 },
}));
