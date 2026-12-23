import { useEffect, useState } from "react";
import { View } from "react-native";
import { parseAddress } from "../../../client/address.js";
import { devices } from "../../../client/devices.js";
import {
  hasChecks,
  readiness,
  repository,
  version,
} from "../../../client/environment.js";
import { tr } from "../../../client/text.js";
import { dark, light } from "../../../client/theme.js";
import { fonts, platform } from "../platform";
import { useActions, useSession } from "../session";
import {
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
  tabKeys,
  tabStop,
  Text,
  themed,
  touch,
} from "../ui";
import { mono, settings } from "../ui/platform";
import { Connection } from "./Connection";

type Tab = "general" | "environment" | "about";

export function Settings() {
  const styles = useStyles();
  const checks = useSession((s) => hasChecks(s.state));
  const [chosen, setTab] = useState<Tab>("general");
  const report = readiness(useReading(checks && "environment"));
  const tabs = (["general", "environment", "about"] as const).filter(
    (key) => checks || key !== "environment",
  );
  const labels = {
    general: tr("General"),
    environment: tr("Environment"),
    about: tr("About"),
  };
  const tab = tabs.includes(chosen) ? chosen : "general";
  return (
    <Page id="settings" width={settings}>
      <View
        {...tabKeys}
        accessibilityRole="tablist"
        accessibilityLabel={tr("Settings")}
        style={styles.tabs}
      >
        {tabs.map((key) => (
          <Choice
            key={key}
            id={"tab-" + key}
            role="tab"
            label={labels[key]}
            // The dot in words
            detail={
              key === "environment" && report.issue ? report.title : undefined
            }
            chosen={key === tab}
            onPress={() => setTab(key)}
          />
        ))}
      </View>
      {/* Keeps what was typed while another tab shows. */}
      <View style={[styles.general, tab !== "general" && styles.hidden]}>
        <General />
      </View>
      {tab === "environment" && <Environment report={report} />}
      {tab === "about" && <About />}
    </Page>
  );
}

function Choice(props: {
  id: string;
  role: "tab" | "radio";
  label: string;
  /** Announced with the label and marked with a dot. */
  detail?: string;
  chosen: boolean;
  onPress: () => void;
}) {
  const styles = useStyles();
  const { role, label, detail, chosen } = props;
  return (
    <Press
      id={props.id}
      accessibilityRole={role}
      accessibilityLabel={detail ? label + " · " + detail : label}
      // react-native-web knows only these names of the state.
      aria-selected={role === "tab" ? chosen : undefined}
      aria-checked={role === "radio" ? chosen : undefined}
      {...(role === "tab" && tabStop(chosen))}
      onPress={props.onPress}
      fill={chosen ? "tint" : "none"}
      style={[styles.choice, chosen && styles.active]}
    >
      <Text
        kind="label"
        tone={chosen ? "ink" : "mid"}
        style={!chosen && styles.plain}
      >
        {label}
      </Text>
      {!!detail && <View style={styles.issue} />}
    </Press>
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
  const { setTheme, setLanguage } = useActions();
  return (
    <>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={tr("Appearance")}
      >
        <Section
          title={tr("Appearance")}
          action={
            <Choice
              id="theme-system"
              role="radio"
              label={tr("System")}
              chosen={theme === "system"}
              onPress={() => setTheme("system")}
            />
          }
        >
          <View style={styles.samples}>
            <Sample name="light" />
            <Sample name="dark" />
          </View>
        </Section>
      </View>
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
      <View style={styles.line} />
      <Connection />
      <Devices />
    </>
  );
}

/** A small picture of the workspace in the colors of one theme. */
function Sample({ name }: { name: "light" | "dark" }) {
  const styles = useStyles();
  const chosen = useSession((s) => s.preferences.theme === name);
  const { setTheme } = useActions();
  const colors = { light, dark }[name];
  const bar = (key: number | string, style: object) => (
    <View key={key} style={[{ backgroundColor: colors.ink }, style]} />
  );
  const panel = (
    <View style={[styles.panel, { backgroundColor: colors.active }]}>
      {[0, 1, 2, 3, 4].map((i) => bar(i, styles.stripe))}
    </View>
  );
  return (
    <Press
      id={"theme-" + name}
      accessibilityRole="radio"
      aria-checked={chosen}
      onPress={() => setTheme(name)}
      style={[styles.sample, chosen && styles.chosen]}
    >
      <View
        aria-hidden
        style={[
          styles.picture,
          { backgroundColor: colors.bg, borderColor: colors.line },
        ]}
      >
        {panel}
        <View style={styles.middle}>
          {bar("mine", styles.mine)}
          <View style={styles.reply}>
            {bar("first", styles.text)}
            {bar("second", styles.text)}
          </View>
          {bar("draft", styles.draft)}
        </View>
        {panel}
      </View>
      <View style={styles.caption}>
        <Icon name={name === "light" ? "sun" : "moon"} size={15} />
        <Text kind="label" style={[styles.plain, styles.name]}>
          {name === "light" ? tr("Light") : tr("Dark")}
        </Text>
        {chosen && <Icon name="check" size={15} />}
      </View>
    </Press>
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
      {rows.map(({ key, label, text, tone, command }) => (
        <View key={key} style={styles.check}>
          <View style={styles.result}>
            <Text style={styles.name}>{label}</Text>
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
      {!!note && <Text kind="small">{note}</Text>}
    </Card>
  );
}

function About() {
  const health = useReading("health");
  const daemon = health ? version(health) : undefined;
  const [license, setLicense] = useState<{ title: string; path: string }>();
  const more = <Icon name="right" size={16} tone="muted" />;
  return (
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
        <Row
          id="icons"
          title={tr("Icons")}
          detail="Lucide"
          trailing={more}
          onPress={() =>
            setLicense({ title: "Lucide", path: "/lucide-license.txt" })
          }
        />
        {fonts.map(({ name, path }) => (
          <Row
            key={name}
            id={"font-" + name}
            title={tr("Font")}
            detail={name}
            trailing={more}
            onPress={() => setLicense({ title: name, path })}
          />
        ))}
      </Rows>
      {license && (
        <Sheet title={license.title} onClose={() => setLicense(undefined)}>
          <License path={license.path} />
        </Sheet>
      )}
    </Card>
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
  tabs: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 3,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  choice: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: radius.control,
  },
  general: { gap: 18 },
  hidden: { display: "none" },
  active: { backgroundColor: c.active },
  plain: { fontWeight: "400" },
  issue: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.amber },
  line: { height: 1, backgroundColor: c.line },
  samples: { flexDirection: "row", gap: 14 },
  sample: {
    flex: 1,
    padding: 5,
    borderWidth: 1.5,
    borderColor: c.line,
    borderRadius: radius.card,
  },
  chosen: { borderColor: c.mid },
  picture: {
    height: 78,
    flexDirection: "row",
    overflow: "hidden",
    borderWidth: 1,
    borderRadius: 8,
  },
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
    gap: 8,
    paddingHorizontal: 7,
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
  command: { fontFamily: mono, color: c.body },
  license: { fontSize: 13, lineHeight: 20 },
}));
