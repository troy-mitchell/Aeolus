import { tr } from "../../../client/text.js";
import { Empty, Page } from "../ui";

/** Placeholder of the activity task. */
export function Usage() {
  return (
    <Page id="usage">
      <Empty icon="usage" title={tr("no current data")} />
    </Page>
  );
}
