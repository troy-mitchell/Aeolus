const { withAppBuildGradle } = require("expo/config-plugins");

// Gradle reads the key from the environment while it builds. The generated
// project therefore never contains a path or a password. A release build
// without a key fails instead of using the template's public debug key.
const release = `
        release {
            def aeolusKeystore = System.getenv("AEOLUS_KEYSTORE")
            if (aeolusKeystore) {
                storeFile file(aeolusKeystore)
                storePassword System.getenv("AEOLUS_KEYSTORE_PASSWORD")
                keyAlias System.getenv("AEOLUS_KEY_ALIAS")
                keyPassword System.getenv("AEOLUS_KEY_PASSWORD")
            }
        }`;

/** @param {string} source @param {RegExp} pattern @param {(match: string) => string} edit */
function once(source, pattern, edit) {
  const matches = source.match(new RegExp(pattern.source, "g")) ?? [];
  if (matches.length !== 1)
    throw Error("The Android template changed. Review plugins/signing.js.");
  return source.replace(pattern, edit);
}

module.exports = (config) =>
  withAppBuildGradle(config, (config) => {
    let source = config.modResults.contents;
    if (source.includes("AEOLUS_KEYSTORE")) return config;
    source = once(source, /signingConfigs \{/, (match) => match + release);
    source = once(
      source,
      /buildTypes \{[\s\S]*?\n        release \{[\s\S]*?signingConfig signingConfigs\.debug/,
      (match) =>
        match.slice(0, match.lastIndexOf("signingConfigs.debug")) +
        "signingConfigs.release",
    );
    config.modResults.contents = source;
    return config;
  });
