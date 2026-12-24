import { SidePage } from "./SidePage";
import { useEffect, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { parseAddress } from "../../../client/address.js";
import { rule } from "../../../client/archive.js";
import {
  hasChecks,
  readiness,
  repository,
  version,
} from "../../../client/environment.js";
import { date, tr } from "../../../client/text.js";
import { dark, light } from "../../../client/theme.js";
import { useHardware } from "../keys";
import { fonts, platform } from "../platform";
import { useActions, useSession } from "../session";
import {
  Appear,
  AgentMark,
  Button,
  IconButton,
  Dot,
  Card,
  Fact,
  Icon,
  Press,
  radius,
  Row,
  Rows,
  Brand,
  Group,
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
  const reading = useReading(checks && "environment");
  const report = readiness(reading.value);
  const tabs = [
    { value: "general", label: tr("General") },
    ...(checks
      ? [
          {
            value: "environment",
            label: tr("Environment"),
            mark: report.issue
              ? report.title
              : reading.failed
                ? tr("Refresh failed")
                : undefined,
          },
        ]
      : []),
    { value: "about", label: tr("About") },
  ];
  const tab = tabs.some((t) => t.value === chosen) ? chosen : "general";
  return (
    <SidePage id="settings" width={settings}>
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
        {tab === "environment" && (
          <Environment report={report} reading={reading} />
        )}
        {tab === "about" && <About />}
      </Appear>
    </SidePage>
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
  const [snapshot, setSnapshot] = useState<{
    value?: any;
    at?: number;
    failed?: boolean;
    busy?: boolean;
  }>({});
  const [revision, request] = useState(0);
  useEffect(() => {
    if (!path) return;
    let current = true;
    const failed = () => {
      if (current)
        setSnapshot((old) => ({
          ...old,
          value: old.value ?? null,
          busy: false,
          failed: true,
        }));
    };
    if (online) {
      setSnapshot((old) => ({ ...old, busy: true }));
      api(path).then((value) => {
        if (current) setSnapshot({ value, at: Date.now() });
      }, failed);
    } else failed();
    return () => {
      current = false;
    };
  }, [api, path, online, revision]);
  return { ...snapshot, online, refresh: () => request(revision + 1) };
}

function General() {
  const styles = useStyles();
  const { theme, language } = useSession((s) => s.preferences);
  const archive = useSession((s) => rule(s.state));
  const { setTheme, setLanguage } = useActions();
  return (
    <>
      <Group title={tr("Appearance")}>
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
      </Group>
      <Group title={tr("Language")} compact>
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
      </Group>
      <Keyboard />
      <Connection />
      {!!archive && (
          <Group title={tr("Archive")}>
            <Text testID="archive-rule" kind="small">
              {archive}
            </Text>
          </Group>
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
      <Group title={tr("Keyboard")}>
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
      </Group>
  );
}

/** An appearance with a small picture of the workspace in it. */
function Sample(props: { name: Theme; chosen: boolean; onPress: () => void }) {
  const styles = useStyles();
  const { name, chosen } = props;
  // The longest name beside its check stays on one line. With a larger font
  // fewer pictures are beside each other.
  const { width, fontScale } = useWindowDimensions();
  const minWidth = 20 + 54 * fontScale;
  return (
    <Press
      id={"theme-" + name}
      accessibilityRole="radio"
      aria-checked={chosen}
      {...tabStop(chosen)}
      onPress={props.onPress}
      fill="none"
      style={[styles.sample, { minWidth }]}
    >
      <View
        aria-hidden
        style={[
          styles.picture,
          width >= 800 && styles.widePicture,
          chosen && styles.chosen,
        ]}
      >
        {name !== "dark" && <Workspace colors={light} />}
        {name !== "light" && (
          <Workspace colors={dark} half={name === "system"} />
        )}
      </View>
      <View style={styles.caption}>
        <Text kind="label" tone={chosen ? "green" : "body"} style={styles.name}>
          {{ light: tr("Light"), dark: tr("Dark"), system: tr("System") }[name]}
        </Text>
        {chosen && <Icon name="circleCheck" tone="green" size={15} />}
      </View>
    </Press>
  );
}

/** The workspace in the colors of one theme, or only its right `half`. */
function Workspace({ colors, half }: { colors: Colors; half?: boolean }) {
  const styles = useStyles();
  return (
    <View style={[StyleSheet.absoluteFill, half && styles.half]}>
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.workspace,
          half && styles.whole,
          { backgroundColor: colors.skyLilac },
        ]}
      >
        <View style={[styles.glow, { backgroundColor: colors.skyBlue }]} />
        <View style={[styles.miniTitle, { backgroundColor: colors.ink }]} />
        <View style={[styles.miniReply, { backgroundColor: colors.glass }]} />
        <View style={styles.miniDock}>
          <View style={[styles.pill, { backgroundColor: colors.glass }]} />
          <View style={[styles.dot, { backgroundColor: colors.glass }]} />
        </View>
      </View>
    </View>
  );
}

function Environment({
  report,
  reading,
}: {
  report: ReturnType<typeof readiness>;
  reading: ReturnType<typeof useReading>;
}) {
  const styles = useStyles();
  const { title, rows, note, issue } = report;
  const { online, at, failed, busy, refresh } = reading;
  const stale = failed && !!at;
  return (
    <View testID="readiness" style={styles.content}>
      <Card>
        <View style={styles.summary}>
          <View style={[styles.glyph, (issue || stale) && styles.attention]}>
            {busy ? (
              <Spinner tone="muted" />
            ) : issue || stale ? (
              <Icon name="alert" tone="amber" size={22} />
            ) : (
              <Icon name="circleCheck" tone="green" size={22} />
            )}
          </View>
          <View style={styles.data}>
            <Text kind="heading">{title}</Text>
            {stale && (
              <Text tone="amber" kind="small">
                {online ? tr("Refresh failed · last snapshot") : tr("Offline")}
              </Text>
            )}
            {!!at && (
              <Text kind="small">
                {tr("Updated")} {date(at, true)}
              </Text>
            )}
          </View>
          <IconButton
            id="refresh-checks"
            icon="refresh"
            label={tr("Refresh")}
            disabled={!online}
            busy={busy}
            onPress={refresh}
          />
        </View>
      </Card>
      {Array.from(new Set(rows.map((row) => row.group))).map((group) => (
        <Group key={group} title={group}>
          {rows
            .filter((row) => row.group === group)
            .map(({ key, label, text, agent, icon, ok, tone, command }, i) => (
              <View key={key} style={[styles.check, i > 0 && styles.divide]}>
                <View style={styles.summary}>
                  {agent ? (
                    <AgentMark agent={agent} />
                  ) : (
                    <Icon name={icon} tone="mid" />
                  )}
                  <Text style={styles.role}>{label}</Text>
                  <View style={styles.result}>
                    {ok && <Dot tone="live" />}
                    <Text
                      kind="small"
                      tone={tone ? "red" : ok ? "green" : "mid"}
                      style={styles.resultText}
                    >
                      {text}
                    </Text>
                  </View>
                </View>
                {!!command && (
                  <Text kind="small" selectable style={styles.command}>
                    {command}
                  </Text>
                )}
              </View>
            ))}
        </Group>
      ))}
      {!!note && (
        <Text kind="small" selectable style={styles.note}>
          {note}
        </Text>
      )}
    </View>
  );
}

function About() {
  const styles = useStyles();
  const health = useReading("health").value;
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
      <View testID="about" style={styles.brand}>
        <Brand size={66} />
        <Text kind="title">Aeolus</Text>
        {!!health?.version && (
          <Text tone="mid">
            {tr("Version")} {health.version}
          </Text>
        )}
      </View>
      <Group>
        <View>
          {daemon?.lines.map(({ key, label, text }) => (
            <View key={key} style={styles.fact}>
              <Icon
                name={key === "version" ? "server" : "codebase"}
                size={18}
                tone="muted"
              />
              <View style={styles.data}>
                <Fact label={key === "version" ? tr("Daemon") : label!}>
                  {text}
                </Fact>
              </View>
            </View>
          ))}
          {health === null && <Text tone="muted">{tr("Offline")}</Text>}
        </View>
        <Rows>
          <Row
            id="license"
            icon="license"
            title={tr("Open source license")}
            trailing={more}
            onPress={() =>
              setLicense({ title: tr("Open source license"), path: "/license" })
            }
          />
          <Repository source={daemon?.source} />
        </Rows>
      </Group>
      <Group title={tr("Third-party licenses")}>
        <Rows>
          {parts.map(({ id, name, use, path }) => (
            <Row
              key={id}
              id={id}
              title={name}
              icon={id === "icons" ? "pen" : "font"}
              trailing={
                <View style={styles.trailing}>
                  <Text kind="small">{use}</Text>
                  {more}
                </View>
              }
              onPress={() => setLicense({ title: name, path })}
            />
          ))}
        </Rows>
      </Group>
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
      icon="code"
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
  start: { alignItems: "flex-start" },
  brand: { alignItems: "center", gap: 6, paddingVertical: 6 },
  fact: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderBottomColor: c.line,
    borderBottomWidth: 1,
  },
  data: { flex: 1, minWidth: 0 },
  trailing: { flexDirection: "row", alignItems: "center", gap: 10 },
  samples: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-evenly",
    paddingTop: 11,
    paddingBottom: 7,
    marginHorizontal: -4,
  },
  sample: {
    flex: 1,
    alignItems: "center",
    maxWidth: 168,
    padding: 2,
    borderRadius: 14,
  },
  picture: {
    width: "100%",
    height: 74,
    overflow: "hidden",
    borderWidth: 2,
    borderColor: "transparent",
    borderRadius: 14,
  },
  widePicture: { height: 96, borderRadius: 18 },
  chosen: { borderColor: c.live },
  workspace: {
    paddingHorizontal: "10%",
    paddingTop: 10,
    paddingBottom: 7,
    gap: 7,
  },
  glow: {
    position: "absolute",
    top: "-120%",
    left: "-45%",
    width: "158%",
    height: "187%",
    borderRadius: "50%",
    opacity: 0.75,
  },
  half: { left: "50%", overflow: "hidden" },
  whole: { left: "-100%" },
  miniTitle: { width: "32%", height: 8, opacity: 0.52, borderRadius: 4 },
  miniReply: { flex: 1, borderRadius: 7 },
  miniDock: { flexDirection: "row", gap: 4, paddingHorizontal: 5 },
  pill: { flex: 1, height: 8, borderRadius: 5 },
  dot: { width: 9, height: 8, borderRadius: 4 },
  caption: {
    minHeight: 32,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingTop: 5,
  },
  name: { flexShrink: 1, textAlign: "center", fontSize: 13 },
  summary: { flexDirection: "row", alignItems: "center", gap: 12 },
  glyph: {
    alignItems: "center",
    justifyContent: "center",
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: c.positive,
  },
  attention: { backgroundColor: c.caution },
  check: {
    gap: 7,
    minHeight: 52,
    justifyContent: "center",
    paddingVertical: 10,
  },
  divide: { borderTopWidth: 1, borderTopColor: c.line },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "45%",
  },
  role: { flex: 1, minWidth: 0 },
  resultText: { flexShrink: 1, textAlign: "right" },
  note: { paddingHorizontal: 18 },
  command: { fontFamily: mono, color: c.body },
  license: { fontSize: 13, lineHeight: 20 },
}));
