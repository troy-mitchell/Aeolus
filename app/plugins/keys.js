const { withMainActivity } = require("expo/config-plugins");

// A text field of React Native types every key and reports none of its
// modifiers. So take Ctrl+Enter and Cmd+Enter of a hardware keyboard out here
// and report them to src/screens/ConversationDevice.ts.
const start = "class MainActivity : ReactActivity() {";
const report = `
  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    val enter =
        event.keyCode == android.view.KeyEvent.KEYCODE_ENTER ||
            event.keyCode == android.view.KeyEvent.KEYCODE_NUMPAD_ENTER
    if (!enter || !(event.isCtrlPressed || event.isMetaPressed))
        return super.dispatchKeyEvent(event)
    if (event.action == android.view.KeyEvent.ACTION_DOWN && event.repeatCount == 0)
        (application as com.facebook.react.ReactApplication)
            .reactHost?.currentReactContext?.emitDeviceEvent("aeolusSend")
    return true
  }
`;

module.exports = (config) =>
  withMainActivity(config, (config) => {
    const { contents } = config.modResults;
    if (contents.includes("aeolusSend")) return config;
    if (
      contents.split(start).length !== 2 ||
      contents.includes("dispatchKeyEvent")
    )
      throw Error("The Android template changed. Review plugins/keys.js.");
    config.modResults.contents = contents.replace(start, start + report);
    return config;
  });
