import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the activity task. */
export function History({ close }: { close: () => void }) {
  return (
    <Sheet title={tr("Activity history")} onClose={close}>
      <Empty icon="history" title={tr("Activity history")} />
    </Sheet>
  );
}
