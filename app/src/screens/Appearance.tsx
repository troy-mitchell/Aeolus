import { useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  appearanceRequest,
  choices,
  editable,
  type Changes,
} from "../../../client/appearance.js";
import { tr } from "../../../client/text.js";
import { useActions, useSession } from "../session";
import {
  Appear,
  Button,
  Chevron,
  Icon,
  Press,
  SubjectMark,
  Text,
  themed,
  touch,
} from "../ui";

/** Edit the icon and color independently. Only a confirmed save clears a draft. */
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
  async function save() {
    const current = editable(state(), subject);
    const request = current && appearanceRequest(current, edit);
    if (!request || busy) return;
    setBusy(true);
    try {
      if (await submit(request.path, request.body)) {
        setEdit({});
        setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={styles.block}>
      <Press
        id="appearance"
        accessibilityRole="button"
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.row}
      >
        <Appear still from={2} again={preview.icon + preview.color}>
          <SubjectMark mark={preview} />
        </Appear>
        <Text kind="label" style={styles.name}>
          {tr("Conversation icon")}
        </Text>
        <Chevron open={open} />
      </Press>
      {open && (
        <Appear style={styles.content}>
          <Text kind="small">{tr("Icon")}</Text>
          <View style={styles.grid}>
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
          <View style={styles.grid}>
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
          <Button
            id="appearance-save"
            label={tr("Save appearance")}
            kind="primary"
            busy={busy}
            disabled={!dirty || !online}
            onPress={() => void save()}
          />
        </Appear>
      )}
    </View>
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
  block: { gap: 10 },
  row: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  name: { flex: 1 },
  content: { gap: 10 },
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
