import { useEffect, useReducer, useRef, useState } from "react";
import { View } from "react-native";
import { refusal } from "../../../client/commands.js";
import { deletable, deletion } from "../../../client/deletion.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import { Answers, Options, radius, Sheet, Text, themed } from "../ui";
import { ConversationTarget } from "./Origin";

/** What goes with a conversation and what stays, before it is deleted. */
export function DeleteConversation(props: {
  subject: string;
  close: () => void;
}) {
  const { subject, close } = props;
  const styles = useStyles();
  const { api, settle, state, toast } = useActions();
  const [form] = useState(() => deletion(subject));
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const open = useRef(true);
  const online = useSession((s) => s.online);
  const view = useSession(({ state, online }) =>
    deletable(state, subject)
      ? form.view(state, online, Date.now())
      : undefined,
  );

  async function read() {
    repaint();
    await api(form.source).then(
      (answer) => form.loaded(answer, Date.now()),
      (error) => form.unread(refusal(error)),
    );
    repaint();
  }
  useEffect(() => {
    open.current = true;
    void read();
    return () => {
      open.current = false;
    };
  }, []);
  useEffect(() => {
    if (view) return;
    const message = form.ended();
    if (message) toast(message);
    close();
  }, [!view]);
  const after = view?.after;
  useEffect(() => {
    if (!after) return;
    const timer = setTimeout(repaint, after - Date.now());
    return () => clearTimeout(timer);
  }, [after]);
  if (!view) return null;

  async function act() {
    if (form.check()) return read();
    const request = form.begin(online, Date.now());
    if (!request) return;
    repaint();
    const outcome = await settle(request.path, request.body);
    const { done, read: changed, say } = form.settle(state(), outcome);
    if (say && (done || !open.current)) toast(say);
    if (!open.current) return;
    if (done) close();
    else if (changed) await read();
    else repaint();
  }
  const { action, adopted, alert, groups, loading, warning } = view;
  return (
    <Sheet
      title={tr("Delete conversation")}
      onClose={close}
      footer={
        <Answers
          action={action.label}
          danger={action.key === "delete"}
          disabled={!action.enabled}
          busy={action.busy}
          onAnswer={(yes) => (yes ? void act() : close())}
        />
      }
    >
      <ConversationTarget
        mark={view.mark}
        title={view.title}
        directory={view.directory}
      />
      {!!alert && (
        <Text testID="delete-alert" tone="red" accessibilityRole="alert">
          {alert}
        </Text>
      )}
      {!!loading && <Text kind="small">{loading}</Text>}
      {groups.map(({ key, label, rows }) => (
        <View key={key} testID={"delete-" + key} style={styles.group}>
          <Text
            kind="label"
            tone={key === "gone" ? "red" : "green"}
            accessibilityRole="header"
          >
            {label}
          </Text>
          {rows.map((row) => (
            <View key={row.key} style={styles.row}>
              <View style={styles.dot} />
              <View style={styles.text}>
                <Text tone="body">{row.text}</Text>
                {row.items?.map((item) => (
                  <Text key={item.key} kind="small">
                    {item.text}
                  </Text>
                ))}
              </View>
            </View>
          ))}
        </View>
      ))}
      {adopted && (
        <Options
          multiple
          id="delete"
          label={tr("Delete conversation")}
          options={[{ value: "adopted", label: adopted.label }]}
          value={adopted.on ? ["adopted"] : []}
          disabled={!adopted.enabled}
          onChange={(value) => {
            form.include(!!value.length);
            repaint();
          }}
        />
      )}
      {!!warning && <Text kind="small">{warning}</Text>}
    </Sheet>
  );
}

const useStyles = themed((c) => ({
  group: {
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: c.paper,
    borderRadius: radius.card,
  },
  row: { flexDirection: "row", gap: 9 },
  dot: {
    width: 4,
    height: 4,
    marginTop: 9,
    borderRadius: 2,
    backgroundColor: c.muted,
  },
  text: { flex: 1 },
}));
