# Mobile client

An Expo project with its own lockfile. The daemon's installation never
installs it. Read the [native client contract](../docs/specs/17-native-client.md)
and the [client rules](../client/AGENTS.md) first.

- Draw React Native components only. Never add a WebView, a DOM component
  or a web container. `@expo/dom-webview` and `@expo/log-box` come with Expo
  and stay excluded from native linking in `package.json`.
- Keep decisions another client would repeat in `client/`. This directory
  holds screens and the adapters in `src/platform.ts` and `src/storage.ts`.
- Generate `android/` and `ios/` with `expo prebuild`. Never commit or edit
  them. Change `app.config.js` or a plugin. Check the generated files after
  an Expo upgrade.
- The version comes from the root package. `version.js` derives a growing
  build number. Never lower one that was installed.
- Store the token only through `expo-secure-store`. Log no request.
- iOS ignores `NSAllowsArbitraryLoads` when `NSAllowsLocalNetworking` exists.
  The template sets the second, so `app.config.js` replaces the whole entry.
- Read signing keys from the environment during the Gradle build. A release
  build without one fails. Never generate or store a key in the checkout.
- Draw the icon and the splash with `scripts/icons.mjs` and commit the
  images. `plugins/splash.js` puts the splash into both platforms without
  another dependency.
- Shared modules outside this directory resolve helper imports through
  `metro.config.js`. Import them by relative path.
  The type check follows each import, so an imported module needs JSDoc
  types.
- Every screen also runs in a browser through react-native-web. Put what
  differs into `src/ui/platform.ts` and `src/storage.ts` and their `.web.ts`
  counterparts. Style with React Native properties only.

## Structure

| Path | Owns |
| --- | --- |
| `src/ui/` | Components, sizes and motion. No Aeolus state. |
| `src/session.tsx` | The connection, its state, sending, drafts, preferences and what is open |
| `src/Shell.tsx` | Header, side panels, the page and the open sheets |
| `src/screens/` | One file for each screen and sheet |
| `src/Gallery.tsx` | Every component in every state, for development |

## Components

Import them from `src/ui`. The comments there describe the properties.

- Text: `Text` with a `kind` (`reading`, `body`, `small`, `label`,
  `heading`, `title`, `hero`), a `tone` and `lines`. `Span` styles a part
  of a text. `Markdown` draws a reply and `CopyButton` copies one.
- Marks: `Icon`, `AgentMark`, `Badge`, `Dot`, `Spinner`, `Elapsed`, `Meter`.
- Actions: `Button` and `IconButton` with a `kind` (`default`, `primary`,
  `danger`, `quiet`), `busy` and `disabled`.
- Groups: `Page`, `Section`, `Fold`, `Card`, `Rows` with `Row`, `Fact`,
  `Empty`.
- Input: `Field`, `Switch`, `Segments`, `Options`.
- Above the screen: `Sheet`, `confirm()`, `toast()`, `useCovered()`.
- Layout: `themed()` creates a `useStyles` hook from the theme's colors.
  `side`, `touch`, `bar`, `column` and `radius` are the shared sizes.
  `useBottom()` is the free room below, with or without the keyboard.
- `useBack(active, handler)` takes over the system back action.

Take colors from `themed` or `useColors`, never a literal. Give anything a
finger hits 44 points and never a fixed height, because text grows with the
system font scale. Pass a state as `aria-checked`, `aria-selected`,
`aria-expanded`, `aria-busy` or `aria-disabled`. react-native-web ignores
`accessibilityState`. Animate with `move` from `motion.ts`, which respects
reduced motion. Pass a `testID` as `id`.

## Session

- `useSession((s) => …)` selects from `View`. It draws again only when the
  selected data changed. Select the few fields a component shows, or a view
  model from `client/`. Never return the whole state. Rows keep their
  identity by `key` or `id`, so give a list row to a `memo` component.
- `useActions()` returns functions that never change. `open(subject,
  entry?)`, `go(page)`, `show(sheet, params)` and `drawer(side)` navigate.
  `state()` reads the current state inside an event handler.
  `perform(request, label, danger)` asks the question of a request from
  `client/` and submits it. `submit(path, body)` sends a command once. Both
  explain a failure in a toast and resolve to undefined, in which case the
  draft must stay. `api(path)` reads and rejects with a `ConnectionError`.
  `drafts` stores text for the connected daemon and survives the process.
- Add a sheet to `Sheets` in `session.tsx` and to the table in `Shell.tsx`.
  It receives its parameters and `close`.
- `tr()` is not reactive. A new language draws every screen again, so call
  it while rendering and never at the top of a module.

## Conversation list

`src/screens/ConversationList.tsx` mounts only the rows near the reader. The
scroll view holds one child in place whenever the content changes: the last
one at the end, else a visible row. Its index counts the head and the room
above the rows, so keep the order of the children. Android and iOS hold it
themselves. `ConversationDevice.web.ts` does it in a browser. A list that
knows neither the child nor its height, like `FlatList`, moves the text
under the reader when a turn unfolds.

A row may change its height at any time. Never scroll from a row.

## Verification

Install with `pnpm install --frozen-lockfile` in this directory, then run
`pnpm typecheck`. Build with `scripts/build-android.sh` or, on macOS,
`scripts/build-ios.sh`. Both check the finished file. Exercise the installed
release build with `tests/emulator.mjs` or `tests/smoke.mjs`. `tests/stub.mjs`
mirrors the listener's checks. `tests/client-stub.test.ts` compares the two.

The gallery replaces the app when `EXPO_PUBLIC_AEOLUS_GALLERY=1` is set
during a build or an export. A normal bundle does not contain it. Work on a
layout with the web export, which takes seconds:

```sh
cd app
EXPO_PUBLIC_AEOLUS_GALLERY=1 node_modules/.bin/expo export \
  --platform web --output-dir /absolute/gallery
cd ..
node app/tests/web.mjs /absolute/gallery /absolute/screenshots
```

`tests/web.mjs` operates the components in Chromium under the listener's
content security policy and fails on any violation or warning. `serveExport`
in `tests/serve.mjs` also puts an export of the app in front of a fixture
daemon. `tests/settings.mjs` operates the setup and the settings that way,
`tests/activity.mjs` the activity, history and usage. `tests/conversation.mjs`
measures every painted frame of a conversation, and
`tests/conversation-emulator.mjs` repeats the scrolling, reading and writing
with a release build. `tests/projects.mjs` covers the project drawer, the
inbox, questions and the search. Check gestures, the keyboard and the system
bars on a device.

`uiautomator` finds nothing on a screen that changes every second. Set the
global `transition_animation_scale` to 0, which is Android's reduced motion,
to stop the spinners. A running `Elapsed` still blocks it, so open such a
screen without one or tap by position. `adb shell input text` goes around
the keyboard. Press the keys that `uiautomator dump --windows` lists instead
when a field or its focus changes. Pause between the keys and repeat the
whole attempt, because a lost focus shows only in some of them.

Update the [user guide](../docs/guide/mobile.md) when a screen, message or
requirement changes. The [release guide](../docs/development/mobile-release.md)
owns the signing key and test builds. See the
[test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
