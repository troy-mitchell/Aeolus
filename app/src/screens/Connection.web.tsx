import { View } from "react-native";
import { tr } from "../../../client/text.js";
import { remembered, trusted } from "../browser";
import { useSession } from "../session";
import { Dot, Group, Row, Rows, Text, themed } from "../ui";
import { Devices } from "./Devices";
import { SignOut } from "./SignOut";

/** Settings → Connection. The address is the page's own. */
function SignedIn() {
  const online = useSession((s) => s.online);
  const styles = useStyles();
  return (
    <Group title={tr("Access")}>
      <Rows>
        <Devices />
        <Row
          icon="globe"
          title={tr("This browser")}
          lines={3}
          detail={
            trusted
              ? tr("No sign-in needed")
              : remembered()
                ? tr("Remembered")
                : tr("Signed in until this tab closes")
          }
          trailing={
            <View style={styles.state}>
              <Dot tone={online ? "green" : "red"} />
              <Text kind="small" testID="connection-state">
                {online ? tr("Connected") : tr("Offline")}
              </Text>
            </View>
          }
        />
      </Rows>
      {!trusted && (
        <View style={styles.line}>
          <Rows>
            <SignOut
              note={tr(
                "This browser needs the token to sign in again. Unsent drafts are discarded.",
              )}
            />
          </Rows>
        </View>
      )}
    </Group>
  );
}

const useStyles = themed((c) => ({
  line: { borderTopColor: c.line, borderTopWidth: 1 },
  state: { flexDirection: "row", alignItems: "center", gap: 6 },
}));

// See access.web.ts. The compiler drops the other branch.
export const { Connection, ConnectionForm } = (
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? require("./Connection.tsx")
    : { Connection: SignedIn }
) as typeof import("./Connection");
