import { tr } from "../../../client/text.js";
import { Empty, Sheet } from "../ui";

/** Placeholder of the projects task. */
export function Decision(props: {
  /** Of the inbox item */
  id: string;
  close: () => void;
}) {
  return (
    <Sheet title={tr("Question")} onClose={props.close}>
      <Empty icon="question" title={tr("Question")} />
    </Sheet>
  );
}
