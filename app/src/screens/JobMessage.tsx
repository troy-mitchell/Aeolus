import { useEffect, useState } from "react";
import { withText } from "../../../client/job.js";
import { tr } from "../../../client/text.js";
import { useActions, type Sheets } from "../session";
import { Button, Field, Sheet } from "../ui";

/** The message to a delegated job, for the actions of a card that need one. */
export function JobMessage(
  props: Sheets["JobMessage"] & { close: () => void },
) {
  const { run, action, close } = props;
  const { drafts, submit } = useActions();
  const key = ["aeolus.job", run, action.key].join(".");
  // It outlives the sheet. A refusal names a newer state of the job, and
  // opening the sheet again addresses that one.
  const stored = () => drafts.get(key) ?? "";
  const [text, setText] = useState(stored);
  useEffect(() => drafts.watch(key, () => setText(stored())), [drafts, key]);
  const [busy, setBusy] = useState(false);
  const request = withText(action, text);
  async function send() {
    if (!request) return;
    setBusy(true);
    try {
      if (!(await submit(request.path, request.body))) return;
      drafts.remove(key);
      close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      title={action.input?.title ?? action.label}
      onClose={close}
      footer={
        <Button
          id="job-send"
          kind="primary"
          icon="send"
          label={tr("Send")}
          disabled={!request}
          busy={busy}
          onPress={() => void send()}
        />
      }
    >
      <Field
        id="job-text"
        label={action.label}
        hint={action.input?.hint}
        multiline
        autoFocus
        editable={!busy}
        maxLength={action.input?.limit}
        value={text}
        onChangeText={(next) => {
          setText(next);
          if (next) drafts.set(key, next);
          else drafts.remove(key);
        }}
      />
    </Sheet>
  );
}
