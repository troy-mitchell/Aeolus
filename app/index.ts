import { registerRootComponent } from "expo";

// The compiler replaces the switch and drops the other branch, so a normal
// build contains no gallery.
registerRootComponent(
  process.env.EXPO_PUBLIC_AEOLUS_GALLERY === "1"
    ? require("./src/Gallery").Gallery
    : require("./src/App").App,
);
