const {
  AndroidConfig,
  IOSConfig,
  withAndroidColorsNight,
  withAndroidStyles,
  withDangerousMod,
} = require("expo/config-plugins");
const {
  copyFile,
  mkdir,
  readFile,
  rm,
  writeFile,
} = require("node:fs/promises");
const { join } = require("node:path");
const { dark, light } = require("../../client/theme.js");

// What the system shows until the first screen is drawn: the mark on the
// background of the theme. The screens draw over it, so nothing flashes in
// between. scripts/icons.mjs draws the images at 288 points, three pixels each.
const images = { light: "splash-light.png", dark: "splash-dark.png" };

const window = `<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
  <item android:drawable="@color/activityBackground"/>
  <item>
    <bitmap android:gravity="center" android:src="@drawable/splash_mark"/>
  </item>
</layer-list>
`;

function withAndroidSplash(config) {
  // `android.backgroundColor` sets the light color and has no dark one.
  config = withAndroidColorsNight(config, (config) => {
    config.modResults = AndroidConfig.Colors.assignColorValue(
      config.modResults,
      { name: "activityBackground", value: dark.bg },
    );
    return config;
  });
  config = withAndroidStyles(config, (config) => {
    const set = (parent, name, value, targetApi) => {
      config.modResults = AndroidConfig.Styles.assignStylesValue(
        config.modResults,
        { add: true, parent, name, value, targetApi },
      );
    };
    const app = AndroidConfig.Styles.getAppThemeGroup();
    const start = { name: "Theme.App.SplashScreen", parent: "AppTheme" };
    // Android 12 draws its own splash screen before the window.
    for (const theme of [app, start])
      set(theme, "android:windowBackground", "@drawable/splash");
    const color = "@color/activityBackground";
    set(start, "android:windowSplashScreenBackground", color, "31");
    const mark = "@drawable/splash_mark";
    set(start, "android:windowSplashScreenAnimatedIcon", mark, "31");
    return config;
  });
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const { projectRoot, platformProjectRoot } = config.modRequest;
      const res = join(platformProjectRoot, "app/src/main/res");
      // React Native resolves a normal family below assets/fonts before
      // falling back to the system. No asynchronous font swap on first paint.
      const fonts = join(platformProjectRoot, "app/src/main/assets/fonts");
      await mkdir(fonts, { recursive: true });
      await copyFile(
        join(projectRoot, "assets/InstrumentSans.ttf"),
        join(fonts, "InstrumentSans.ttf"),
      );
      await copyFile(
        join(projectRoot, "public/instrument-license.txt"),
        join(fonts, "instrument-license.txt"),
      );
      // The template's splash is the logo of Expo.
      for (const density of ["mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"])
        await rm(join(res, `drawable-${density}/splashscreen_logo.png`));
      await rm(join(res, "drawable/ic_launcher_background.xml"));
      await writeFile(join(res, "drawable/splash.xml"), window);
      for (const [theme, directory] of [
        ["light", "drawable-xxhdpi"],
        ["dark", "drawable-night-xxhdpi"],
      ]) {
        await mkdir(join(res, directory), { recursive: true });
        await copyFile(
          join(projectRoot, "assets", images[theme]),
          join(res, directory, "splash_mark.png"),
        );
      }
      return config;
    },
  ]);
}

const darkAppearance = [{ appearance: "luminosity", value: "dark" }];
const info = { version: 1, author: "expo" };
/** @param {string} hex */
function components(hex) {
  const [red, green, blue] = [1, 3, 5].map((i) => "0x" + hex.slice(i, i + 2));
  return { red, green, blue, alpha: "1.000" };
}

/** @param {string} source @param {string} part @param {string} next */
function once(source, part, next) {
  if (source.split(part).length !== 2)
    throw Error("The iOS template changed. Review plugins/splash.js.");
  return source.replace(part, next);
}

// Untested on iOS. The template's launch screen centers an image that does
// not exist on the system's background.
const withIosSplash = (config) =>
  withDangerousMod(config, [
    "ios",
    async (config) => {
      const { projectRoot } = config.modRequest;
      const root = IOSConfig.Paths.getSourceRoot(projectRoot);
      const catalog = join(root, "Images.xcassets");
      const image = join(catalog, "SplashScreen.imageset");
      const color = join(catalog, "SplashScreenBackground.colorset");
      await mkdir(image, { recursive: true });
      await mkdir(color, { recursive: true });
      for (const name of Object.values(images))
        await copyFile(join(projectRoot, "assets", name), join(image, name));
      const each = (content) => [
        content("light"),
        { ...content("dark"), appearances: darkAppearance },
      ];
      await writeFile(
        join(image, "Contents.json"),
        JSON.stringify({
          images: each((theme) => ({
            idiom: "universal",
            scale: "3x",
            filename: images[theme],
          })),
          info,
        }),
      );
      await writeFile(
        join(color, "Contents.json"),
        JSON.stringify({
          colors: each((theme) => ({
            idiom: "universal",
            color: {
              "color-space": "srgb",
              components: components({ light, dark }[theme].bg),
            },
          })),
          info,
        }),
      );
      const file = join(root, "SplashScreen.storyboard");
      let source = await readFile(file, "utf8");
      source = once(
        source,
        '<color key="backgroundColor" systemColor="systemBackgroundColor"/>',
        '<color key="backgroundColor" name="SplashScreenBackground"/>',
      );
      source = once(
        source,
        '<image name="SplashScreenLogo" width="100" height="90.333335876464844"/>',
        `<image name="SplashScreen" width="288" height="288"/>
        <namedColor name="SplashScreenBackground">
            <color red="1" green="1" blue="1" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>
        </namedColor>`,
      );
      await writeFile(file, source);
      return config;
    },
  ]);

module.exports = (config) => withIosSplash(withAndroidSplash(config));
