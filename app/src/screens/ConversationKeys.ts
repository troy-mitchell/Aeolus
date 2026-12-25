import type { RefObject } from "react";
import type { TextInputInstance, ViewProps } from "react-native";
import type { Folded, Message } from "../../../client/transcript.js";
import type { ListHandle } from "./ConversationList";
import type { RowModel } from "./ConversationRow";

// The keys of a conversation in a browser. The app has none of them.

/** What the keys work with. */
export type Reading = {
  list: RefObject<ListHandle | null>;
  rows: RowModel[];
  /** Fold or unfold the turn of its first row. */
  fold: (row: Message | Folded) => void;
  /** Page back. Undefined at the beginning. */
  earlier?: () => void;
};

/**
 * Moves through the messages, folds their turns and opens them. The focus
 * stands on the message. Spread the result on the View around the conversation.
 */
export const useReadingKeys = (_now: Reading): ViewProps => ({});
/** Take the focus back to the marked message, or only away from where it is. */
export const returnFocus = (_within?: unknown) => false;
/** Leads into the field of the composer and out of it. */
export const useWritingKeys = (
  _field: RefObject<TextInputInstance | null>,
) => {};
/** Makes a row of the list known to the keys. Spread it on the row. */
export const keyed = (_key: string): ViewProps => ({});
