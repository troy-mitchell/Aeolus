import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import { Row, Rows, Sheet } from "../ui";

/** The menu behind the header's last button. Placeholder of the projects task. */
export function Actions({ close }: { close: () => void }) {
  const { show, go } = useActions();
  const then = (run: () => void) => () => {
    close();
    run();
  };
  return (
    <Sheet title={tr("Actions")} onClose={close}>
      <Rows>
        <Row
          icon="new"
          title={tr("New project")}
          onPress={then(() => show("NewProject"))}
        />
        <Row
          icon="search"
          title={tr("Search")}
          onPress={then(() => show("Search"))}
        />
        <Row icon="inbox" title={tr("Inbox")} onPress={() => go("inbox")} />
        <Row
          icon="history"
          title={tr("Activity history")}
          onPress={then(() => show("History"))}
        />
        <Row
          icon="settings"
          title={tr("Settings")}
          onPress={() => go("settings")}
        />
      </Rows>
    </Sheet>
  );
}
