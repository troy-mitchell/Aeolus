import { tr } from "../../../client/text.js";
import { Empty, Page } from "../ui";

/** Placeholder of the projects task. */
export function Inbox() {
  return (
    <Page id="inbox">
      <Empty icon="inbox" title={tr("All caught up")} />
    </Page>
  );
}
