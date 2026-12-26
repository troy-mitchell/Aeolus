import { memo, useRef, useState, type ReactNode } from "react";
import {
  PixelRatio,
  ScrollView,
  View,
  type ScrollViewProps,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { lexer } from "marked";
import {
  markdown,
  plainText,
  type Block,
  type Inline,
  type Node,
} from "../../../client/markdown.js";
import { tr } from "../../../client/text.js";
import { IconButton } from "./Button";
import { Icon } from "./Icon";
import { greedy, link, mono, unwrapped } from "./platform";
import { radius } from "./sizes";
import { Span, Text } from "./Text";
import { themed, type Tone } from "./theme";

// A list mounts its rows again while scrolling. Keep recent trees.
const trees = new Map<string, Node[]>();
function parse(text: string) {
  const tree = trees.get(text) ?? markdown(lexer, text);
  trees.delete(text);
  trees.set(text, tree);
  if (trees.size > 200) trees.delete(trees.keys().next().value!);
  return tree;
}

/** A reply as native text. It parses and draws again only for a new `text`. */
export const Markdown = memo(function Markdown(props: { text: string }) {
  return <Blocks nodes={parse(props.text)} />;
});

/** Part of a line, for a caller that draws its own Text. */
export function Emphasis({ nodes }: { nodes: Node[] }) {
  return inline(nodes, useStyles());
}

/** Copies `text` and confirms it with a check mark. */
export function CopyButton(props: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      small
      label={props.label ?? tr("Copy")}
      icon={copied ? "check" : "copy"}
      onPress={() =>
        void Clipboard.setStringAsync(props.text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          },
          () => {},
        )
      }
    />
  );
}

const flowing = new Set([
  "strong",
  "em",
  "del",
  "span",
  "link",
  "codespan",
  "br",
]);
const isInline = (node: Node): node is string | Inline =>
  typeof node === "string" || flowing.has(node.type);

// Neighbouring inline nodes share one Text. Every block gets its own.
function Blocks({ nodes, tone }: { nodes: Node[]; tone?: Tone }) {
  const styles = useStyles();
  const blocks: ReactNode[] = [];
  let run: Node[] = [];
  function flush() {
    if (run.some((node) => typeof node !== "string" || node.trim()))
      blocks.push(<Paragraph key={blocks.length} nodes={run} tone={tone} />);
    run = [];
  }
  for (const node of nodes) {
    if (isInline(node)) run.push(node);
    else {
      flush();
      blocks.push(<BlockView key={blocks.length} node={node} tone={tone} />);
    }
  }
  flush();
  return <View style={styles.blocks}>{blocks}</View>;
}

function Paragraph(props: { nodes: Node[]; tone?: Tone; small?: boolean }) {
  const styles = useStyles();
  return (
    <Text kind={props.small ? "body" : "reading"} tone={props.tone} selectable>
      {inline(props.nodes, styles)}
    </Text>
  );
}

function inline(
  nodes: Node[],
  styles: ReturnType<typeof useStyles>,
): ReactNode {
  return nodes.map((node, i) => {
    if (typeof node === "string") return node;
    switch (node.type) {
      case "br":
        return "\n";
      case "codespan":
        return (
          <Span key={i} style={styles.codespan}>
            {node.text}
          </Span>
        );
      case "link":
        if (!node.href) return inline(node.children, styles);
        return (
          <Span
            key={i}
            accessibilityRole="link"
            {...link(node.href)}
            style={styles.link}
          >
            {inline(node.children, styles)}
          </Span>
        );
      case "span":
        return inline(node.children, styles);
      case "strong":
      case "em":
      case "del":
        return (
          <Span key={i} style={styles[node.type]}>
            {inline(node.children, styles)}
          </Span>
        );
      default:
        // Only the depth limit puts another block here.
        return "text" in node ? node.text : null;
    }
  });
}

function BlockView({ node, tone }: { node: Block; tone?: Tone }) {
  const styles = useStyles();
  switch (node.type) {
    case "paragraph":
      return <Paragraph nodes={node.children} tone={tone} />;
    case "heading":
      return (
        <Text
          kind="heading"
          selectable
          style={[styles.heading, node.depth === 1 && styles.first]}
        >
          {inline(node.children, styles)}
        </Text>
      );
    case "blockquote":
      return (
        <View style={styles.quote}>
          <Blocks nodes={node.children} tone="mid" />
        </View>
      );
    case "hr":
      return <View style={styles.rule} />;
    case "list":
      return (
        <View style={styles.list}>
          {node.items.map((item, i) => (
            <View key={i} style={styles.item}>
              {item.checked === undefined ? (
                <Text
                  kind="reading"
                  tone={node.ordered ? tone : "muted"}
                  style={styles.marker}
                >
                  {node.ordered ? node.start + i + "." : "•"}
                </Text>
              ) : (
                <View
                  style={[
                    styles.box,
                    // Beside the first line, whose height follows the font.
                    { marginTop: 13 * PixelRatio.getFontScale() - 8 },
                    item.checked && styles.checked,
                  ]}
                  accessibilityRole="checkbox"
                  aria-checked={item.checked}
                  aria-disabled
                >
                  {item.checked && <Icon name="check" size={12} tone="bg" />}
                </View>
              )}
              <View style={styles.content}>
                <Blocks nodes={item.children} tone={tone} />
              </View>
            </View>
          ))}
        </View>
      );
    case "table":
      return <Table rows={node.rows} />;
    case "code":
      return <Code text={node.text} />;
    case "plain":
      return (
        <Text selectable style={styles.code}>
          {node.text}
        </Text>
      );
  }
}

/** Scrolls sideways if the content is wider than its room. */
function Sideways(props: ScrollViewProps) {
  const [wide, setWide] = useState(false);
  const size = useRef({ room: 0, content: 0 }).current;
  const measure = () => setWide(size.content > size.room + 1);
  return (
    <ScrollView
      {...props}
      horizontal
      // Otherwise the swipe that opens a side panel would end here.
      scrollEnabled={wide || !greedy}
      onLayout={({ nativeEvent }) => {
        size.room = nativeEvent.layout.width;
        measure();
      }}
      onContentSizeChange={(width) => {
        size.content = width;
        measure();
      }}
    />
  );
}

function Code({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <View style={[styles.frame, styles.soft]}>
      <Sideways style={styles.content} contentContainerStyle={styles.lines}>
        <Text selectable style={[styles.code, unwrapped]}>
          {text}
        </Text>
      </Sideways>
      <CopyButton text={text} />
    </View>
  );
}

// React Native has no tables. Estimate each column once, so that every row
// uses the same widths, and let a narrow table fill the line. A flexBasis
// would count for nothing here, because the scroll view has no width.
function Table({ rows }: { rows: Node[][][] }) {
  const styles = useStyles();
  const scale = PixelRatio.getFontScale();
  const widths = (rows[0] ?? []).map((_, column) => {
    const longest = Math.max(
      ...rows.map((row) => width(plainText(row[column] ?? []))),
    );
    return Math.round(Math.min(240, Math.max(84, longest * 8 + 24)) * scale);
  });
  return (
    <View style={styles.frame}>
      <Sideways contentContainerStyle={styles.table}>
        <View style={styles.rows}>
          {rows.map((row, i) => (
            <View
              key={i}
              style={[
                styles.row,
                i === 0 && styles.header,
                i < rows.length - 1 && styles.lined,
              ]}
            >
              {row.map((cell, column) => (
                <View
                  key={column}
                  style={[
                    styles.cell,
                    { width: widths[column], flexGrow: widths[column] },
                  ]}
                >
                  <Text
                    selectable
                    tone={i ? "body" : "ink"}
                    style={i === 0 && styles.strong}
                  >
                    {inline(cell, styles)}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </Sideways>
    </View>
  );
}

// Chinese characters take about twice the width of Latin ones.
const width = (text: string) =>
  text.length + (text.match(/[\u2e80-\uffef]/g)?.length ?? 0);

const useStyles = themed((c) => ({
  blocks: { gap: 11 },
  strong: { fontWeight: "600" },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  link: { color: c.accent, textDecorationLine: "underline" },
  codespan: { fontFamily: mono, fontSize: 14, backgroundColor: c.raised },
  heading: { fontSize: 18, lineHeight: 24, marginTop: 5, letterSpacing: -0.5 },
  first: { fontSize: 22, lineHeight: 28, letterSpacing: -0.72 },
  quote: { paddingLeft: 14, borderLeftWidth: 3, borderLeftColor: c.edge },
  rule: { height: 1, marginVertical: 8, backgroundColor: c.line },
  list: { gap: 5 },
  item: { flexDirection: "row", gap: 8 },
  marker: { minWidth: 16, textAlign: "right" },
  content: { flex: 1, minWidth: 0 },
  box: {
    width: 17,
    height: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: c.muted,
    borderRadius: 5,
  },
  checked: { borderColor: c.ink, backgroundColor: c.ink },
  frame: {
    overflow: "hidden",
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.code,
  },
  soft: { flexDirection: "row", backgroundColor: c.soft },
  lines: { minWidth: "100%", paddingVertical: 13, paddingHorizontal: 15 },
  code: { fontFamily: mono, fontSize: 13.5, lineHeight: 21 },
  table: { minWidth: "100%" },
  rows: { flexGrow: 1 },
  row: { flexDirection: "row" },
  header: { backgroundColor: c.soft },
  lined: { borderBottomWidth: 1, borderBottomColor: c.line },
  cell: { flexShrink: 0, paddingHorizontal: 12, paddingVertical: 8 },
}));
