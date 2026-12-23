import { useEffect, useRef, useState } from "react";
import { Keyboard, View, type TextInputInstance } from "react-native";
import {
  createProject,
  directories,
  projectForm,
  projectValues,
  refusedProject,
  suggestions,
  type Values,
} from "../../../client/project.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  Button,
  CompactButton,
  Field,
  Options,
  Segments,
  Sheet,
  Text,
  themed,
  touch,
  usePanels,
} from "../ui";

const kept = "aeolus.project";

/** Start a project with its first message. */
export function NewProject({ close }: { close: () => void }) {
  const styles = useStyles();
  const { drafts, open, state, submit } = useActions();
  const { docked } = usePanels().left;
  const [known] = useState(() => directories(state()));
  const form = useSession((s) => projectForm(s.state));
  const [typed, setTyped] = useState<Partial<Values> | null>(() =>
    JSON.parse(drafts.get(kept) ?? "null"),
  );
  const [refused, setRefused] = useState<ReturnType<typeof refusedProject>>();
  const [sending, setSending] = useState(false);
  const [pressed, setPressed] = useState(false);
  const fields = {
    cwd: useRef<TextInputInstance>(null),
    text: useRef<TextInputInstance>(null),
  };
  // The field takes no focus while the daemon answers, and Android runs this
  // command before it draws the change.
  useEffect(() => {
    if (!refused?.cwd) return;
    const frame = requestAnimationFrame(() => fields.cwd.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [refused]);
  const values = projectValues(form, typed);
  const made = createProject(values);
  const offered = suggestions(known, values.cwd);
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
    // It was about what the field held before.
    if ("cwd" in part) setRefused(undefined);
  }
  const text = (key: "cwd" | "title" | "text") => ({
    id: "project-" + key,
    value: values[key],
    // What is missing, from the first attempt until it is there.
    error:
      (pressed && key !== "title" && made.missing?.[key]) ||
      (key === "cwd" && refused?.cwd) ||
      undefined,
    editable: !sending,
    onChangeText: (value: string) => change({ [key]: value }),
  });
  async function create() {
    // Android's back action can leave the focus in a field without a keyboard,
    // and then the same field would not open it again.
    Keyboard.dismiss();
    setPressed(true);
    setRefused(undefined);
    if (made.missing) {
      const { cwd, text } = fields;
      return (made.missing.cwd ? cwd : text).current?.focus();
    }
    setSending(true);
    const { path, body } = made.request;
    let reason: typeof refused;
    const receipt = await submit(path, body, (note) => {
      reason = refusedProject(note);
    });
    setSending(false);
    setRefused(reason);
    if (!receipt?.subjectId) return;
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
        <View style={[styles.footer, docked && styles.line]}>
          {!!refused?.form && (
            <Text
              kind="small"
              tone="red"
              accessibilityRole="alert"
              style={docked && styles.note}
            >
              {refused.form}
            </Text>
          )}
          <Button
            wide={!docked}
            id="create"
            kind="primary"
            label={tr("Create and send")}
            busy={sending}
            onPress={() => void create()}
          />
        </View>
      }
    >
      <View>
        <Field
          {...text("cwd")}
          ref={fields.cwd}
          label={tr("Directory")}
          placeholder="~/project"
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
        />
        {known.length > 0 && (
          <View style={styles.known}>
            {offered.map(({ cwd, label, chosen }) => (
              <CompactButton
                key={cwd}
                id={"directory-" + cwd}
                label={label}
                hint={cwd}
                pressed={chosen}
                disabled={sending}
                onPress={() => change({ cwd })}
              />
            ))}
            {!offered.length && !refused?.cwd && (
              <Text kind="small">{tr("No project in this directory yet")}</Text>
            )}
          </View>
        )}
      </View>
      <Field {...text("title")} label={tr("Title (optional)")} />
      <View style={styles.group}>
        <Text kind="label">{tr("Architect")}</Text>
        <Options
          id="architect"
          label={tr("Architect")}
          options={form.architects.map((architect) => ({
            ...architect,
            leading: <AgentMark agent={architect.value} />,
          }))}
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
        ref={fields.text}
        multiline
        minLines={4}
        label={tr("First message")}
      />
    </Sheet>
  );
}

const useStyles = themed(() => ({
  footer: { flex: 1, gap: 8 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  note: { flex: 1 },
  group: { gap: 6 },
  // It keeps one line while nothing matches, so that the form stands still.
  known: {
    minHeight: touch,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    rowGap: 2,
    columnGap: 6,
  },
}));
