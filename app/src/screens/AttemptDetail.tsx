import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the activity task. */
export function AttemptDetail(props: {
  run: string;
  attempt?: string;
  close: () => void;
}) {
  return (
    <Sheet title={tr("Activity")} onClose={props.close}>
      <Empty icon="pulse" title={tr("Activity")} />
    </Sheet>
  );
}
