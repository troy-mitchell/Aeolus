import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the projects task. */
export function NewProject({ close }: { close: () => void }) {
  return (
    <Sheet title={tr("New project")} onClose={close}>
      <Empty icon="new" title={tr("New project")} />
    </Sheet>
  );
}
