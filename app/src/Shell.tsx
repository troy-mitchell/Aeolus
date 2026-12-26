import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { Animated, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { identity } from "../../client/appearance.js";
import { header, panelButton, windowTitle } from "../../client/navigation.js";
import { tr } from "../../client/text.js";
import { exists, same } from "../../client/trail.js";
import { useHint } from "./keys";
import { Shown } from "./place";
import { Actions } from "./screens/Actions";
import { Activity } from "./screens/Activity";
import { ArchivedConversation } from "./screens/ArchivedConversation";
import { AttemptDetail } from "./screens/AttemptDetail";
import { Conversation } from "./screens/Conversation";
import { ConversationName } from "./screens/ConversationName";
import { ConversationSettings } from "./screens/ConversationSettings";
import { Decision } from "./screens/Decision";
import { DeleteConversation } from "./screens/DeleteConversation";
import { Float } from "./screens/Float";
import { History } from "./screens/History";
import { Offline } from "./screens/Offline";
import { Inbox } from "./screens/Inbox";
import { JobMessage } from "./screens/JobMessage";
import { Navigator, SearchButton } from "./screens/Navigator";
import { NewProject } from "./screens/NewProject";
import { Writing } from "./screens/PhoneDock";
import { Search } from "./screens/Search";
import { Settings } from "./screens/Settings";
import { Shortcuts, useEverywhere } from "./screens/Shortcuts";
import { Usage } from "./screens/Usage";
import { UsageStrip } from "./screens/UsageStrip";
import {
  Still,
  useActions,
  useSession,
  type OpenSheet,
  type Page,
  type Sheets,
  type View as Session,
} from "./session";
import {
  headerHeight,
  touch,
  SubjectMark,
  fold,
  IconButton,
  MenuPlace,
  PanelButton,
  Panels,
  Resumed,
  themed,
  useBack,
  useFloating,
  usePanels,
  useReducedMotion,
} from "./ui";
import { move, stands } from "./ui/motion";
import { useWindowTitle } from "./trail";

const pages: Record<Exclude<Page, "chat">, ComponentType> = {
  inbox: Inbox,
  settings: Settings,
};
const sheets: {
  [Name in keyof Sheets]: ComponentType<Sheets[Name] & { close: () => void }>;
} = {
  Actions,
  ArchivedConversation,
  Decision,
  DeleteConversation,
  ConversationSettings,
  NewProject,
  Search,
  AttemptDetail,
  History,
  JobMessage,
  Usage,
  Shortcuts,
};

/** Header, side panels, the current page, what floats and the open sheets. */
export function Shell() {
  const {
    left: { docked },
  } = usePanels();
  const [writing, setWriting] = useState(false);
  const place = useShown(!docked);
  const drawer = useSession((s) => s.drawer);
  const open = useSession((s) => s.sheets);
  const actions = useActions();
  useBack(
    useSession((s) => s.returns),
    actions.back,
  );
  const float = useSession((s) => s.float);
  const floating = useFloating();
  const still = useBelow(floating);
  useEverywhere();
  const Screen = place.page === "chat" ? Conversation : pages[place.page];
  return (
    <Panels
      left={<Navigator />}
      right={
        <Still still={still}>
          <Activity />
        </Still>
      }
      names={{ left: tr("Projects"), right: tr("Activity") }}
      open={drawer}
      onOpen={actions.drawer}
    >
      <Main>
        <Header writing={writing} />
        <Offline />
        <Writing.Provider value={setWriting}>
          <Shown.Provider value={place}>
            <Resumed.Provider value={place.returned}>
              <Entering
                key={
                  place.page === "chat" ? "chat/" + place.subject : place.page
                }
                aside={docked ? 0 : place.returned ? -SHIFT : SHIFT}
                leaving={place.leaving}
                below={floating}
              >
                <Still still={still}>
                  <Screen />
                </Still>
              </Entering>
            </Resumed.Provider>
          </Shown.Provider>
        </Writing.Provider>
      </Main>
      {float && <Float {...float} />}
      {open.map((sheet) => (
        <OpenedSheet key={sheet.key} sheet={sheet} />
      ))}
    </Panels>
  );
}

/**
 * What is below a floating project stands still until that is out of sight.
 * Otherwise each snapshot would lay out a long console that nobody can use,
 * and closing would wait for it. A link to one of its messages ends this at
 * once.
 */
function useBelow(floating: boolean) {
  return useCallback(
    (next: Session, shown: Session) =>
      !!next.float ||
      (floating &&
        next.subject === shown.subject &&
        next.entry === shown.entry),
    [floating],
  );
}

/** How far a new screen slides in, towards the way back or away from it. */
const SHIFT = 18;
// How long to wait for what closes above the screen. The drawer is out of
// sight some time before it stands still.
const DRAWER = 180;
const SHEET = 220;
/** How much of a screen is seen while it waits to be replaced or starts. */
const DIM = 0.35;

/**
 * The place on the screen. Drawing a conversation keeps a phone busy, and
 * then a drawer or a sheet that closes at the same time would not move but
 * vanish. So it closes first, while the header already names the next place.
 */
function useShown(waits: boolean): Shown {
  const next = useSession(({ page, subject, entry, returned }) => ({
    page,
    subject,
    entry,
    returned,
  }));
  const cover = useSession((s) =>
    s.drawer ? DRAWER : s.sheets.length ? SHEET : 0,
  );
  const before = useRef(0);
  const still = useReducedMotion();
  const [turn, setTurn] = useState({ next, shown: next, wait: 0 });
  // An archived or deleted conversation has nothing left to show. It leaves
  // at once, while its reader's place can still be written down.
  const gone = useSession((s) => !exists(s.state, turn.shown));
  if (turn.next !== next || (gone && turn.shown !== next)) {
    const stays = !gone && !still && waits && !same(turn.shown, next);
    const wait = stays ? before.current : 0;
    setTurn({ next, shown: wait ? turn.shown : next, wait });
  }
  useEffect(() => {
    before.current = cover;
  });
  useEffect(() => {
    if (turn.shown === turn.next) return;
    const timer = setTimeout(
      () => setTurn({ ...turn, shown: turn.next }),
      turn.wait,
    );
    return () => clearTimeout(timer);
  }, [turn]);
  return useMemo(
    () => ({ ...turn.shown, leaving: turn.shown !== turn.next }),
    [turn],
  );
}

/**
 * Brings a screen in, except the first one and one that floated until now. One
 * that leaves only turns pale, so that there is always something behind the
 * drawer that closes.
 */
function Entering(props: {
  /** Where it comes from, in points to the right. */
  aside: number;
  leaving: boolean;
  /** Something floats above it. */
  below: boolean;
  children: ReactNode;
}) {
  const { aside, leaving, below } = props;
  const rest = useRef(!started || below || stands()).current;
  const place = useRef(new Animated.Value(rest ? 0 : aside)).current;
  const opacity = useRef(new Animated.Value(rest ? 1 : DIM)).current;
  useEffect(() => {
    started = true;
    move(place, 0, "settle");
  }, [place]);
  useEffect(
    () => move(opacity, leaving ? DIM : 1, "appear"),
    [leaving, opacity],
  );
  return (
    <Animated.View
      testID={leaving ? "leaving" : undefined}
      pointerEvents={leaving ? "none" : "auto"}
      style={[styles.fill, { opacity, transform: [{ translateX: place }] }]}
    >
      {props.children}
    </Animated.View>
  );
}
// Whether the app has shown a screen.
let started = false;

function OpenedSheet({ sheet }: { sheet: OpenSheet }) {
  const { hide } = useActions();
  const Content = sheets[sheet.name] as ComponentType<object>;
  return <Content {...sheet.params} {...{ close: () => hide(sheet.key) }} />;
}

// The panels keep clear of the sides themselves while they are docked.
function Main({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const { left, right } = usePanels();
  return (
    <View
      style={{
        flex: 1,
        paddingLeft: left.shown ? 0 : insets.left,
        paddingRight: right.shown ? 0 : insets.right,
      }}
    >
      {children}
    </View>
  );
}

const headerGap = 4;

function Header({ writing }: { writing: boolean }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const panels = usePanels();
  const actions = useActions();
  const page = useSession((s) => s.page);
  const subject = useSession((s) => s.subject);
  const working = useSession((s) => header(s.state, s.page, s.subject).working);
  const away = page !== "chat" || subject !== "main";
  const projects = useSession((s) => panelButton(s.state, away));
  const hint = useHint("projects");
  // What waits elsewhere. A page of its own says it itself.
  const badge =
    page === "chat" && projects.badge
      ? {
          text: projects.badge.text,
          tone: projects.badge.urgent ? ("amber" as const) : ("muted" as const),
        }
      : undefined;
  useWindowTitle(useSession((s) => windowTitle(s.state, s.page, s.subject)));
  const mark = useSession((s) => {
    const match =
      s.page === "chat" && s.state.subjects.find((row) => row.id === s.subject);
    return match ? identity(match) : undefined;
  });
  const phone = panels.phone;
  const secondary = page !== "chat";
  const dock = phone && page === "chat" && !writing;
  const large = panels.left.docked;
  const search = fold && large && !panels.left.shown;
  const compact = phone && writing && !away;
  const edge = compact ? 4 : phone ? 10 : 6;
  // Let the title and the usage share what is left after the menu, the
  // panel buttons and search. Opening Write moves two buttons up here.
  const { width } = useWindowDimensions();
  const { left, right } = panels;
  const buttons =
    1 +
    Number(!dock && !left.shown) +
    Number(!dock && !right.shown) +
    Number(!!search);
  const room =
    width -
    (left.shown ? left.width : insets.left) -
    (right.shown ? right.width : insets.right) -
    2 * edge -
    buttons * (touch + headerGap) -
    headerGap;
  return (
    <View
      style={[
        styles.header,
        {
          paddingHorizontal: edge,
          paddingTop: insets.top,
          minHeight:
            insets.top + (large ? headerHeight.desktop : headerHeight.compact),
        },
      ]}
    >
      {/* All else is a step from the console. Beside the list of projects
          nothing has gone away. */}
      {away && !panels.left.docked && !(secondary && phone) ? (
        <IconButton
          id="back"
          glass
          label={page === "chat" ? projects.label : tr("Back")}
          icon="back"
          badge={badge}
          onPress={actions.back}
        />
      ) : (
        !dock &&
        !(secondary && phone) && (
          <PanelButton
            side="left"
            id="projects"
            label={projects.label}
            shortcut={hint}
            icon="menu"
            badge={badge}
            onDrawer={() => actions.drawer("left")}
          />
        )
      )}
      {mark && large && <SubjectMark mark={mark} size={40} />}
      <View style={[styles.names, panels.left.shown && styles.aside]}>
        <ConversationName
          page={page}
          subject={subject}
          dock={dock}
          compact={compact}
        />
      </View>
      {page === "chat" && subject === "main" && (
        <UsageStrip room={room} compact={compact} />
      )}
      {/* The panel has it while it is a drawer, and always in the app. */}
      {search && <SearchButton compact />}
      {page === "inbox" && !panels.right.shown && (
        <IconButton
          glass
          id="header-history"
          label={tr("Activity history")}
          icon="history"
          onPress={() => actions.show("History")}
        />
      )}
      <MenuPlace>
        <IconButton
          glass
          id="more"
          label={tr("Actions")}
          icon="more"
          onPress={() => actions.show("Actions")}
        />
      </MenuPlace>
      {secondary && large && (
        <IconButton
          glass
          id="close-page"
          icon="close"
          label={tr("Back")}
          onPress={actions.back}
        />
      )}
      {!dock && (!secondary || panels.right.docked) && (
        <PanelButton
          side="right"
          id="activity"
          label={
            working
              ? tr("Show activity") + " · " + tr("Running")
              : tr("Show activity")
          }
          icon="pulse"
          mark={working ? "green" : undefined}
          onDrawer={() => actions.drawer("right")}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
const useStyles = themed(() => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: headerGap,
  },
  names: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  aside: { paddingLeft: 1 },
}));
