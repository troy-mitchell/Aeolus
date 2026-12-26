import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { BackHandler, Linking, Platform } from "react-native";
import type {
  GestureResponderEvent,
  PressableProps,
  ScrollViewInstance,
  TextInputInstance,
  TextProps,
  TextStyle,
  ViewProps,
  ViewStyle,
} from "react-native";
import { column, touch, type Side } from "./sizes";
import { store } from "./store";

export const nativeDriver = true;

// Android clips a scroll view and its touch area to the layout of its
// ancestors, even if a transform has moved it outside those bounds.
export const sheetFrame = (_initial: number, room: number) => room;

/** Native lists report their position through scroll events. */
export const scrollOffset = (_list: ScrollViewInstance): number | undefined =>
  undefined;

/** The platform's own font. */
export const sans: TextStyle = {};
// Android finds this face in assets/fonts. iOS uses its system face.
export const display: TextStyle =
  Platform.OS === "android" ? { fontFamily: "InstrumentSans" } : sans;

// The native surface uses a denser tint to keep moving text underneath
// from showing through. Avoid sampling the whole window on every frame.
export const backdrop: ViewStyle = {};
export const veilFilter: ViewStyle = {};
export const canBlur = false;
export const useSolidControls = () => false;
/** The platform's own monospace font. */
// The font for iOS is untested.
export const mono = Platform.select({ ios: "Menlo", default: "monospace" });

/** Only these keep a code line from wrapping. */
export const unwrapped: TextStyle = {};
/** A view that scrolls takes each swipe, also with nothing to scroll. */
export const greedy: boolean = true;
/** A cut text does not spend its few lines on line breaks in a browser. */
export const flowing: TextStyle = {};
/** Lets a multi-line field grow. The native ones do so by themselves. */
export const growing: TextStyle = {};
/** Fields show the focus with their border. */
export const field: TextStyle = {};

/**
 * Android reconciles a controlled field before the sheet publishes its
 * owner's new children. Echo the native edit in that same render. Otherwise
 * the old value goes back to the keyboard and can erase the next key.
 * The next layout belongs to the owner, including a clear or replacement.
 */
export function useFieldText(
  value: string,
  change: ((text: string) => void) | undefined,
  inside: boolean,
) {
  const [edit, setEdit] = useState<{ before: string; text: string }>();
  useLayoutEffect(() => {
    if (edit) setEdit(undefined);
  }, [edit]);
  if (!inside || !change || Platform.OS !== "android")
    return { value, onChangeText: change };
  return {
    value: edit?.before === value ? edit.text : value,
    onChangeText(text: string) {
      setEdit({ before: value, text });
      change(text);
    },
  };
}

/**
 * Give a field the focus as it appears. Call the result on its layout.
 *
 * With React Native's own autoFocus the Android keyboard opened, but often
 * nothing typed on it reached the field. A focus command from an effect
 * sometimes came before the field had a size, and Android then opened no
 * keyboard. Neither was seen with a timer after the layout.
 */
export function useFirstFocus(
  field: RefObject<TextInputInstance | null>,
  wanted: boolean,
): (() => void) | undefined {
  const waiting = useRef(wanted);
  return () => {
    if (!waiting.current) return;
    waiting.current = false;
    setTimeout(() => field.current?.focus(), 1);
  };
}

/** Properties of a text or a row that opens an address in the system browser. */
export const link = (href: string): { onPress?: () => void } => ({
  onPress: () => void Linking.openURL(href).catch(() => {}),
});

/** Whether a finger moved, not a mouse that may be selecting text. */
export const touched = (_event: GestureResponderEvent) => true;

// A mouse and a keyboard need the following only in a browser.

/** Show `text` beside a resting mouse. Spread the result on a View or Text. */
export const useTip = (_text?: string): { ref?: Ref<any> } => ({});
/** The same for a control, which also answers the space bar and keeps focus. */
export const usePress = (
  _tip?: string,
  _disabled?: boolean,
): Omit<PressableProps, "style"> => ({});
/** A Text with fewer lines than its content shows all of it that way. */
export const cut: TextProps = {};
/** A screen reader says the text when it changes. */
export const spoken: TextProps = {};
/** Give the whole region a name without painting a second copy of the words.
 * Android can draw transparent text in black. */
export function announcement(text: string): TextProps {
  return { accessible: true, accessibilityLabel: text };
}
/** Let the arrow keys choose between the tabs or radio buttons in this View. */
export const tabKeys: ViewProps = {};
/**
 * Let the arrow keys move through the rows in this View, and through a field
 * above them. In the field Enter presses the first row.
 */
export const rowKeys: ViewProps = {};
/**
 * Leaves the focus where it is. The app never takes it from a field for a
 * button.
 */
export const unfocusing: PressableProps = {};
/** Only an intentional focus should expand a parked editor. */
export const parked = {};
export const resultKeys: ViewProps = {};
/** The area around a sheet or a drawer. A press there closes it. */
export const veil: PressableProps = {};
/**
 * Hide what is `covered` from screen readers, and keep the keyboard out of it.
 * The focus moves into a surface that opens `above` others and returns to
 * where it was. Spread the result on the View around each surface.
 */
export const useSurface = (covered: boolean, _above = false): ViewProps => ({
  "aria-hidden": covered,
});

/** The focus in a row that `leaves` its list goes to the next one. */
export const useHeir = (_leaves: boolean): ViewProps => ({});

/** Tell a screen reader that a sheet or a question is a dialog. */
export const dialog = (_title: string): ViewProps => ({});

/** Call `back` for the system back action until the component unmounts. */
export function useSystemBack(back: () => boolean) {
  useEffect(() => {
    // Android can mount the app again before the old one unmounts, for
    // example for a new font size. BackHandler keeps a function only once, so
    // the old one would remove it for both.
    const events = BackHandler.addEventListener("hardwareBackPress", () =>
      back(),
    );
    return () => events.remove();
  }, [back]);
}

/** Marks the row of what is open now. */
export const currentRow = (selected?: boolean): ViewProps => ({
  "aria-selected": selected,
});
/** Of several tabs the tab key stops only at the chosen one. */
export const tabStop = (_chosen: boolean): ViewProps => ({});
/** The widest column of the settings. */
export const settings = column.page;
/** Least height of a line in a docked panel. A mouse needs less than a finger. */
export const line = touch;
/** The docked panels that the user hid. */
export const folded = store({ left: false, right: false });
/** Hide a docked panel or show it again. The app always shows them. */
export const fold: ((side: Side, hidden: boolean) => void) | undefined =
  undefined;
/** Names a panel for the buttons that control it. A drawer is a dialog. */
export const panel = (
  _side: Side,
  _name: string,
  _docked: boolean,
): ViewProps => ({});
/** Names the content, which stays while a drawer becomes a docked panel. */
export const landmark = (_name: string): ViewProps => ({});
/** Tells what a button opens or closes. */
export const controls = (_side: Side, _open: boolean): ViewProps => ({});
/**
 * A row can leave its list while it has the focus. `heirs` names who may have
 * it then, the best one first, unless the row was drawn again elsewhere. Mount
 * where the list is drawn.
 */
export const useHeirs = (_heirs: (id: string) => string[]) => {};
/** Lets the content follow a docked panel that slides. */
export const slide: ViewStyle = {};
