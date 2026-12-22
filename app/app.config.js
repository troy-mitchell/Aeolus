const { version } = require("../package.json");
const { mobileVersion } = require("./version.js");

const id = "io.github.troymitchell911.aeolus";
const { release, code } = mobileVersion(version);

module.exports = {
  name: "Aeolus",
  slug: "aeolus",
  version,
  platforms: ["android", "ios"],
  orientation: "default",
  android: {
    package: id,
    versionCode: code,
    allowBackup: false,
    blockedPermissions: [
      "android.permission.SYSTEM_ALERT_WINDOW",
      "android.permission.VIBRATE",
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
    ],
  },
  ios: {
    bundleIdentifier: id,
    version: release,
    buildNumber: String(code),
    supportsTablet: true,
    userInterfaceStyle: "light",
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
    [
      "expo-build-properties",
      {
        android: {
          usesCleartextTraffic: true,
          // The screens have one light theme. Match the system bar icons.
          useDayNightTheme: false,
          // One arm64 phone and the x86_64 emulator.
          buildArchs: ["arm64-v8a", "x86_64"],
        },
      },
    ],
    "./plugins/signing.js",
  ],
};
