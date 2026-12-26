import { memo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { date, tr } from "../../../client/text.js";
import {
  described,
  share,
  starts,
  until,
  usage,
  type Free,
  type Refresh,
  type Role,
  type Source,
  type UsageCard,
} from "../../../client/usage.js";
import { useSession } from "../session";
import {
  AgentMark,
  Appear,
  Button,
  Card,
  Chevron,
  Fact,
  Icon,
  IconButton,
  Meter,
  Press,
  radius,
  Shares,
  Sheet,
  Spinner,
  Text,
  themed,
  touch,
  usePanels,
} from "../ui";
import { segments, useUsage } from "../usage";

import { UsageOverview, UsageScope, type Scope } from "./UsageOverview";

type Ask = (target: string) => void;

/** What the architects and the executor accounts have left. */
export function Usage({ close }: { close: () => void }) {
  const styles = useStyles();
  const { docked } = usePanels().left;
  const { quota, pending, now, answered, roles, refresh } = useUsage("sheet");
  const online = useSession((s) => s.online);
  const {
    cards,
    platforms,
    refresh: all,
  } = useSession((s) => usage(s.state, quota, pending, now));
  const [selected, select] = useState<Scope>("overview");
  // A compact list keeps all the sources in view on a phone. Toggling
  // it only changes the presentation, never the reader or its schedule.
  const [compact, setCompact] = useState(false);
  const both = roles.length > 1;
  const scope = both && !compact ? selected : "overview";
  const visible = scope === "overview" ? roles : roles.filter(role => role.key === scope);
  const columns = docked && both;
  const list = (role: Role) => (
    <Sources role={role} cards={cards} now={now} refresh={refresh} />
  );
  return (
    <Sheet
      title={tr("Usage")}
      heading={
        <>
          <Text kind="title" style={styles.title}>{tr("Usage")}</Text>
          <IconButton
            id="usage-layout"
            label={compact ? tr("Show overview") : tr("Compact list")}
            icon={compact ? "usage" : "menu"}
            glass
            onPress={() => {select("overview"); setCompact(!compact);}}
          />
        </>
      }
      wide={columns}
      onClose={close}
      footer={
        <>
          <Text testID="usage-age" kind="small" style={styles.age}>
            {[
              !online && tr("Offline"),
              answered && tr("Updated") + " " + date(answered),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Text>
          <Button
            id={"refresh-" + all.target}
            icon="refresh"
            label={all.label}
            busy={all.busy}
            disabled={all.disabled}
            onPress={() => refresh(all.target)}
          />
        </>
      }
    >
      {!compact && both && <UsageScope value={scope} onChange={select} />}
      {!compact && scope === "overview" && <UsageOverview cards={cards} />}
      {columns && visible.length > 1 ? (
        <View testID="usage" style={[styles.usage, styles.columns]}>
          {visible.map((role) => (
            <View key={role.key} style={styles.column}>
              <Overall role={role} now={now} />
              {list(role)}
            </View>
          ))}
        </View>
      ) : (
        <View testID="usage" style={[styles.usage, styles.stack]}>
          <View>
            {visible.map((role) => (
              <Overall key={role.key} role={role} now={now} />
            ))}
          </View>
          {visible.map((role) => (
            <View key={role.key}>{list(role)}</View>
          ))}
          {!roles.length && <Text tone="muted">{tr("no current data")}</Text>}
        </View>
      )}
      {scope !== "architects" && !!platforms.length && (
        <View testID="platforms">
          <Text kind="label" accessibilityRole="header">
            {tr("Executor platforms")}
          </Text>
          {platforms.map((line) => (
            <Fact key={line.key} label={line.label ?? ""}>
              {[line.text, line.detail].filter(Boolean).join(" · ")}
            </Fact>
          ))}
        </View>
      )}
    </Sheet>
  );
}

/** The mark that a role has here and in the header. */
const mark = ({ key }: Pick<Role, "key">) =>
  key === "architects" ? "architect" : "executor";

/** A role in one line: what is left, how many can start, the next reset. */
function Overall({ role, now }: { role: Role; now: number }) {
  const styles = useStyles();
  const { key, label, left, resetAt } = role;
  const ready = starts(role);
  return (
    <View testID={"role-" + key} style={styles.role}>
      <Icon name={mark(role)} size={16} tone="mid" />
      <Text kind="label" style={styles.overall}>
        {left === undefined
          ? label
          : tr("{role} {share} left")
              .replace("{role}", label)
              .replace("{share}", share(left))}
      </Text>
      {!!ready && <Text kind="small">{ready}</Text>}
      {!!resetAt && (
        <View
          accessible
          accessibilityLabel={
            tr("resets in") +
            " " +
            until(resetAt, now) +
            " · " +
            date(resetAt, true)
          }
          style={styles.reset}
        >
          <Icon name="rotate" size={12} tone="muted" />
          <Text kind="small">{until(resetAt, now)}</Text>
        </View>
      )}
    </View>
  );
}

function Sources(props: {
  role: Role;
  cards: UsageCard[];
  now: number;
  refresh: Ask;
}) {
  const styles = useStyles();
  const { role, cards, now, refresh } = props;
  return (
    <View style={styles.sources}>
      {[...role.sources, ...role.free].map((source) => (
        <SourceRow
          key={source.id}
          source={source}
          now={now}
          cards={cards.filter((card) => card.refresh.target === source.target)}
          refresh={refresh}
        />
      ))}
    </View>
  );
}

/** One source in one line. A press unfolds everything known about it. */
function SourceRow(props: {
  source: Source | Free;
  cards: UsageCard[];
  now: number;
  refresh: Ask;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const { fontScale } = useWindowDimensions();
  // Larger text needs the room of the bar and may take a second line.
  const large = fontScale > 1.2;
  const lines = large ? 2 : 1;
  const { source, cards } = props;
  const measured = "state" in source ? source : undefined;
  const { name, text, label } =
    "state" in source
      ? described(source, props.now)
      : {
          name: source.name,
          text: undefined,
          label: source.name + " · " + source.text,
        };
  return (
    <View>
      <Press
        id={"source-" + source.id}
        tip={label}
        accessibilityRole="button"
        accessibilityLabel={label}
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={styles.source}
      >
        {measured?.agent ? (
          <AgentMark agent={measured.agent} />
        ) : (
          <Icon name="executor" tone="mid" />
        )}
        <View style={styles.names}>
          <Text kind="label" lines={lines} style={styles.plain}>
            {name}
          </Text>
          {!!text && (
            <View style={styles.window}>
              {measured?.state === "stale" && (
                <Icon name="history" size={12} tone="muted" />
              )}
              <Text kind="small" lines={lines} style={styles.shrink}>
                {text}
              </Text>
            </View>
          )}
        </View>
        {measured ? (
          <>
            <View style={[styles.share, large && styles.narrow]}>
              <Shares shares={segments([measured])} />
            </View>
            {/* Room for every number, so that all bars line up. */}
            <Text style={[styles.number, { minWidth: 42 * fontScale }]}>
              {share(measured.left)}
            </Text>
          </>
        ) : (
          <Text kind="small" lines={lines} style={styles.free}>
            {"text" in source && source.text}
          </Text>
        )}
        <Chevron open={open} />
      </Press>
      {open && (
        <Appear style={styles.cards}>
          {cards.map((card) => (
            <QuotaCard
              key={card.key}
              card={card}
              titled={cards.length > 1}
              plain={!card.agent}
              refresh={props.refresh}
            />
          ))}
        </Appear>
      )}
    </View>
  );
}

const QuotaCard = memo(function QuotaCard(props: {
  card: UsageCard;
  /** The row above does not name what this one is about. */
  titled: boolean;
  /** An amount without a limit is a fact here, not an unknown share. */
  plain: boolean;
  refresh: Ask;
}) {
  const styles = useStyles();
  const { card, plain, titled } = props;
  const [first, ...notes] = titled ? [card.title, ...card.notes] : card.notes;
  return (
    <Card id={card.key} soft>
      <View style={styles.name}>
        <Text kind={titled ? "label" : "small"} style={styles.title}>
          {first}
        </Text>
        <RefreshButton
          title={card.title}
          refresh={card.refresh}
          onPress={props.refresh}
        />
      </View>
      {notes.map((note) => (
        <Text key={note} kind="small">
          {note}
        </Text>
      ))}
      <View>
        {card.meters.map((meter) => (
          <View key={meter.key}>
            {plain && meter.ratio === null ? (
              <Fact label={meter.label}>{meter.text}</Fact>
            ) : (
              <View style={styles.meter}>
                <Meter {...meter} value={meter.text} />
              </View>
            )}
            {meter.details.map((line) => (
              <Fact key={line.key} label={line.label ?? ""}>
                {line.text}
              </Fact>
            ))}
          </View>
        ))}
        {card.lines.map((line) => (
          <Fact key={line.key} label={line.label ?? ""}>
            {[line.text, line.detail].filter(Boolean).join(" · ")}
          </Fact>
        ))}
      </View>
    </Card>
  );
});

// Also says how old the numbers are, so it is as quiet as a note.
function RefreshButton(props: {
  title: string;
  refresh: Refresh;
  onPress: Ask;
}) {
  const styles = useStyles();
  const { target, label, busy, disabled } = props.refresh;
  return (
    <Press
      id={"refresh-" + target}
      accessibilityRole="button"
      accessibilityLabel={props.title + " · " + label}
      aria-busy={busy}
      aria-disabled={disabled}
      disabled={disabled}
      onPress={() => props.onPress(target)}
      style={styles.refresh}
    >
      {busy ? (
        <Spinner tone="muted" />
      ) : (
        <Icon name="refresh" size={14} tone="muted" />
      )}
      <Text kind="small">{label}</Text>
    </Press>
  );
}

const useStyles = themed((c) => ({
  // Its rows reach this far beyond the text around them, as in Rows.
  usage: { marginHorizontal: -11, paddingHorizontal: 11 },
  stack: { gap: 6 },
  columns: { flexDirection: "row", gap: 34 },
  column: { flex: 1, minWidth: 0, gap: 6 },
  role: {
    minHeight: 28,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 8,
  },
  overall: { flexGrow: 1, fontVariant: ["tabular-nums"] },
  reset: { flexDirection: "row", alignItems: "center", gap: 4 },
  sources: {marginHorizontal: -11, backgroundColor: c.paper, borderRadius: radius.card, paddingHorizontal: 3},
  source: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 11,
    paddingVertical: 4,
    borderRadius: radius.control,
  },
  names: { flex: 1, minWidth: 0 },
  plain: { fontWeight: "400" },
  window: { flexDirection: "row", alignItems: "center", gap: 4 },
  shrink: { flexShrink: 1 },
  share: { width: "24%" },
  narrow: { width: "13%" },
  number: {
    marginLeft: -3,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  free: { flexShrink: 1, maxWidth: "50%", textAlign: "right" },
  cards: { gap: 8, paddingHorizontal: 11, paddingTop: 4, paddingBottom: 10 },
  name: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { flex: 1 },
  // The target reaches into the padding of the card.
  refresh: {
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginVertical: -10,
    marginRight: -8,
    paddingHorizontal: 8,
    borderRadius: radius.control,
  },
  meter: { paddingVertical: 7 },
  age: { flex: 1 },
}));
