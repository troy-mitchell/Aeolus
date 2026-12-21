// Logical names are scoped to one proposal. The daemon owns job IDs,
// repository resolution, workspace creation, routing and admission.
export type BatchTask = {
  name: string;
  category: string;
  complexity?: import("./executor.ts").Complexity;
  task: string;
  verificationOnly?: boolean;
  after?: string[];
  resources?: string[];
  checkAfter?: string;
};
export type Batch = {
  jobs: BatchTask[];
  repository?: string;
  review?: {
    job: string;
    decision: "accept" | "revise" | "reject";
    evidence: string;
    // Reject the empty worker result but confirm a separate manual outcome.
    completedByArchitect?: true;
  };
};

export type Limits = { global: number; project: number; account: number };
export const defaults: Limits = { global: 3, project: 3, account: 3 };

// This line belongs to the generated policy preamble. Its old spelling
// participates in the native binding key of existing conversations.
const previous = "Give the executor one bounded task with the goal,";
const current = "Give each executor a bounded outcome with the goal,";
export function assignmentPolicy(text?: string, binding = false) {
  if (!text?.startsWith("# Delegation rules\n")) return text;
  return binding
    ? text.replace(current, previous)
    : text.replace(previous, current);
}

export const serialReasons = [
  "single_outcome",
  "dependency",
  "shared_state",
  "isolation_unavailable",
  "user_requested",
  "revision",
] as const;
export type SerialReason = (typeof serialReasons)[number];

export const reassessAfter = 3;

export function effectiveLimits(captured = defaults, loaded?: Limits): Limits {
  const minimum = (field: keyof Limits) =>
    Math.min(captured[field], loaded?.[field] ?? Infinity);
  return {
    global: minimum("global"),
    project: minimum("project"),
    account: minimum("account"),
  };
}

// Only unsettled work and the current review are retained on the parent.
// Each job remains an ordinary durable child with its own activity history.
export type Group = {
  jobs: string[];
  pending: string[];
  reviewing?: string;
  // A group tracks whether a final summary must mention incomplete work.
  incomplete?: number;
};

export type Member = {
  name: string;
  verificationOnly?: boolean;
  after: string[];
  resources: string[];
  repository?: string;
  replaces?: string;
  revision?: number;
  review?: "pending" | "reviewing" | "accepted" | "revised" | "rejected";
  evidence?: string;
  completedByArchitect?: true;
  blocked?:
    | "dependencies"
    | "resources"
    | "capacity"
    | "account"
    | "workspace"
    | "review";
};
