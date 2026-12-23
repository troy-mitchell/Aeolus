import { menu } from "../../../client/navigation.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Row, Rows, Sheet, Text, themed } from "../ui";

/** The menu behind the header's last button. */
export function Actions({ close }: { close: () => void }) {
  const styles = useStyles();
  const { go, perform, show } = useActions();
  const subject = useSession((s) => s.subject);
  const rows = useSession((s) => menu(s.state, s.page, s.subject));
  const open: Record<string, () => void> = {
    new: () => show("NewProject"),
    search: () => show("Search"),
    inbox: () => go("inbox"),
    history: () => show("History"),
    configure: () => show("ConversationSettings", { subject }),
    settings: () => go("settings"),
  };
  return (
    <Sheet title={tr("Actions")} onClose={close}>
      <Rows>
        {rows.map(({ key, label, icon, request }) =>
          icon ? (
            <Row
              key={key}
              id={"action-" + key}
              icon={icon}
              title={label}
              onPress={() => {
                close();
                if (request) void perform(request, label);
                else open[key]?.();
              }}
            />
          ) : (
            <Text key={key} kind="small" selectable style={styles.fact}>
              {label}
            </Text>
          ),
        )}
      </Rows>
    </Sheet>
  );
}

const useStyles = themed(() => ({
  fact: { paddingHorizontal: 11, paddingVertical: 5 },
}));
