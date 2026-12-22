import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the projects task. */
export function ConversationSettings(props: {
  subject: string;
  close: () => void;
}) {
  return (
    <Sheet title={tr("Conversation settings")} onClose={props.close}>
      <Empty icon="sliders" title={tr("Conversation settings")} />
    </Sheet>
  );
}
