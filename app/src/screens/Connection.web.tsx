import { View } from "react-native";
import { tr } from "../../../client/text.js";
import { remembered, trusted } from "../access.web";
import { useSession } from "../session";
import { Dot, Fact, Section, Text } from "../ui";
import { SignOut } from "./SignOut";

/** Settings → Connection. The address is the page's own. */
function SignedIn() {
  const online = useSession((s) => s.online);
  return (
    <Section title={tr("Connection")}>
      <View>
        <Fact label={tr("State")}>
          <Dot tone={online ? "green" : "red"} />
          <Text kind="small" testID="connection-state">
            {online ? tr("Connected") : tr("Offline")}
          </Text>
        </Fact>
        <Fact label={tr("This browser")}>
          {trusted
            ? tr("No sign-in needed")
            : remembered()
              ? tr("Remembered")
              : tr("Signed in until this tab closes")}
        </Fact>
      </View>
      {!trusted && (
        <View style={{ flexDirection: "row" }}>
          <SignOut
            note={tr(
              "This browser needs the token to sign in again. Unsent drafts are discarded.",
            )}
          />
        </View>
      )}
    </Section>
  );
}

// See access.web.ts. The compiler drops the other branch.
export const { Connection, ConnectionForm } = (
  process.env.EXPO_PUBLIC_AEOLUS_ADDRESS === "1"
    ? require("./Connection.tsx")
    : { Connection: SignedIn }
) as typeof import("./Connection");
