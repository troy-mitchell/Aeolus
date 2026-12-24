import { useSyncExternalStore } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";
import { nativeDriver } from "./platform";
import { store } from "./store";

const reduced = store(false);
void AccessibilityInfo.isReduceMotionEnabled().then(reduced.set, () => {});
AccessibilityInfo.addEventListener("reduceMotionChanged", reduced.set);

export const useReducedMotion = () =>
  useSyncExternalStore(reduced.subscribe, reduced.get, reduced.get);

/** The same outside of a component, at this moment. */
export const stands = reduced.get;

const enter = Easing.bezier(0.22, 1, 0.36, 1);
const leave = Easing.bezier(0.4, 0, 0.8, 0.25);
// Starts slowly enough to be seen where a phone shows only a few frames.
const close = Easing.bezier(0.43, 0, 0.27, 1);

/**
 * In milliseconds: a surface that comes or goes, a drawer or a sheet that
 * closes, something that ends where the finger left it or that changes sides,
 * and a part that fades in place.
 */
const durations = {
  enter: 340,
  leave: 220,
  close: 240,
  settle: 200,
  appear: 180,
};
const easings: Partial<Record<Move, (at: number) => number>> = { leave, close };
export type Move = keyof typeof durations;

/** Move at once under reduced motion. `done` runs unless a later move takes over. */
export function move(
  value: Animated.Value,
  toValue: number,
  kind: Move,
  done?: () => void,
) {
  Animated.timing(value, {
    toValue,
    duration: reduced.get() ? 0 : durations[kind],
    easing: easings[kind] ?? enter,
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
  if (!turning++) {
    // In a browser a stopped loop does not start again before this.
    loop.reset();
    loop.start();
  }
  return () => {
    if (!--turning) loop.stop();
  };
}
