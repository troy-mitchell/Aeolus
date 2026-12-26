import { useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  appearanceRequest,
  choices,
  editable,
  identity,
  type Changes,
} from "../../../client/appearance.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Appear,
  Button,
  Icon,
  Press,
  Sheet,
  SubjectMark,
  Text,
  themed,
  touch,
} from "../ui";
import { tabKeys, tabStop } from "../ui/platform";

/** Preview two independent choices. Keep a failed save open for a retry. */
export function Appearance({ subject }: { subject: string }) {
  const styles = useStyles();
  const { state, submit } = useActions();
  const [edit, setEdit] = useState<Changes>({});
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const available = useSession((s) => editable(s.state, subject));
  const online = useSession((s) => s.online);
  if (!available) return null;
  const { preview, icons, colors } = choices(available, edit);
  const dirty = !!appearanceRequest(available, edit);
  function close() {
    setEdit({});
    setOpen(false);
  }
  async function save() {
    const current = editable(state(), subject);
    const request = current && appearanceRequest(current, edit);
    if (!request || busy) return;
    setBusy(true);
    try {
      if (await submit(request.path, request.body)) close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Press
        id="appearance"
        accessibilityRole="button"
        disabled={busy}
        onPress={() => setOpen(true)}
        style={styles.row}
      >
        <SubjectMark mark={identity(available)} />
        <Text kind="label" style={styles.fill}>
          {tr("Conversation icon")}
        </Text>
        <Icon name="right" tone="muted" size={16} />
      </Press>
      {open && (
        <Sheet
          title={tr("Conversation icon")}
          onClose={close}
          footer={
            <View style={styles.fill}>
              <Button
                id="appearance-save"
                label={tr("Save appearance")}
                kind="primary"
                busy={busy}
                disabled={!dirty || !online}
                onPress={() => void save()}
              />
            </View>
          }
        >
          <View style={styles.row}>
            <Appear still from={2} again={preview.icon + preview.color}>
              <SubjectMark mark={preview} size={44} />
            </Appear>
            <Text kind="heading" lines={2} style={styles.fill}>
              {available.title || tr("Subject")}
            </Text>
          </View>
          <Text kind="small">{tr("Icon")}</Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={tr("Icon")}
            {...tabKeys}
            style={styles.grid}
          >
            {icons.map(({ key, selected, label }) => (
              <Tile
                key={key ?? "auto"}
                id={"icon-" + (key ?? "auto")}
                selected={selected}
                label={label}
                disabled={busy}
                choose={() => setEdit({ ...edit, icon: key })}
              >
                {key ? (
                  <SubjectMark mark={{ ...preview, icon: key }} size={32} />
                ) : (
                  <Icon name="refresh" />
                )}
              </Tile>
            ))}
          </View>
          <Text kind="small">{tr("Color")}</Text>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel={tr("Color")}
            {...tabKeys}
            style={styles.grid}
          >
            {colors.map(({ key, selected, label }) => (
              <Tile
                key={key ?? "auto"}
                id={"color-" + (key ?? "auto")}
                selected={selected}
                label={label}
                disabled={busy}
                choose={() => setEdit({ ...edit, color: key })}
              >
                {key ? (
                  <SubjectMark
                    mark={{ ...preview, color: key }}
                    swatch
                    size={28}
                  />
                ) : (
                  <Icon name="refresh" />
                )}
              </Tile>
            ))}
          </View>
          <Text kind="small">
            {tr(
              "Automatic uses the suggested icon when available. Changes apply to this conversation on all devices.",
            )}
          </Text>
        </Sheet>
      )}
    </>
  );
}

function Tile(props: {
  id: string;
  label: string;
  selected: boolean;
  disabled: boolean;
  choose: () => void;
  children: ReactNode;
}) {
  const styles = useStyles();
  const { id, selected, disabled, label } = props;
  return (
    <Press
      id={id}
      accessibilityRole="radio"
      aria-checked={selected}
      fill={selected ? "selected" : "none"}
      tip={label}
      accessibilityLabel={label}
      disabled={disabled}
      aria-disabled={disabled}
      {...tabStop(selected && !disabled)}
      onPress={props.choose}
      style={[styles.tile, selected && styles.selected]}
    >
      {props.children}
      {selected && (
        <View style={styles.check}>
          <Icon name="check" size={12} tone="white" />
        </View>
      )}
    </Press>
  );
}

const useStyles = themed((c) => ({
  row: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  fill: { flex: 1 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  tile: {
    minWidth: touch,
    minHeight: touch,
    borderWidth: 2,
    borderColor: "transparent",
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  selected: { borderColor: c.green },
  check: {
    position: "absolute",
    bottom: -2,
    right: -2,
    width: 16,
    height: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
    backgroundColor: c.green,
  },
}));
