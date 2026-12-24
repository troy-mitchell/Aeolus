import { useEffect, useReducer, useState } from "react";
import { View } from "react-native";
import { identity } from "../../../client/appearance.js";
import { decisionForm } from "../../../client/decision.js";
import { submitKey } from "../keys";
import { useActions, useSession } from "../session";
import {
  AgentMark,
  SubjectMark,
  Button,
  Field,
  Options,
  Sheet,
  Text,
  themed,
} from "../ui";
import { Origin } from "./Origin";

/** Where the text of an answer is kept. */
const answerKey = (form: { key: string }) => "aeolus.answer." + form.key;

/** Answer a question or decide on a confirmation. */
export function Decision(props: {
  /** Of the inbox item */
  id: string;
  close: () => void;
}) {
  const { id, close } = props;
  const styles = useStyles();
  const { drafts, state, submit } = useActions();
  // It stays the question that was pressed. begin() compares it with the
  // newest snapshot.
  const [form] = useState(() => {
    const now = state();
    const item = now.inbox.find((i) => i.id === id);
    if (!item) return;
    const form = decisionForm(now, item);
    form.write(drafts.get(answerKey(form)) ?? "");
    return form;
  });
  const mark = useSession(({ state }) => {
    const project = state.subjects.find((s) => s.id === form?.open?.subject);
    return project && identity(project);
  });
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const [pressed, setPressed] = useState<string>();
  useEffect(() => {
    if (!form) return close();
    const key = answerKey(form);
    return drafts.watch(key, () => {
      form.write(drafts.get(key) ?? "");
      repaint();
    });
  }, []);
  if (!form) return null;
  if (form.notice)
    return (
      <Sheet title={form.title} onClose={close}>
        <Text tone="mid">{form.notice}</Text>
      </Sheet>
    );

  const key = answerKey(form);
  const { custom, source, open } = form;
  const { selected, text, error, sending } = form.view();
  async function answer(action: string) {
    const request = form!.begin(action, state());
    if (request) setPressed(action);
    repaint();
    if (!request) return;
    if (await submit(request.path, request.body)) {
      drafts.remove(key);
      close();
    } else {
      form!.fail();
      repaint();
    }
  }
  const primary = form.actions.find((action) => action.primary);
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
          {/* Not in the content, where a keyboard would push the question
              out of sight. */}
          {custom && (
            <Field
              multiline
              minLines={2}
              maxLines={4}
              id="answer"
              label={custom.label}
              placeholder={custom.placeholder}
              editable={!sending}
              value={text}
              onChangeText={(value) => {
                form.write(value);
                if (value) drafts.set(key, value);
                else drafts.remove(key);
                repaint();
              }}
              {...submitKey(() => primary && void answer(primary.key))}
            />
          )}
          <View style={styles.actions}>
            {form.actions.map(({ key, label, primary, danger, apart }) => (
              <View
                key={key}
                style={[
                  apart && styles.apart,
                  form.actions.length === 1 && styles.full,
                ]}
              >
                <Button
                  id={"answer-" + key}
                  large={form.actions.length === 1}
                  icon={key === "send" ? "up" : undefined}
                  kind={danger ? "danger" : primary ? "primary" : apart ? "quiet" : "default"}
                  label={label}
                  busy={sending && pressed === key}
                  disabled={sending}
                  onPress={() => void answer(key)}
                />
              </View>
            ))}
          </View>
        </View>
      }
    >
      {source && open && (
        <Origin open={{ id: open.subject, entry: open.entry, visit: true }}>
          {mark ? (
            <SubjectMark mark={mark} size={34} />
          ) : (
            <AgentMark agent={source.agent} size={18} />
          )}
          <Text kind="small" style={styles.from}>
            {source.text}
          </Text>
        </Origin>
      )}
      <Text
        kind="reading"
        selectable
        style={
          form.prompt && form.prompt.length <= 160 ? styles.prompt : undefined
        }
      >
        {form.prompt}
      </Text>
      {form.choices.length > 0 && (
        <Options
          id="choice"
          label={form.title}
          options={form.choices.map((label, value) => ({ value, label }))}
          value={selected.flatMap((on, i) => (on ? [i] : []))}
          multiple={form.multiple}
          disabled={sending}
          onChange={(chosen) => {
            // The option that was pressed.
            const index = form.multiple
              ? selected.findIndex((on, i) => on !== chosen.includes(i))
              : chosen[0];
            form.choose(index);
            repaint();
          }}
        />
      )}
    </Sheet>
  );
}

const useStyles = themed(() => ({
  footer: { flex: 1, gap: 8 },
  full: { width: "100%" },
  prompt: {
    fontSize: 19,
    lineHeight: 26,
    letterSpacing: -0.45,
    fontWeight: "600",
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
  from: { flexShrink: 1 },
  // Its text, not the edge of the button, lines up with the text above.
  apart: { marginRight: "auto", marginLeft: -15 },
}));
