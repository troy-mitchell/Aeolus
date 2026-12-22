import { actor, head } from "../../../client/run.js";
import type { Run } from "../../../client/snapshot.js";
import { useActions, useSession } from "../session";
import { Card, Row } from "../ui";

/** One attempt in a conversation or the history. Placeholder of the activity task. */
export function RunCard({ run, brief }: { run: Run; brief?: boolean }) {
  const { show } = useActions();
  const { label } = useSession((s) => head(run, actor(s.state, run)));
  return (
    <Card soft={brief}>
      <Row
        title={label}
        onPress={() =>
          show("AttemptDetail", { run: run.id, attempt: run.attempt })
        }
      />
    </Card>
  );
}
