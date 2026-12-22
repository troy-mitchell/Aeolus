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
- Shared modules outside this directory resolve helper imports through
  `metro.config.js`. Import them by relative path.
  The type check follows each import, so an imported module needs JSDoc
  types.

## Verification

Install with `pnpm install --frozen-lockfile` in this directory, then run
`pnpm typecheck`. Build with `scripts/build-android.sh` or, on macOS,
`scripts/build-ios.sh`. Both check the finished file. Exercise the installed
release build with `tests/emulator.mjs` or `tests/smoke.mjs`. `tests/stub.mjs`
mirrors the listener's checks. `tests/client-stub.test.ts` compares the two.

Update the [user guide](../docs/guide/mobile.md) when a screen, message or
requirement changes. The [release guide](../docs/development/mobile-release.md)
owns the signing key and test builds. See the
[test matrix](../docs/development/testing.md#mobile-client) and
[repository rules](../AGENTS.md).
