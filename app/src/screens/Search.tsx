import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the projects task. */
export function Search({ close }: { close: () => void }) {
  return (
    <Sheet title={tr("Search")} onClose={close}>
      <Empty icon="search" title={tr("Search")} />
    </Sheet>
  );
}
