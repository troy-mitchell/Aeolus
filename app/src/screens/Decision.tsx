import { useEffect, useReducer, useState } from "react";
import { View } from "react-native";
import { decisionForm } from "../../../client/decision.js";
import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import { AgentMark, Button, Field, Options, Sheet, Text, themed } from "../ui";

/** Answer a question or decide on a confirmation. */
export function Decision(props: {
  /** Of the inbox item */
  id: string;
  close: () => void;
}) {
  const { id, close } = props;
  const styles = useStyles();
  const { drafts, open, state, submit } = useActions();
  // It stays the question that was pressed. begin() compares it with the
  // newest snapshot.
  const [form] = useState(() => {
    const now = state();
    const item = now.inbox.find((i) => i.id === id);
    if (!item) return;
    const form = decisionForm(now, item);
    form.write(drafts.get("aeolus.answer." + form.key) ?? "");
    return form;
  });
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const [pressed, setPressed] = useState<string>();
  useEffect(() => {
    if (!form) close();
  }, []);
  if (!form) return null;
  if (form.notice)
    return (
      <Sheet title={form.title} onClose={close}>
        <Text tone="mid">{form.notice}</Text>
      </Sheet>
    );

  const key = "aeolus.answer." + form.key;
  const { custom, source, open: place } = form;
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
          <View style={styles.actions}>
            {form.actions.map(({ key, label, primary }) => (
              <Button
                key={key}
                id={"answer-" + key}
                kind={primary ? "primary" : "default"}
                label={label}
                busy={sending && pressed === key}
                disabled={sending}
                onPress={() => void answer(key)}
              />
            ))}
          </View>
        </View>
      }
    >
      {source && (
        <View style={styles.source}>
          <AgentMark agent={source.agent} size={16} />
          <Text kind="small" style={styles.from}>
            {source.text}
          </Text>
        </View>
      )}
      <Text kind="reading" selectable>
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
      {custom && (
        <Field
          multiline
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
        />
      )}
      {place && (
        <View style={styles.link}>
          <Button
            id="open-conversation"
            kind="quiet"
            icon="chat"
            label={tr("Open conversation")}
            onPress={() => open(place.subject, place.entry, true)}
          />
        </View>
      )}
    </Sheet>
  );
}

const useStyles = themed(() => ({
  footer: { flex: 1, gap: 8 },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: 8,
  },
  source: { flexDirection: "row", alignItems: "center", gap: 7 },
  from: { flex: 1 },
  // The icon, not the edge of the button, lines up with the text above.
  link: { alignSelf: "flex-start", marginLeft: -15 },
}));
