# Mobile app

The Aeolus app for Android and iOS connects to the daemon on your computer
through the same private listener as the [browser](web.md). It draws native
controls and embeds no web page. The daemon keeps all conversations and
work. Closing or removing the app leaves them intact.

> [!WARNING]
> The iOS app is only compiled and started in a simulator. It has **never
> been tested on a real device**. The Android app has been exercised only
> in an emulator.

The app is at an early stage. It shows the console and sends messages to
it. Use the browser on your phone for everything else.

## Prepare the daemon

The app needs a web listener that your phone can reach. Put the computer
and the phone in the same Tailscale network, or another encrypted private
network that uses addresses in 100.64.0.0/10. Restrict the port to your own
devices. The connection itself uses HTTP without TLS.

1. Find the address of the computer, for example with `tailscale ip -4`.
2. Run `aeolus web enable 100.64.0.1:8769` with that address.
3. Restart the daemon [when it is idle](web.md#start-on-loopback).
4. Read the token on the computer. Anyone who has it can read your
   conversations and submit work with your permissions.

```sh
cat "${AEOLUS_HOME:-$HOME/.local/state/aeolus}/web.token"
```

## Install on Android

You need Android 7.0 or later on an arm64 device. Stable releases that
include the app attach `aeolus-android.apk` to the
[latest release](https://github.com/TroyMitchell911/Aeolus/releases/latest).
There is no store version.

1. Download the APK on the phone. To check it on a computer first, download
   `SHA256SUMS-mobile` to the same directory and run
   `sha256sum --check --ignore-missing SHA256SUMS-mobile`.
2. Open the file. Android asks once whether the browser or file manager may
   [install unknown apps](https://developer.android.com/distribute/marketing-tools/alternative-distribution#unknown-sources).
   Allow it for that source and withdraw the permission afterwards.
3. Open **Aeolus**.

Install a newer APK over the old one to update. The saved connection stays.
Android accepts an update only when it carries the same signature. A file
named `aeolus-android-test.apk` comes from a development build with a
different key. Uninstall a test build before you install a release, and the
other way around. Uninstalling removes the saved connection from the phone.

Google plans to check apps from every source [from 2027](https://developer.android.com/developer-verification/guides/faq).
Android may then ask for additional steps before it installs or updates an
app from an unregistered developer.

## Install on iOS

You need iOS 16.4 or later. `aeolus-ios-unsigned.ipa` carries no signature,
and iOS refuses it as it is. Each person signs it with their own Apple
Account and installs it on their own device. A sideloading tool on a computer
does both. Aeolus does not provide or recommend one. Such a tool asks for
your Apple Account, so choose one you trust.

Apple [limits an account without a paid membership](https://developer.apple.com/support/compare-memberships/):

- The signature expires after 7 days. Sign and install the app again to
  keep using it. Your conversations stay on the computer.
- You can install up to three such apps on a device and register up to three
  devices and ten app identifiers.

iOS can ask you to turn on
[Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)
under **Settings → Privacy & Security**, and to trust your own account under
**Settings → General → VPN & Device Management**.

## Connect

Connect the phone to the private network, then enter the listener exactly
as the daemon uses it.

| Field | Value |
| --- | --- |
| **Address** | The IPv4 address, for example `100.64.0.1`. Host names are not accepted. `127.0.0.1` means the phone itself. |
| **Port** | The port of the listener. The default is 8769. Port 80 does not work. |
| **Access token** | The contents of `web.token` |

Select **Connect**. The app saves the connection after the daemon has
accepted the token. It keeps the token in the Android Keystore or the iOS
Keychain and opens the console directly the next time.

| Message | What to do |
| --- | --- |
| **Connection failed** or **Connection timed out** | Check that the daemon runs and that both devices are in the private network. The app keeps trying a saved connection. |
| **Invalid access token** | Enter the current `web.token`. |
| **The daemon refused this address** | Enter the address and port from `aeolus web status`, not a forwarded one. |
| **No Aeolus daemon answered here** | Another service uses this address and port. |

## Change the connection

If the saved daemon does not answer when the app starts, select **Edit
connection**. A refused token opens the same form. **Settings → Connection**
changes a working connection. The new values replace the saved ones only
after the daemon has accepted them. **Sign out** removes the token from the
app. Drafts stay on the phone and return with the same address and port.

A lost phone still holds the token. iOS can keep it in the Keychain even
after the app is removed. [Replace `web.token`](web.md#start-on-loopback)
to revoke it, and enter the new token on your other devices.

## Find your way

The button on the left of the header opens your projects, the one on the
right the current work. A swipe from either side does the same. A tap beside
the panel or a swipe back closes it. On Android the back action closes what
is open, then returns to the console, then leaves the app. A tablet or a
phone on its side can show the panels permanently.

**Settings** also holds the appearance and the language. The app follows the
phone's light or dark mode and the daemon's language until you choose.

## Use the console

The console shows the same messages as the terminal and the browser. A
message from another client appears by itself. **Response not confirmed**
means that the daemon may or may not have received your message. Send the
unchanged text again. The daemon records it once, even if the app has been
closed in between. An unsent draft also stays.

The app closes its connection in the background and reads the current state
when you return. It sends no notifications.

## Read and write in a conversation

<!-- GAP J: conversations, folded turns, reading, drafts and send modes -->

## Projects, inbox and questions

The panel on the left holds every conversation.

| Group | What it lists |
| --- | --- |
| **Inbox** | Questions, marked with a question mark, and unread replies, marked with a dot. Select the heading for the whole list. |
| **Running** | Work in progress |
| **Waiting** | Queued or blocked work. The group appears only when there is some. |
| **Idle** | Everything else, the latest first |

Select a question to answer it, and any other row to open its conversation.
A minus sign means that [delegation is off](delegation.md#turn-delegation-off-for-one-conversation).
A half-filled circle means that executor jobs still have to finish.

The two buttons at the top start a search and a new project. The search
looks for the title and directory of a project and for the text of a
message, and opens the message you select.

**New project** asks for a directory on the computer, not on the phone, and
for a first message. The app keeps the form until the daemon has accepted
it, also when you close the form or the app.

### Answer a question

Select an option or write an answer of your own. To write one after you
have selected an option, select the option again to take it back. **Clarify**
asks something back and **Supplement** adds information. The question then
stays open. Some questions of Aeolus itself only offer **Approve** and
**Decline**. **Open conversation** shows what led to the question.

The app keeps your text until the daemon has confirmed the answer.

| Message | What to do |
| --- | --- |
| **Response not confirmed** | Send the unchanged answer again. The daemon records it once. |
| **Question changed. Open Inbox again.** | The question already has an answer or was replaced. Close it and look at the inbox. |

In the inbox, **Mark read** removes a reply. **Ignore** moves a question to
the **Ignored** section without answering it, and **Restore** brings it back.

### Settings of a conversation

The button with the sliders shows the directory, the architect and the
model of the open project. **Delegation** decides whether its architect may
hand work to executors. The switch changes after the daemon has saved it and
is disabled while the app is offline.

The button with the three dots opens **Actions**. **Rotate session** starts
a new native session at the next idle point and asks you first.

## Activity and usage

<!-- GAP L: current work, details of an attempt, history, quota -->

## Settings

<!-- GAP I: appearance, language, connection, environment, devices, about -->
