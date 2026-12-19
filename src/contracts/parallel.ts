// Logical names are scoped to one proposal. The daemon owns job IDs,
// repository resolution, workspace creation, routing and admission.
export type BatchTask = {
  name: string;
  category: string;
  task: string;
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
  };
};

export type Limits = { global: number; project: number; account: number };
export const defaults: Limits = { global: 3, project: 3, account: 3 };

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
  after: string[];
  resources: string[];
  repository?: string;
  replaces?: string;
  revision?: number;
  review?: "pending" | "reviewing" | "accepted" | "revised" | "rejected";
  evidence?: string;
  blocked?:
    | "dependencies"
    | "resources"
    | "capacity"
    | "account"
    | "workspace"
    | "review";
};
