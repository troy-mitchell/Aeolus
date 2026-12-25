import { useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { parseAddress } from "../../../client/address.js";
import { rule } from "../../../client/archive.js";
import { devices } from "../../../client/devices.js";
import {
  hasChecks,
  readiness,
  repository,
  version,
} from "../../../client/environment.js";
import { tr } from "../../../client/text.js";
import { dark, light } from "../../../client/theme.js";
import { useHardware } from "../keys";
import { fonts, platform } from "../platform";
import { useActions, useSession } from "../session";
import {
  Appear,
  Button,
  Card,
  Fact,
  Icon,
  Page,
  Press,
  radius,
  Row,
  Rows,
  Section,
  Segments,
  Sheet,
  Spinner,
  Switch,
  tabKeys,
  Tabs,
  tabStop,
  Text,
  themed,
  type Colors,
  type Theme,
} from "../ui";
import { mono, settings } from "../ui/platform";
import { Connection } from "./Connection";

export function Settings() {
  const styles = useStyles();
  const checks = useSession((s) => hasChecks(s.state));
  const [chosen, setTab] = useState("general");
  const report = readiness(useReading(checks && "environment"));
  const tabs = [
    { value: "general", label: tr("General") },
    ...(checks
      ? [
          {
            value: "environment",
            label: tr("Environment"),
            mark: report.issue ? report.title : undefined,
          },
        ]
      : []),
    { value: "about", label: tr("About") },
  ];
  const tab = tabs.some((t) => t.value === chosen) ? chosen : "general";
  return (
    <Page id="settings" width={settings}>
      <Tabs
        id="tab"
        label={tr("Settings")}
        options={tabs}
        value={tab}
        onChange={setTab}
      />
      <Appear still again={tab} style={styles.content}>
        {/* Keeps what was typed while another tab shows. */}
        <View style={[styles.general, tab !== "general" && styles.hidden]}>
          <General />
        </View>
        {tab === "environment" && <Environment report={report} />}
        {tab === "about" && <About />}
      </Appear>
    </Page>
  );
}

/**
 * Read below /v1/ when the page opens and again after each reconnect. The
 * value is null if the first attempt failed. A later failure keeps the
 * earlier value.
 */
function useReading(path: string | false) {
  const { api } = useActions();
  const online = useSession((s) => s.online);
  const [value, setValue] = useState<any>();
  useEffect(() => {
    if (!path) return;
    let current = true;
    const failed = () => {
      if (current) setValue((old: unknown) => old ?? null);
    };
    if (online)
      api(path).then((next) => {
        if (current) setValue(next);
      }, failed);
    else failed();
    return () => {
      current = false;
    };
  }, [api, path, online]);
  return value;
}

function General() {
  const styles = useStyles();
  const { theme, language } = useSession((s) => s.preferences);
  const archive = useSession((s) => rule(s.state));
  const { setTheme, setLanguage } = useActions();
  return (
    <>
      <Section title={tr("Appearance")}>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={tr("Appearance")}
          {...tabKeys}
          style={styles.samples}
        >
          {(["light", "dark", "system"] as const).map((name) => (
            <Sample
              key={name}
              name={name}
              chosen={name === theme}
              onPress={() => setTheme(name)}
            />
          ))}
        </View>
      </Section>
      <View style={styles.line} />
      <Section title={tr("Language")}>
        <Segments
          id="language"
          label={tr("Language")}
          options={[
            { value: "default", label: tr("Daemon default") },
            { value: "en", label: "English" },
            { value: "zh-CN", label: "简体中文" },
          ]}
          value={language}
          onChange={setLanguage}
        />
      </Section>
      <Keyboard />
      <View style={styles.line} />
      <Connection />
      <Devices />
      {!!archive && (
        <>
          <View style={styles.line} />
          <Section title={tr("Archive")}>
            <Text testID="archive-rule" kind="small">
              {archive}
            </Text>
          </Section>
        </>
      )}
    </>
  );
}

/** Only where there is one. Who switched its keys off can take that back. */
function Keyboard() {
  const styles = useStyles();
  const single = useSession((s) => s.preferences.keys);
  const { setKeys, show } = useActions();
  const there = useHardware();
  if (!there && single) return null;
  return (
    <>
      <View style={styles.line} />
      <Section title={tr("Keyboard")}>
        <Switch
          id="keys"
          label={tr("Single-key shortcuts")}
          detail={tr(
            "Turn this off if a screen reader, voice control or an extension needs these keys.",
          )}
          value={single}
          onChange={setKeys}
        />
        <View style={styles.start}>
          <Button
            id="shortcuts"
            label={tr("Show shortcuts")}
            onPress={() => show("Shortcuts")}
          />
        </View>
      </Section>
    </>
  );
}

/** An appearance with a small picture of the workspace in it. */
function Sample(props: { name: Theme; chosen: boolean; onPress: () => void }) {
  const styles = useStyles();
  const { name, chosen } = props;
  // The longest name beside its check stays on one line. With a larger font
  // fewer pictures are beside each other.
  const minWidth = 40 + 60 * useWindowDimensions().fontScale;
  return (
    <Press
      id={"theme-" + name}
      accessibilityRole="radio"
      aria-checked={chosen}
      {...tabStop(chosen)}
      onPress={props.onPress}
      fill={chosen ? "tint" : "none"}
      style={[styles.sample, { minWidth }, chosen && styles.chosen]}
    >
      <View aria-hidden style={styles.picture}>
        {name !== "dark" && <Workspace colors={light} />}
        {name !== "light" && (
          <Workspace colors={dark} half={name === "system"} />
        )}
      </View>
      <View style={styles.caption}>
        <Text kind="label" style={styles.name}>
          {{ light: tr("Light"), dark: tr("Dark"), system: tr("System") }[name]}
        </Text>
        {chosen && <Icon name="check" size={15} />}
      </View>
    </Press>
  );
}

/** The workspace in the colors of one theme, or only its right `half`. */
function Workspace({ colors, half }: { colors: Colors; half?: boolean }) {
  const styles = useStyles();
  const bar = (key: number | string, style: object) => (
    <View key={key} style={[{ backgroundColor: colors.ink }, style]} />
  );
  return (
    <View style={[StyleSheet.absoluteFill, half && styles.half]}>
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.workspace,
          half && styles.whole,
          { backgroundColor: colors.bg },
        ]}
      >
        <View style={[styles.panel, { backgroundColor: colors.active }]}>
          {[0, 1, 2, 3, 4].map((i) => bar(i, styles.stripe))}
        </View>
        <View style={styles.middle}>
          {bar("mine", styles.mine)}
          <View style={styles.reply}>
            {bar("first", styles.text)}
            {bar("second", styles.text)}
          </View>
          {bar("draft", styles.draft)}
        </View>
      </View>
    </View>
  );
}

/** The browsers that stay signed in. This device holds the token itself. */
function Devices() {
  const styles = useStyles();
  const { api, confirm } = useActions();
  const online = useSession((s) => s.online);
  const [model] = useState(devices);
  const [view, setView] = useState(model.view);
  useEffect(() => {
    if (!online) return;
    let current = true;
    void api(model.path)
      .then(model.load, model.fail)
      .then(() => {
        if (current) setView(model.view());
      });
    return () => {
      current = false;
    };
  }, [api, model, online]);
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
  if (!view.rows.length && !view.note) return null;
  return (
    <>
      <View style={styles.line} />
      <Section title={view.title}>
        {view.rows.map((device) => {
          const { key, label, detail, note, action } = device;
          return (
            <View key={key} testID={"device-" + key} style={styles.device}>
              <View style={styles.name}>
                <Text kind="label">{label}</Text>
                <Text kind="small">{detail}</Text>
                {!!note && (
                  <Text kind="small" tone={action ? "red" : undefined}>
                    {note}
                  </Text>
                )}
              </View>
              {action && (
                <Button
                  id={"revoke-" + key}
                  kind="danger"
                  label={action.label}
                  busy={action.busy}
                  onPress={() => void revoke(device)}
                />
              )}
            </View>
          );
        })}
        {!!view.note && <Text kind="small">{view.note}</Text>}
      </Section>
    </>
  );
}

function Environment(props: { report: ReturnType<typeof readiness> }) {
  const styles = useStyles();
  const { title, rows, note } = props.report;
  return (
    <Card id="readiness">
      <Text kind="heading">{title}</Text>
      {!!note && <Text kind="small">{note}</Text>}
      {rows.map(({ key, label, text, tone, command }) => (
        <View key={key} style={styles.check}>
          <View style={styles.result}>
            <Text style={styles.role}>{label}</Text>
            <Text kind="small" tone={tone && "red"}>
              {text}
            </Text>
          </View>
          {!!command && (
            <Text kind="small" selectable style={styles.command}>
              {command}
            </Text>
          )}
        </View>
      ))}
    </Card>
  );
}

function About() {
  const health = useReading("health");
  const daemon = health ? version(health) : undefined;
  const [license, setLicense] = useState<{ title: string; path: string }>();
  const more = <Icon name="right" size={16} tone="muted" />;
  const parts = [
    {
      id: "icons",
      name: "Lucide",
      use: tr("Icons"),
      path: "/lucide-license.txt",
    },
    ...fonts.map(({ name, path }) => ({
      id: "font-" + name,
      name,
      use: tr("Font"),
      path,
    })),
  ];
  return (
    <>
      <Card id="about">
        <Text kind="title">Aeolus</Text>
        <View>
          {daemon?.lines.map(({ key, label, text }) => (
            <Fact key={key} label={label!}>
              {text}
            </Fact>
          ))}
          {health === null && <Text tone="muted">{tr("Offline")}</Text>}
        </View>
        <Rows>
          <Row
            id="license"
            title={tr("Open source license")}
            trailing={more}
            onPress={() =>
              setLicense({ title: tr("Open source license"), path: "/license" })
            }
          />
          <Repository source={daemon?.source} />
        </Rows>
      </Card>
      <Card>
        <Text kind="heading">{tr("Third-party licenses")}</Text>
        <Rows>
          {parts.map(({ id, name, use, path }) => (
            <Row
              key={id}
              id={id}
              title={name}
              detail={use}
              trailing={more}
              onPress={() => setLicense({ title: name, path })}
            />
          ))}
        </Rows>
      </Card>
      {license && (
        <Sheet title={license.title} onClose={() => setLicense(undefined)}>
          <License path={license.path} />
        </Sheet>
      )}
    </>
  );
}

function Repository({ source = repository }: { source?: string }) {
  return (
    <Row
      id="source"
      title={tr("Source repository")}
      trailing={<Icon name="external" size={16} tone="muted" />}
      href={source}
    />
  );
}

/** A public text beside the API. The listener serves it without a token. */
function License({ path }: { path: string }) {
  const styles = useStyles();
  const { host, port } = useSession((s) => s.connection)!;
  const [text, setText] = useState<string | null>();
  useEffect(() => {
    const parsed = parseAddress(host, String(port));
    if ("problem" in parsed) return setText(null);
    const { origin } = parsed.address;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 16000);
    platform(origin)
      .fetch(origin + path, { redirect: "manual", signal: abort.signal })
      .then((answer) =>
        answer.status === 200 ? answer.text() : Promise.reject(Error()),
      )
      // Its lines are broken for 80 columns. Keep only the paragraphs.
      .then((raw) => setText(raw.replace(/(\S) *\n(?=\S)/g, "$1 ")))
      .catch(() => setText(null))
      .finally(() => clearTimeout(timer));
    return () => abort.abort();
  }, [host, port, path]);
  if (text === undefined) return <Spinner size={16} tone="accent" />;
  // The repository has the same text.
  if (text === null)
    return (
      <>
        <Text tone="muted">{tr("unavailable")}</Text>
        <Rows>
          <Repository />
        </Rows>
      </>
    );
  return (
    <Text testID="license-text" selectable style={styles.license}>
      {text}
    </Text>
  );
}

const useStyles = themed((c) => ({
  content: { gap: 18 },
  general: { gap: 18 },
  hidden: { display: "none" },
  line: { height: 1, backgroundColor: c.line },
  start: { alignItems: "flex-start" },
  samples: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  sample: {
    flex: 1,
    padding: 5,
    borderWidth: 1.5,
    borderColor: c.line,
    borderRadius: radius.card,
  },
  chosen: { borderColor: c.ink, backgroundColor: c.active },
  picture: {
    height: 78,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: 8,
  },
  workspace: { flexDirection: "row" },
  half: { left: "50%", overflow: "hidden" },
  whole: { left: "-100%" },
  panel: { width: "22%", gap: 8, paddingHorizontal: 4, paddingTop: 11 },
  stripe: { height: 4, opacity: 0.11 },
  middle: {
    flex: 1,
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 9,
  },
  mine: {
    width: "50%",
    height: 9,
    alignSelf: "flex-end",
    borderRadius: 5,
    opacity: 0.2,
  },
  reply: { gap: 6 },
  text: { width: "78%", height: 4, opacity: 0.2 },
  draft: { height: 14, borderRadius: 4, opacity: 0.2 },
  caption: {
    minHeight: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 5,
    paddingRight: 3,
    paddingTop: 4,
  },
  name: { flex: 1, minWidth: 0 },
  device: { flexDirection: "row", alignItems: "center", gap: 12 },
  check: { gap: 4, paddingTop: 9, borderTopWidth: 1, borderTopColor: c.line },
  result: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    columnGap: 12,
  },
  // The result goes to its own line before a word of the role breaks.
  role: { flexGrow: 1, flexShrink: 1 },
  command: { fontFamily: mono, color: c.body },
  license: { fontSize: 13, lineHeight: 20 },
}));
