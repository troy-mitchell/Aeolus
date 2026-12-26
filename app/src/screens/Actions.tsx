import { View } from "react-native";
import { menu, type MenuGroup } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Icon,
  Row,
  Rows,
  Sheet,
  SubjectMark,
  Text,
  themed,
  usePanels,
  useTip,
} from "../ui";

/** The menu behind the header's last button. */
export function Actions({ close }: { close: () => void }) {
  const styles = useStyles();
  const { archive, fold, go, perform, show } = useActions();
  const { docked } = usePanels().left;
  const subject = useSession((s) => s.subject);
  const groups = useSession((s) => menu(s.state, s.page, s.subject));
  const open: Record<string, () => void> = {
    new: () => show("NewProject"),
    search: () => show("Search"),
    inbox: () => go("inbox"),
    history: () => show("History"),
    configure: () => show("ConversationSettings", { subject }),
    archive: () => void archive(subject),
    delete: () => show("DeleteConversation", { subject }),
    settings: () => go("settings"),
    fold: () => fold(true),
    unfold: () => fold(false),
  };
  return (
    <Sheet menu title={tr("Actions")} onClose={close}>
      {groups.map((group, i) => (
        <View key={group.key} style={i > 0 && styles.next}>
          {!!group.title && <Heading group={group} />}
          <Rows>
            {group.rows.map(({ key, label, icon, danger, request }, index) => (
              <View key={key} style={!docked && index > 0 && styles.line}>
                <Row
                  trailing={
                    !docked && <Icon name="right" size={15} tone="muted" />
                  }
                  id={"action-" + key}
                  icon={icon}
                  title={label}
                  tone={danger ? "red" : undefined}
                  low={docked}
                  onPress={() => {
                    close();
                    if (request) void perform(request, label);
                    else open[key]?.();
                  }}
                />
              </View>
            ))}
          </Rows>
        </View>
      ))}
    </Sheet>
  );
}

/** The project that the rows below are about. */
function Heading({ group }: { group: MenuGroup }) {
  const styles = useStyles();
  return (
    <View {...useTip(group.hint)} style={styles.heading}>
      {group.mark && <SubjectMark mark={group.mark} />}
      <View style={styles.words}>
        <Text kind="label" lines={1} accessibilityRole="header">
          {group.title}
        </Text>
        <Text kind="small" lines={1} accessibilityLabel={group.hint}>
          {group.detail}
        </Text>
      </View>
    </View>
  );
}

const useStyles = themed((c) => ({
  line: { borderTopColor: c.line, borderTopWidth: 1 },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingTop: 5,
    paddingBottom: 6,
  },
  words: { flex: 1, minWidth: 0 },
  next: { paddingTop: 6, borderTopWidth: 1, borderTopColor: c.line },
}));
