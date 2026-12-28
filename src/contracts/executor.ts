import type { DependencyIssue } from "./environment.ts";
import type { WorkProfile } from "./profile.ts";
import type { Run } from "../core/db.ts";
import type { Config } from "../core/config.ts";
import type { Quota } from "./quota.ts";

export type ExecutorConfig = { adapter?: string; [key: string]: unknown };
export const complexities = ["routine", "standard", "complex"] as const;
export type Complexity = (typeof complexities)[number];
export type ExecutorTarget = {
  platform: string;
  model: string;
  modelId: string;
  effort?: string;
  account?: string;
};
export type RoutedAssignment = {
  route: string;
  model: string;
  fallbackModels: string[];
  maxComplexity?: Complexity;
  revision: string;
};
export type ExecutorDecision = {
  route: string;
  reason:
    | "priority"
    | "alternate platform"
    | "fallback model"
    | "resume"
    | "emergency";
  budget?: string;
  reservation?: number;
  emergency?: boolean;
  trial?: boolean;
  selected?: boolean;
  explanation?: string;
};
export type Admission = {
  attempt: string;
  platform: number;
  model: number;
  trial: boolean;
  workspace?: string;
};
export type Launch = {
  command: string;
  args: string[];
  observed?: boolean;
};
export type ExecutorObservation = {
  kind:
    | "success"
    | "output_limit"
    | "platform"
    | "model"
    | "throttled"
    | "authentication"
    | "quota";
  retryAt?: number;
  // The service explicitly refused every request of this attempt before it
  // produced anything, so another platform can start the work from scratch.
  rejected: boolean;
};
export interface ExecutorModule {
  id: string;
  resumable: boolean;
  workProfile?: boolean;
  // The adapter writes the attempt's activity file itself.
  activity?: boolean;
  validateModel?(id: string, effort?: string): void;
  // Ordered from least to most intensive. Absence rules out adaptive effort.
  effortLevels?: readonly string[];
  validate(options: ExecutorConfig): void;
  localIssue?(
    alias: string,
    options: ExecutorConfig,
    home: string,
    routed: boolean,
  ): DependencyIssue | undefined;
  // Optional local proof of the exact private log used for an interrupted
  // continuation. Never return its path or contents.
  sessionRevision?(
    alias: string,
    home: string,
    session: string,
    cwd: string,
  ): string | undefined;
  // Delete the private log of one session by its exact ID, for a deleted
  // conversation. Without `remove` only check it. An unsafe path throws.
  forget?(alias: string, home: string, session: string, remove: boolean): void;
  fingerprint?(
    alias: string,
    home: string,
    target?: ExecutorTarget,
    options?: ExecutorConfig,
  ): string;
  observe?(file: string): ExecutorObservation | undefined;
  // The command that repairs a local issue. Without one it is the setup.
  repair?(alias: string): string;
  // What is left of the subscription that this alias is signed in to. Without
  // one the answer is empty. A failed read throws.
  readUsage?(
    alias: string,
    options: ExecutorConfig,
    home: string,
    cfg: Config,
    signal: AbortSignal,
  ): Promise<Quota["windows"]>;
  probe?(
    alias: string,
    home: string,
    target: ExecutorTarget,
    timeout: number,
    signal: AbortSignal,
    options?: ExecutorConfig,
  ): Promise<ExecutorObservation | undefined>;
  launch(
    options: ExecutorConfig,
    run: Run,
    home: string,
    work?: WorkProfile,
    observationFile?: string,
    activityFile?: string,
    workspacePeers?: number,
  ): Launch;
}
