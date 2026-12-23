import { View } from "react-native";
import { tr } from "../../../client/text.js";
import { remembered, trusted } from "../access.web";
import { useActions, useSession } from "../session";
import { Button, Dot, Fact, Section, Text } from "../ui";

/** Settings → Connection. The address is the page's own. */
function SignedIn() {
  const online = useSession((s) => s.online);
  const { signOut } = useActions();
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
          <Button
            id="sign-out"
            kind="danger"
            icon="logout"
            label={tr("Sign out")}
            onPress={signOut}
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
