const { light } = require("../client/theme.js");
const { version } = require("../package.json");
const { mobileVersion } = require("./version.js");

const id = "io.github.troymitchell911.aeolus";
const { release, code } = mobileVersion(version);

module.exports = {
  name: "Aeolus",
  slug: "aeolus",
  version,
  // The browser client is the web export of the same components. See
  // scripts/build-web.sh in the checkout's root.
  platforms: ["android", "ios", "web"],
  web: { bundler: "metro", output: "single" },
  orientation: "default",
  userInterfaceStyle: "automatic",
  icon: "./assets/icon.png",
  android: {
    package: id,
    versionCode: code,
    allowBackup: false,
    backgroundColor: light.bg,
    adaptiveIcon: {
      foregroundImage: "./assets/icon-mark.png",
      monochromeImage: "./assets/icon-mark.png",
      backgroundColor: light.ink,
    },
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.VIBRATE",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
  },
  // Untested. No workflow builds the iOS app.
  ios: {
    bundleIdentifier: id,
    version: release,
    buildNumber: String(code),
    supportsTablet: true,
    infoPlist: {
      // The listener serves plain HTTP on numeric private addresses. This
      // replaces the template's NSAllowsLocalNetworking on purpose: its
      // presence makes iOS ignore NSAllowsArbitraryLoads.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  plugins: [
    ["expo-secure-store", { faceIDPermission: false }],
    // The app colors the buttons itself. No scrim behind them.
    ["expo-navigation-bar", { enforceContrast: false }],
    [
      "expo-build-properties",
      {
        android: {
          usesCleartextTraffic: true,
          // One arm64 phone and the x86_64 emulator.
          buildArchs: ["arm64-v8a", "x86_64"],
        },
      },
    ],
    "./plugins/splash.js",
    "./plugins/keys.js",
    "./plugins/signing.js",
  ],
};
