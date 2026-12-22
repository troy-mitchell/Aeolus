import { useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";
import { nativeDriver } from "./platform";
import { store } from "./store";

const reduced = store(false);
void AccessibilityInfo.isReduceMotionEnabled().then(reduced.set, () => {});
AccessibilityInfo.addEventListener("reduceMotionChanged", reduced.set);

export const useReducedMotion = () =>
  useSyncExternalStore(reduced.subscribe, reduced.get, reduced.get);

const enter = Easing.bezier(0.22, 1, 0.36, 1);
const leave = Easing.bezier(0.4, 0, 0.8, 0.25);

/** Move at once under reduced motion. `done` runs unless a later move takes over. */
export function move(
  value: Animated.Value,
  toValue: number,
  kind: "enter" | "leave" | "settle",
  done?: () => void,
) {
  Animated.timing(value, {
    toValue,
    duration: reduced.get() ? 0 : { enter: 340, leave: 220, settle: 200 }[kind],
    easing: kind === "leave" ? leave : enter,
    useNativeDriver: nativeDriver,
  }).start(({ finished }) => {
    if (finished) done?.();
  });
}

// Every spinner turns together, so any number of them costs one animation.
const turn = new Animated.Value(0);
const loop = Animated.loop(
  Animated.timing(turn, {
    toValue: 1,
    duration: 1250,
    easing: Easing.linear,
    useNativeDriver: nativeDriver,
  }),
);
let turning = 0;
export const spin = turn.interpolate({
  inputRange: [0, 1],
  outputRange: ["0deg", "360deg"],
});
export function startSpin() {
  if (!turning++) loop.start();
  return () => {
    if (!--turning) loop.stop();
  };
}
