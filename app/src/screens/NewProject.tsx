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
  const { drafts, peek, state, submit } = useActions();
  const { docked } = usePanels().left;
  const [known] = useState(() => directories(state()));
  const form = useSession((s) => projectForm(s.state));
  const stored = (): Partial<Values> | null =>
    JSON.parse(drafts.get(kept) ?? "null");
  const [typed, setTyped] = useState(stored);
  useEffect(() => drafts.watch(kept, () => setTyped(stored())), [drafts]);
  const [refused, setRefused] = useState<ReturnType<typeof refusedProject>>();
  const [sending, setSending] = useState(false);
  const [pressed, setPressed] = useState(false);
  const fields = {
    cwd: useRef<TextInputInstance>(null),
    text: useRef<TextInputInstance>(null),
  };
  useEffect(() => {
    if (refused?.cwd) fields.cwd.current?.focus();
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
    busy: sending,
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
    peek(receipt.subjectId);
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
            icon="up"
            large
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
          icon="project"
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
      <Field {...text("title")} large label={tr("Title (optional)")} />
      <View style={styles.group}>
        <Text kind="label">{tr("Architect")}</Text>
        {form.architects.length > 0 && (
          <Segments
            id="architect"
            label={tr("Architect")}
            options={form.architects.map(({ value, label }) => ({
              value,
              label,
              disabled: sending,
            }))}
            value={values.architect}
            onChange={(architect) => {
              if (architect !== values.architect)
                change({ architect, level: "" });
            }}
          />
        )}
        {architect && (
          <View style={styles.model}>
            <AgentMark agent={architect.value} size={15} />
            <Text testID="architect-model" kind="small" style={styles.detail}>
              {architect.detail}
            </Text>
          </View>
        )}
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
  model: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
    gap: 8,
  },
  detail: { flexShrink: 1 },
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
