import { useEffect, useState } from "react";
import { View } from "react-native";
import { devices } from "../../../client/devices.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Button,
  Card,
  Icon,
  IconButton,
  Row,
  Sheet,
  Text,
  themed,
} from "../ui";

/** The browsers that stay signed in. This device holds the token itself. */
export function Devices() {
  const styles = useStyles();
  const { api, confirm } = useActions();
  const online = useSession((s) => s.online);
  const [model] = useState(devices);
  const [open, show] = useState(false);
  const [refresh, request] = useState(0);
  const [busy, loading] = useState(false);
  const [view, setView] = useState(model.view);
  useEffect(() => {
    if (!online) {
      loading(false);
      return;
    }
    let current = true;
    loading(true);
    // A late list must never overwrite a newer read after a reconnect.
    void api(model.path)
      .then(
        (answer) => {
          if (current) model.load(answer);
        },
        (error) => {
          if (current) model.fail(error);
        },
      )
      .then(() => {
        if (!current) return;
        loading(false);
        setView(model.view());
      });
    return () => {
      current = false;
    };
  }, [api, model, online, refresh]);
  async function revoke({ key, label, detail, action }: (typeof view.rows)[0]) {
    if (
      !action ||
      !(await confirm({
        title: action.confirm,
        text: label + "\n" + detail,
        action: tr("Revoke"),
        danger: true,
      }))
    )
      return;
    const body = model.begin(key);
    if (!body) return;
    setView(model.view());
    const done = await api(model.path, body).then(
      () => true,
      () => false,
    );
    model.settle(key, done);
    setView(model.view());
  }
  const visible = !!view.rows.length || !!view.note;
  useEffect(() => {
    if (!visible) show(false);
  }, [visible]);
  if (!visible) return null;
  return (
    <>
      <Row
        id="manage-devices"
        title={view.title}
        icon="devices"
        onPress={() => show(true)}
        trailing={
          <View style={styles.trail}>
            {view.rows.length > 0 && <Text tone="mid">{view.rows.length}</Text>}
            <Icon name="right" size={15} tone="muted" />
          </View>
        }
      />
      <View style={styles.line} />
      {open && (
        <Sheet title={view.title} onClose={() => show(false)}>
          <View style={styles.head}>
            <Text kind="small" style={styles.flex}>
              {online
                ? tr(
                    "Check the short ID and the sign-in time before revoking access.",
                  )
                : tr("Offline")}
            </Text>
            <IconButton
              id="refresh-devices"
              icon="refresh"
              label={tr("Refresh")}
              disabled={!online}
              busy={busy}
              onPress={() => request(refresh + 1)}
            />
          </View>
          {!!view.note && (
            <Text kind="small" tone="red">
              {view.note}
            </Text>
          )}
          {view.rows.map((device) => {
            const { key, label, detail, note, action } = device;
            return (
              <Card key={key} id={"device-" + key}>
                <View style={styles.head}>
                  <View style={[styles.glyph, !action && styles.current]}>
                    <Icon
                      name="browser"
                      size={19}
                      tone={action ? "accent" : "green"}
                    />
                  </View>
                  <Text kind="heading" style={styles.flex} selectable>
                    {label}
                  </Text>
                  {action && (
                    <Button
                      id={"revoke-" + key}
                      kind="danger"
                      label={action.label}
                      busy={action.busy}
                      disabled={!online}
                      onPress={() => void revoke(device)}
                    />
                  )}
                </View>
                <Text kind="small">{detail}</Text>
                {!!note && (
                  <Text kind="small" tone={action ? "red" : undefined}>
                    {note}
                  </Text>
                )}
              </Card>
            );
          })}
        </Sheet>
      )}
    </>
  );
}

const useStyles = themed((c) => ({
  trail: { flexDirection: "row", gap: 8, alignItems: "center" },
  head: { flexDirection: "row", gap: 12, alignItems: "center" },
  flex: { flex: 1, minWidth: 0 },
  line: { height: 1, backgroundColor: c.line },
  glyph: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: c.skyTint,
    width: 36,
    height: 36,
    borderRadius: 12,
  },
  current: { backgroundColor: c.positive },
}));
