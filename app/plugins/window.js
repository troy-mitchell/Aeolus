const {
  AndroidConfig,
  withAndroidColorsNight,
} = require("expo/config-plugins");
const { dark } = require("../../client/theme.js");

// Android fills the window with this color until the first screen is drawn.
// `android.backgroundColor` sets the light one and has no dark counterpart.
module.exports = (config) =>
  withAndroidColorsNight(config, (config) => {
    config.modResults = AndroidConfig.Colors.assignColorValue(
      config.modResults,
      { name: "activityBackground", value: dark.bg },
    );
    return config;
  });
