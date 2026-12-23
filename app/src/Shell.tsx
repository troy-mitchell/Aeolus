import { useMemo, type ComponentType } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { header } from "../../client/navigation.js";
import { tr } from "../../client/text.js";
import { Shown } from "./place";
import { Actions } from "./screens/Actions";
import { Activity } from "./screens/Activity";
import { AttemptDetail } from "./screens/AttemptDetail";
import { Conversation } from "./screens/Conversation";
import { ConversationSettings } from "./screens/ConversationSettings";
import { Decision } from "./screens/Decision";
import { History } from "./screens/History";
import { Inbox } from "./screens/Inbox";
import { JobMessage } from "./screens/JobMessage";
import { Navigator, SearchButton } from "./screens/Navigator";
import { NewProject } from "./screens/NewProject";
import { Search } from "./screens/Search";
import { Settings } from "./screens/Settings";
import { Usage } from "./screens/Usage";
import {
  useActions,
  useSession,
  type OpenSheet,
  type Page,
  type Sheets,
} from "./session";
import {
  bar,
  fold,
  IconButton,
  PanelButton,
  Panels,
  Text,
  themed,
  useBack,
  useCovered,
  usePanels,
  useShortcut,
  useTip,
} from "./ui";

const pages: Record<Exclude<Page, "chat">, ComponentType> = {
  inbox: Inbox,
  usage: Usage,
  settings: Settings,
};
const sheets: {
  [Name in keyof Sheets]: ComponentType<Sheets[Name] & { close: () => void }>;
} = {
  Actions,
  Decision,
  ConversationSettings,
  NewProject,
  Search,
  AttemptDetail,
  History,
  JobMessage,
};

/** Header, side panels, the current page and the open sheets. */
export function Shell() {
  const page = useSession((s) => s.page);
  const subject = useSession((s) => s.subject);
  const drawer = useSession((s) => s.drawer);
  const open = useSession((s) => s.sheets);
  const actions = useActions();
  const chat = page === "chat";
  // A browser has its own way back. There Escape closes only what covers.
  useBack(Platform.OS !== "web" && (!chat || subject !== "main"), () =>
    actions.open("main"),
  );
  // As in the menu. A sheet keeps the keyboard to itself.
  const covered = useCovered();
  useShortcut("k", () => {
    if (!covered) actions.show("Search");
    return !covered;
  });
  const Screen = chat ? Conversation : pages[page];
  const place = useMemo(
    () => ({ page, subject, leaving: false }),
    [page, subject],
  );
  return (
    <Panels
      left={<Navigator />}
      right={chat && <Activity />}
      names={{ left: tr("Projects"), right: tr("Activity") }}
      open={drawer}
      onOpen={actions.drawer}
    >
      <Main>
        <Header />
        <Shown.Provider value={place}>
          <Screen key={chat ? subject : page} />
        </Shown.Provider>
      </Main>
      {open.map((sheet) => (
        <OpenedSheet key={sheet.key} sheet={sheet} />
      ))}
    </Panels>
  );
}

function OpenedSheet({ sheet }: { sheet: OpenSheet }) {
  const { hide } = useActions();
  const Content = sheets[sheet.name] as ComponentType<object>;
  return <Content {...sheet.params} {...{ close: () => hide(sheet.key) }} />;
}

// The panels keep clear of the sides themselves while they are docked.
function Main({ children }: { children: React.ReactNode }) {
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

function Header() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const panels = usePanels();
  const actions = useActions();
  const online = useSession((s) => s.online);
  const page = useSession((s) => s.page);
  const subject = useSession((s) => s.subject);
  const { title, hint, crumb, configurable } = useSession((s) =>
    header(s.state, s.page, s.subject),
  );
  const status = online ? tr("Connected") : tr("Offline");
  return (
    <View style={[styles.header, { paddingTop: insets.top }]}>
      <PanelButton
        side="left"
        id="projects"
        label={tr("Projects")}
        icon="menu"
        onDrawer={() => actions.drawer("left")}
      />
      <View
        {...useTip(hint)}
        style={[styles.names, panels.left.shown && styles.aside]}
      >
        <Text
          kind="title"
          lines={1}
          maxFontSizeMultiplier={1.6}
          style={styles.title}
        >
          {title}
        </Text>
        <Text
          testID="status"
          kind="small"
          tone={online ? "muted" : "red"}
          lines={1}
          maxFontSizeMultiplier={1.6}
          accessibilityLiveRegion="polite"
        >
          {online ? (crumb ?? status) : status}
        </Text>
      </View>
      {/* The panel has it while it is a drawer, and always in the app. */}
      {fold && panels.left.docked && <SearchButton />}
      {configurable && (
        <IconButton
          id="conversation"
          label={tr("Conversation settings")}
          icon="sliders"
          onPress={() => actions.show("ConversationSettings", { subject })}
        />
      )}
      <IconButton
        id="more"
        label={tr("Actions")}
        icon="more"
        onPress={() => actions.show("Actions")}
      />
      {page === "chat" && (
        <PanelButton
          side="right"
          id="activity"
          label={tr("Show activity")}
          icon="panel"
          onDrawer={() => actions.drawer("right")}
        />
      )}
    </View>
  );
}

const useStyles = themed((c) => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    backgroundColor: c.bg,
  },
  names: {
    flex: 1,
    minWidth: 0,
    minHeight: bar,
    justifyContent: "center",
    paddingHorizontal: 6,
  },
  aside: { paddingLeft: 15 },
  title: { fontSize: 16, lineHeight: 21 },
}));
