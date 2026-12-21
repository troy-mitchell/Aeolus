import type { WorkProfile } from "./profile.ts";
import type { Run } from "../core/db.ts";

export type ExecutorConfig = { adapter?: string; [key: string]: unknown };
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
  // A single explicit refusal before streaming or starting any tool.
  rejected: boolean;
};
export interface ExecutorModule {
  id: string;
  resumable: boolean;
  workProfile?: boolean;
  // The adapter writes the attempt's activity file itself.
  activity?: boolean;
  validateModel?(id: string, effort?: string): void;
  validate(options: ExecutorConfig): void;
  // Optional local proof of the exact private log used for an interrupted
  // continuation. Never return its path or contents.
  sessionRevision?(
    alias: string,
    home: string,
    session: string,
    cwd: string,
  ): string | undefined;
  fingerprint?(alias: string, home: string, target?: ExecutorTarget): string;
  observe?(file: string): ExecutorObservation | undefined;
  probe?(
    alias: string,
    home: string,
    target: ExecutorTarget,
    timeout: number,
    signal: AbortSignal,
  ): Promise<ExecutorObservation | undefined>;
  launch(
    options: ExecutorConfig,
    run: Run,
    home: string,
    work?: WorkProfile,
    observationFile?: string,
    activityFile?: string,
  ): Launch;
}
