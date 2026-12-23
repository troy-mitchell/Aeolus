import { useState } from "react";
import { View } from "react-native";
import {
  createProject,
  projectForm,
  projectValues,
  type Values,
} from "../../../client/project.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Button, Field, Options, Segments, Sheet, Text, themed } from "../ui";

const kept = "aeolus.project";

/** Start a project with its first message. */
export function NewProject({ close }: { close: () => void }) {
  const styles = useStyles();
  const { drafts, open, submit } = useActions();
  const form = useSession((s) => projectForm(s.state));
  const [typed, setTyped] = useState<Partial<Values> | null>(() =>
    JSON.parse(drafts.get(kept) ?? "null"),
  );
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);
  const values = projectValues(form, typed);
  if (form.notice)
    return (
      <Sheet title={form.title} onClose={close}>
        <Text tone="mid">{form.notice}</Text>
      </Sheet>
    );

  // The form outlives a failure, a closed sheet and the process.
  function change(part: Partial<Values>) {
    const next = { ...values, ...part };
    drafts.set(kept, JSON.stringify(next));
    setTyped(next);
  }
  const text = (key: "cwd" | "title" | "text") => ({
    id: "project-" + key,
    value: values[key],
    editable: !sending,
    onChangeText: (value: string) => change({ [key]: value }),
  });
  async function create() {
    const made = createProject(values);
    setError(made.error);
    if (made.error !== undefined) return;
    setSending(true);
    const receipt = await submit(made.request.path, made.request.body);
    setSending(false);
    if (!receipt?.subjectId)
      return setError(tr("Check your directory and connection"));
    drafts.remove(kept);
    close();
    open(receipt.subjectId);
  }
  const architect = form.architects.find((a) => a.value === values.architect);
  return (
    <Sheet
      title={form.title}
      onClose={close}
      footer={
        <View style={styles.footer}>
          {!!error && (
            <Text kind="small" tone="red" accessibilityRole="alert">
              {error}
            </Text>
          )}
          <Button
            wide
            id="create"
            kind="primary"
            label={tr("Create and send")}
            busy={sending}
            onPress={() => void create()}
          />
        </View>
      }
    >
      <Field
        {...text("cwd")}
        label={tr("Directory")}
        placeholder="~/project"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
      />
      <Field {...text("title")} label={tr("Title (optional)")} />
      <View style={styles.group}>
        <Text kind="label">{tr("Architect")}</Text>
        <Options
          id="architect"
          label={tr("Architect")}
          options={form.architects}
          value={[values.architect]}
          disabled={sending}
          onChange={([architect]) => change({ architect, level: "" })}
        />
      </View>
      <View style={styles.group}>
        <Text kind="label">{tr("Reasoning")}</Text>
        <Segments
          id="level"
          label={tr("Reasoning")}
          options={(architect?.levels ?? []).map((level) => ({
            ...level,
            disabled: sending,
          }))}
          value={values.level}
          onChange={(level) => change({ level })}
        />
      </View>
      <Field
        {...text("text")}
        multiline
        minLines={4}
        label={tr("First message")}
      />
    </Sheet>
  );
}

const useStyles = themed(() => ({
  footer: { flex: 1, gap: 8 },
  group: { gap: 6 },
}));
