// Every component in every state, for development. See app/AGENTS.md.
import { memo, useMemo, useState, type ReactNode } from "react";
import { FlatList, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { language, tr, translations } from "../../client/text.js";
import chinese from "../../ui/zh-CN.json";
import { Root } from "./App";
import { Runs } from "./GalleryRuns";
import { Strips } from "./GalleryUsage";
import {
  AgentMark,
  Brand,
  SubjectMark,
  Glass,
  Appear,
  Badge,
  bar,
  Button,
  CompactButton,
  Card,
  confirm,
  Dot,
  Elapsed,
  Empty,
  Fact,
  Field,
  Fold,
  Icon,
  IconButton,
  Markdown,
  MenuPlace,
  Meter,
  Options,
  Page,
  Panels,
  Row,
  Rows,
  Section,
  Segments,
  Sheet,
  Spinner,
  Switch,
  Tabs,
  Text,
  toast,
  useBottom,
  useReducedMotion,
  type Theme,
  type Tone,
} from "./ui";

translations(chinese);

const reply = `# Build report
The **release** build finished in \`4m 12s\`. See [the log](https://example.com/log)
for *every* step, ~~including~~ except the cached ones.

## Next steps
1. Check \`src/server/web.ts\` for the header
2. Run the suites
   - [x] unit tests
   - [ ] browser suite with a long line that wraps to the next one
3. Merge

> The listener refuses a redirect. The token never leaves the origin.

\`\`\`ts
export function origin(host: string, port: number): string { return \`http://\${host}:\${port}\`; }
const answer = 42;
\`\`\`

| Suite | Result | Notes |
| --- | --- | --- |
| TypeScript | 1280 passed | Four shards |
| Browser | 18 passed | Phone and desktop widths, both themes |

---
中文段落也应当有合适的行距。<b>HTML</b> 保持原样，[unsafe](javascript:alert) 没有地址。`;

export function Gallery() {
  const [theme, setTheme] = useState<Theme>("system");
  const [locale, setLocale] = useState("en");
  const [long, setLong] = useState(false);
  const [drawer, setDrawer] = useState<"left" | "right">();
  language(locale);
  return (
    <Root theme={theme}>
      <Panels
        key={locale}
        left={<Side title={tr("Projects")} />}
        right={<Side title={tr("Activity")} />}
        names={{ left: tr("Projects"), right: tr("Activity") }}
        open={drawer}
        onOpen={setDrawer}
      >
        <Head onDrawer={setDrawer} />
        <View style={styles.settings}>
          <Segments
            id="theme"
            label={tr("Appearance")}
            options={(["system", "light", "dark"] as Theme[]).map((value) => ({
              value,
              label: value,
            }))}
            value={theme}
            onChange={setTheme}
          />
          <Segments
            id="short"
            label="Short names"
            options={[
              { value: 1, label: "1" },
              { value: 2, label: "i" },
            ]}
            value={1}
            onChange={() => {}}
          />
          <Segments
            id="language"
            label={tr("Language")}
            options={[
              { value: "en", label: "en" },
              { value: "zh-CN", label: "中文" },
            ]}
            value={locale}
            onChange={setLocale}
          />
          <Button
            id="long"
            label={long ? "Components" : "Long list"}
            onPress={() => setLong(!long)}
          />
        </View>
        {long ? <Long /> : <Components />}
      </Panels>
    </Root>
  );
}

function Head(props: { onDrawer: (side: "left" | "right") => void }) {
  const { top } = useSafeAreaInsets();
  return (
    <View style={[styles.head, { paddingTop: top }]}>
      <IconButton
        id="left"
        glass
        label={tr("Projects")}
        icon="menu"
        onPress={() => props.onDrawer("left")}
      />
      <Text kind="title" style={styles.grow}>
        Gallery
      </Text>
      <IconButton
        id="right"
        glass
        label={tr("Activity")}
        icon="panel"
        mark="accent"
        onPress={() => props.onDrawer("right")}
      />
    </View>
  );
}

// uiautomator reads no screen that changes every second. Hold the clock with
// the spinners.
function Clock() {
  const [started] = useState(Date.now);
  const still = useReducedMotion();
  return <Elapsed since={still ? undefined : started} elapsed={65000} />;
}

function Side({ title }: { title: string }) {
  const [selected, setSelected] = useState(0);
  return (
    <View style={styles.side}>
      <Text kind="title">{title}</Text>
      {["Compiler review", "Driver", "Release notes for a long title"].map(
        (name, i) => (
          <Row
            key={name}
            title={name}
            detail={i === 1 ? "Waiting for quota" : undefined}
            selected={i === selected}
            trailing={
              i === 0 ? (
                <Spinner />
              ) : (
                i === 1 && <Icon name="clock" size={15} tone="muted" />
              )
            }
            onPress={() => setSelected(i)}
          />
        ),
      )}
    </View>
  );
}

function Components() {
  const [sheet, setSheet] = useState<
    "short" | "long" | "form" | "menu" | "float"
  >();
  const [text, setText] = useState("");
  const [note, setNote] = useState("A field that grows\nwith its text");
  const [on, setOn] = useState(true);
  const [one, setOne] = useState<number[]>([0]);
  const [many, setMany] = useState<number[]>([1]);
  const [size, setSize] = useState("medium");
  const [level, setLevel] = useState("low");
  const [tab, setTab] = useState("general");
  const [left, setLeft] = useState(0.64);
  const close = () => setSheet(undefined);
  const nothing = () => {};
  const choices = [
    { value: 0, label: "Core", detail: "The daemon and its storage" },
    { value: 1, label: "Terminal" },
    { value: 2, label: "Unavailable", disabled: true },
  ];
  return (
    <Page id="components">
      <Section title="Text">
        <Text kind="hero">Hero</Text>
        <Text kind="title">Title</Text>
        <Text kind="heading">Heading</Text>
        <Text kind="label">Label</Text>
        <Text kind="reading">Reading. 阅读文字</Text>
        <Text>Body. 正文</Text>
        <Text kind="small">Small. 小号文字</Text>
        <Flow>
          {(
            [
              "ink",
              "mid",
              "muted",
              "accent",
              "green",
              "amber",
              "red",
              "orange",
            ] as Tone[]
          ).map((tone) => (
            <Text key={tone} tone={tone}>
              {tone}
            </Text>
          ))}
        </Flow>
      </Section>
      <Section title="Buttons">
        <Flow>
          <Button label="Default" onPress={nothing} />
          <Button label="i" onPress={nothing} />
          <Button label="Primary" kind="primary" onPress={nothing} />
          <Button label="Danger" kind="danger" onPress={nothing} />
          <Button label="Quiet" kind="quiet" onPress={nothing} />
          <Button label="With icon" icon="refresh" onPress={nothing} />
          <Button label="Disabled" disabled onPress={nothing} />
          <Button label="Busy" busy onPress={nothing} />
          <Button label="Busy" kind="primary" busy onPress={nothing} />
        </Flow>
        <Flow>
          <CompactButton label="Compact" onPress={nothing} />
          <CompactButton label="Primary" kind="primary" onPress={nothing} />
          <CompactButton
            label="Quiet"
            kind="quiet"
            icon="link"
            onPress={nothing}
          />
          <CompactButton label="Disabled" disabled onPress={nothing} />
          <CompactButton label="Chosen" pressed onPress={nothing} />
          <CompactButton label="Busy" busy onPress={nothing} />
        </Flow>
        <Flow>
          <IconButton label="Quiet" icon="settings" onPress={nothing} />
          <IconButton
            label="Mark"
            icon="inbox"
            mark="amber"
            onPress={nothing}
          />
          {[
            { text: "3", tone: "amber" as Tone },
            { text: "3", tone: "muted" as Tone },
            { text: "99+", tone: "amber" as Tone },
          ].map((badge) => (
            <IconButton
              key={badge.text + badge.tone}
              label={badge.text + " waiting"}
              icon="menu"
              badge={badge}
              onPress={nothing}
            />
          ))}
          <IconButton
            label="Border"
            kind="default"
            icon="add"
            onPress={nothing}
          />
          <IconButton
            label="Send"
            kind="primary"
            icon="send"
            onPress={nothing}
          />
          <IconButton
            label="Busy"
            kind="primary"
            icon="send"
            busy
            onPress={nothing}
          />
          <IconButton
            label="Off"
            kind="primary"
            icon="send"
            disabled
            onPress={nothing}
          />
        </Flow>
      </Section>
      <Section
        title="Status"
        count={12}
        action={<Badge count={3} tone="accent" />}
      >
        <Flow>
          <Brand />
          <SubjectMark mark={{ icon: "radio", color: "grape" }} />
          <Glass style={styles.island}>
            <Icon name="pulse" tone="green" />
          </Glass>
          {["claude", "codex", "agy", "other"].map((agent) => (
            <AgentMark key={agent} agent={agent} size={22} />
          ))}
          <Dot />
          <Dot tone="amber" />
          <Dot tone="red" />
          <Spinner />
          <Spinner tone="accent" size={22} />
          <Badge count={1280} />
          <Badge count={7} tone="amber" />
          <Clock />
          <Elapsed elapsed={3723000} />
        </Flow>
      </Section>
      <Section title="Rows">
        <Rows>
          <Row icon="chat" title="Console" selected onPress={nothing} />
          <Row
            title="Compiler review"
            detail="Reading src/control/dispatcher.ts and its tests"
            leading={<AgentMark agent="claude" />}
            trailing={<Spinner />}
            onPress={nothing}
          />
          <Row icon="project" title="Disabled" disabled onPress={nothing} />
          <Row icon="alert" tone="red" title="Text only" />
        </Rows>
      </Section>
      <Card>
        <Text kind="heading">Card</Text>
        <Fact label="Model">sample-model</Fact>
        <Fact label="Directory">
          /home/user/projects/a-very-long-name/with/parts
        </Fact>
        <Fact label="Architect">
          <AgentMark agent="codex" size={15} />
          <Text kind="small">Codex</Text>
        </Fact>
      </Card>
      <Card tone="accent" soft>
        <Text kind="label">Marked and tinted</Text>
        <View testID="meter">
          <Meter
            label="5 hours"
            value={left * 100 + "% left"}
            ratio={left}
            note="Reset 14:20"
          />
        </View>
        <Meter label="Week" value="12% left" ratio={0.12} low />
        <Meter label="Month" value="unavailable" />
        <Button
          id="spend"
          label="Another value"
          onPress={() => setLeft(left === 0.64 ? 0.16 : 0.64)}
        />
      </Card>
      <Fold id="closed" title="Closed section" detail="3">
        <Text testID="closed-content">Content</Text>
      </Fold>
      <Fold id="opened" title="Open section" open>
        <Text testID="opened-content">The content mounts when it opens.</Text>
      </Fold>
      <Section title="Fields">
        <Field
          id="text"
          label="Label"
          placeholder="Placeholder"
          hint="A hint"
          value={text}
          onChangeText={setText}
        />
        <Field
          label="Wrong"
          error="Enter a port from 1 to 65535."
          value="70000"
          onChangeText={nothing}
        />
        <Field
          label="Disabled"
          editable={false}
          value="100.64.0.1"
          onChangeText={nothing}
        />
        <Field
          id="note"
          label="Multiline"
          multiline
          value={note}
          onChangeText={setNote}
        />
      </Section>
      <Section title="Choices">
        <Switch
          id="switch"
          label="Delegation"
          detail="Jobs may run on executors"
          value={on}
          onChange={setOn}
        />
        <Switch label="Saving" value={on} busy onChange={setOn} />
        <Switch label="Disabled" value={!on} disabled onChange={setOn} />
        <Segments
          id="size"
          label="Size"
          options={["small", "medium", "large"].map((value) => ({
            value,
            label: value,
          }))}
          value={size}
          onChange={setSize}
        />
        <Segments
          id="level"
          label="Reasoning"
          options={[
            "Default · high",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
          ].map((value) => ({ value, label: value }))}
          value={level}
          onChange={setLevel}
        />
        <Options
          id="one"
          label="One"
          options={choices}
          value={one}
          onChange={setOne}
        />
        <Options
          id="many"
          label="Several"
          multiple
          options={choices}
          value={many}
          onChange={setMany}
        />
      </Section>
      <Section title="Tabs">
        <Tabs
          id="tab"
          label="Tabs"
          options={[
            { value: "general", label: "General" },
            { value: "checks", label: "Environment", mark: "Setup required" },
            { value: "about", label: "About" },
          ]}
          value={tab}
          onChange={setTab}
        />
        <Appear id="page" still again={tab}>
          <Text>{tab}</Text>
        </Appear>
      </Section>
      <Section title="Overlays">
        <Flow>
          <Button
            id="sheet"
            label="Short sheet"
            onPress={() => setSheet("short")}
          />
          <Button
            id="long-sheet"
            label="Long sheet"
            onPress={() => setSheet("long")}
          />
          <Button id="form" label="Form" onPress={() => setSheet("form")} />
          <MenuPlace>
            <Button id="menu" label="Menu" onPress={() => setSheet("menu")} />
          </MenuPlace>
          <Button
            id="open-float"
            label="Floating screen"
            onPress={() => setSheet("float")}
          />
          <Button
            id="toast"
            label="Toast"
            onPress={() => toast(tr("Offline. Draft kept."))}
          />
          <Button
            id="ask"
            label="Confirm"
            onPress={() =>
              void confirm({
                title: tr("Stop task “{name}”?").replace("{name}", "Driver"),
                text: tr(
                  "Confirm only after all related processes have stopped.",
                ),
                action: tr("Stop task"),
                danger: true,
              }).then((yes) => toast(String(yes)))
            }
          />
        </Flow>
      </Section>
      <Section title="Turns">
        <Runs />
      </Section>
      <Section title="Usage">
        <Strips />
      </Section>
      <Section title="Markdown">
        <Markdown text={reply} />
      </Section>
      <Empty
        icon="wind"
        title="Nothing here"
        detail="An empty list explains itself."
        action={{ label: "New project", icon: "add", onPress: nothing }}
      />
      {sheet === "short" && (
        <Sheet title="Short sheet" onClose={close}>
          <Text tone="mid">Swipe down anywhere.</Text>
          <Rows>
            <Row icon="new" title="New project" onPress={nothing} />
            <Row
              icon="search"
              title="Search"
              onPress={() => setSheet("long")}
            />
          </Rows>
        </Sheet>
      )}
      {sheet === "float" && <Floating text={note} onClose={close} />}
      {sheet === "menu" && (
        <Sheet menu title="Menu" onClose={close}>
          <Rows>
            <Row icon="new" title="New project" onPress={close} />
            <Row icon="search" title="Search" onPress={close} />
          </Rows>
        </Sheet>
      )}
      {sheet === "long" && (
        <Sheet
          title="Long sheet"
          onClose={close}
          footer={
            <Button id="done" kind="primary" label="Done" onPress={close} />
          }
        >
          <Markdown text={reply} />
          <Markdown text={reply} />
        </Sheet>
      )}
      {sheet === "form" && (
        <Sheet
          title="Form"
          onClose={close}
          footer={<Button kind="primary" label="Create" onPress={close} />}
        >
          <Field
            id="sheet-first"
            autoFocus
            label="Directory"
            value={text}
            onChangeText={setText}
          />
          <Options
            label="One"
            options={choices}
            value={one}
            onChange={setOne}
          />
          <Field
            id="sheet-last"
            label="First message"
            multiline
            value={note}
            onChangeText={setNote}
          />
        </Sheet>
      )}
    </Page>
  );
}

/** Another screen above this one, with a field that is always at its end. */
function Floating(props: { text: string; onClose: () => void }) {
  const bottom = useBottom();
  const [text, setText] = useState(props.text);
  return (
    <Sheet
      title="Floating screen"
      onClose={props.onClose}
      float={{
        heading: (
          <View style={styles.name}>
            <Text kind="title" lines={1} style={styles.grow}>
              A floating screen with a title that is too long for a phone
            </Text>
            <IconButton
              id="float-toast"
              label="Toast"
              icon="link"
              onPress={() => toast("Below the heading")}
            />
          </View>
        ),
      }}
    >
      <ScrollView style={styles.grow} contentContainerStyle={styles.row}>
        <Markdown text={reply} />
        <Markdown text={reply} />
      </ScrollView>
      <View style={[styles.side, { marginBottom: bottom }]}>
        <Field
          id="float-field"
          label="Message"
          multiline
          value={text}
          onChangeText={setText}
        />
      </View>
    </Sheet>
  );
}

const Flow = ({ children }: { children: ReactNode }) => (
  <View style={styles.flow}>{children}</View>
);

// A conversation of 400 replies, some of them very long.
function Long() {
  const rows = useMemo(
    () =>
      Array.from({ length: 400 }, (_, i) => ({
        id: String(i),
        text: `**Reply ${i}**\n\n` + reply.repeat(i % 20 === 0 ? 12 : 1),
      })),
    [],
  );
  return (
    <FlatList
      testID="rows"
      inverted
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item }) => <LongRow text={item.text} />}
      initialNumToRender={3}
    />
  );
}
const LongRow = memo(({ text }: { text: string }) => (
  <View style={styles.row}>
    <Markdown text={text} />
  </View>
));

const styles = StyleSheet.create({
  grow: { flex: 1 },
  head: {
    minHeight: bar,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 6,
  },
  settings: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    paddingHorizontal: 10,
    gap: 6,
  },
  name: { flexDirection: "row", alignItems: "center" },
  side: { padding: 16, gap: 4 },
  island: { paddingHorizontal: 18, paddingVertical: 10 },
  flow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 10,
  },
  row: { padding: 18 },
});
