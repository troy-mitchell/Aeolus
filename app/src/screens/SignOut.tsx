import { tr } from "../../../client/text.js";
import { useActions } from "../session";
import { Button } from "../ui";

/** Asks first, because the way back needs the token. */
export function SignOut(props: {
  /** What else is gone. */
  note: string;
}) {
  const { signOut, confirm } = useActions();
  async function leave() {
    if (
      await confirm({
        title: tr("Sign out?"),
        text: props.note,
        action: tr("Sign out"),
        danger: true,
      })
    )
      void signOut();
  }
  return (
    <Button
      id="sign-out"
      kind="danger"
      icon="logout"
      label={tr("Sign out")}
      onPress={() => void leave()}
    />
  );
}
