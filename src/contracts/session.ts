import type { Config } from "../core/config.ts";

export type VisibleMessage = { role: "user" | "assistant"; text: string };
export type Activity = { status: "open" | "busy"; terminal?: string };
export class SessionOccupied extends Error {
  readonly activity: Activity;
  constructor(activity: Activity) {
    super(
      "Session still " + activity.status + ". Close the other client first.",
    );
    this.activity = activity;
  }
}
export type NativeSession = {
  id: string;
  title: string;
  updatedAt: number; // Unix milliseconds
  revision: string;
  // A local file can grow when the original client exits.
  backing?: { id: string; size: number };
  // A local observation, never permission to resume or remove a session.
  activity?: Activity;
  // Hydrate only the selected conversation, after consent.
  messages?: VisibleMessage[];
};
export type SessionScope = { cfg: Config; cwd: string; signal: AbortSignal };
export interface SessionAccess {
  profile(cfg?: Config): string;
  removal?: {
    description: string;
    // Without a revision, remove what `remains` calls data.
    remove(scope: SessionScope, id: string, revision?: string): Promise<void>;
    // A lookup leaves out a session that it cannot read safely. Look for a
    // local record of this ID, without starting the client. `data` means that
    // the session is gone and only files that belong to it are left.
    remains(
      cwd: string,
      id: string,
      cfg?: Config,
    ): "session" | "data" | undefined;
  };
  // List occupied sessions too. For an explicit ID recheck activity
  // and refuse an open client before loading any conversation evidence.
  find(scope: SessionScope, session?: string): Promise<NativeSession[]>;
}

export type Candidate = Omit<NativeSession, "messages"> & {
  adapter: string;
  profile: string;
  cwd: string;
  key: string;
};
// An existing binding is a navigation target, never an adoption request.
// Older selection menus contain only unbound candidates.
export type SessionOption = Candidate & { managedSubject?: string };
export type Operation = "detach" | "restore" | "delete";
export type Change =
  | { operation: "detach" | "restore" }
  | { operation: "delete"; includeNative?: boolean }
  | { operation: "rename"; title: string }
  | { operation: "regenerate" };
export type Target = { id: string; revision: string };
export type Management = { type: "manage"; target: Target; change: Change };
export type Removal =
  | { type: "reviewRemoval"; request: Confirmation }
  | { type: "remove"; request: Confirmation };
export type Adoption = {
  type: "adopt";
  candidate: Candidate;
  // The discovery question is a console operation, never project work.
  lookupId?: string;
  // Original user exchange. Mixed messages select [start, end) in UTF-16
  // code units. Older decisions and single-purpose requests use the full turn.
  request?: string;
  requestRange?: [number, number];
};
export type SessionJob = Adoption | Management | Removal;
export type Confirmation = {
  type: "confirmChange";
  operation: Operation;
  target: Target;
  stamp: string;
  includeNative?: boolean;
  nativeRevision?: string;
};
// The archived conversations that a request can continue. `request` names the
// saved turns. No type has a `target`, so an older daemon refuses them.
export type SavedRequest = {
  exchange: string;
  sources: string[];
  prior?: string;
  refs?: string[];
  title?: string;
};
export type ArchiveDecision =
  | { type: "selectArchived"; options: Target[]; request: SavedRequest }
  | { type: "archived"; option: Target; request: SavedRequest }
  | {
      type: "replaceArchived";
      option: Target;
      request: SavedRequest;
      stamp: string;
    };
export type SessionDecision =
  | Confirmation
  | ArchiveDecision
  | Adoption
  | { type: "selectSession"; options: SessionOption[] }
  | { type: "selectSubject"; options: Target[]; change: Change };
