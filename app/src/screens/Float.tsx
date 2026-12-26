import { useCallback, useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { identity } from "../../../client/appearance.js";
import { header } from "../../../client/navigation.js";
import { title } from "../../../client/model.js";
import type { Mark } from "../../../client/progress.js";
import { tr } from "../../../client/text.js";
import { Shown } from "../place";
import {
  Still,
  useActions,
  useSession,
  type View as Session,
} from "../session";
import { IconButton, Sheet, SubjectMark, themed, useTip } from "../ui";
import { Conversation } from "./Conversation";
import { ConversationName } from "./ConversationName";
import { placed } from "./ConversationVisits";
import { RunMark } from "./RunMark";
import { useEverywhere } from "./Shortcuts";

/**
 * A project above the console: the same conversation as in full, with its
 * composer. The console stays mounted below it and is where it was after
 * that.
 */
export function Float({ subject, entry }: NonNullable<Session["float"]>) {
  const { land, drafts, place } = useActions();
  const name = useSession((s) => title(s.state, subject));
  // What floated keeps its last look while it closes, also a project that was
  // deleted.
  const still = useCallback(
    (next: Session) => next.float?.subject !== subject,
    [subject],
  );
  const shown = useMemo(
    () => ({
      page: "chat" as const,
      subject,
      entry,
      leaving: false,
      returned: false,
      floating: true,
    }),
    [subject, entry],
  );
  return (
    <Sheet
      title={name}
      onClose={land}
      float={{
        heading: (
          <Still key={subject} still={still}>
            <Heading subject={subject} />
          </Still>
        ),
        // The screen behind shows the same project by now, in full.
        yields: () =>
          place().subject === subject ? placed(drafts, subject) : undefined,
      }}
    >
      <Still key={subject} still={still}>
        <Shown.Provider value={shown}>
          <Body />
        </Shown.Provider>
      </Still>
    </Sheet>
  );
}

/**
 * The sheet and its heading are painted first. A phone needs longer for a long
 * conversation than for the movement that opens it. React could draw it in
 * between the frames, but in a browser each of them would start it over.
 */
function Body() {
  const styles = useStyles();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setReady(true));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  useEverywhere(true);
  return <View style={styles.fill}>{ready && <Conversation />}</View>;
}

function Heading({ subject }: { subject: string }) {
  const styles = useStyles();
  const { expand } = useActions();
  const mark = useSession((s) => {
    const project = s.state.subjects.find((one) => one.id === subject);
    return project && identity(project);
  });
  const turn = useSession((s) => header(s.state, "chat", subject).turn);
  return (
    <View style={styles.heading}>
      {mark && <SubjectMark mark={mark} />}
      <View style={styles.name}>
        <ConversationName page="chat" subject={subject} prefix="float-" />
      </View>
      {turn && <Turn {...turn} />}
      <IconButton
        id="expand"
        label={tr("Open fully")}
        icon="link"
        glass
        // The composer in full goes on where this one is.
        keepsFocus
        onPress={expand}
      />
    </View>
  );
}

/** The mark of the turn that the project works on. */
function Turn({ mark, label }: { mark: Mark; label: string }) {
  return (
    <View
      testID="float-turn"
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      {...useTip(label)}
    >
      <RunMark mark={mark} size={15} />
    </View>
  );
}

const useStyles = themed(() => ({
  fill: { flex: 1 },
  heading: { flexDirection: "row", alignItems: "center", gap: 6 },
  name: { flex: 1, minWidth: 0, alignItems: "flex-start" },
}));
