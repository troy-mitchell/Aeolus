import type { WorkProfile } from "./profile.ts";
import type { Run } from "../core/db.ts";

export type ExecutorConfig = { adapter?: string; [key: string]: unknown };
export type ExecutorTarget = {
  platform: string;
  model: string;
  modelId: string;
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
  reason: "priority" | "alternate platform" | "fallback model" | "resume";
  budget?: string;
  reservation?: number;
};
export type Launch = {
  command: string;
  args: string[];
  observed?: boolean;
};
export type ExecutorObservation = {
  kind:
    "success" | "platform" | "model" | "throttled" | "authentication" | "quota";
  retryAt?: number;
  // A single explicit refusal before streaming or starting any tool.
  rejected: boolean;
};
export interface ExecutorModule {
  id: string;
  resumable: boolean;
  workProfile?: boolean;
  validateModel?(id: string): void;
  validate(options: ExecutorConfig): void;
  fingerprint?(alias: string, home: string, target?: ExecutorTarget): string;
  observe?(file: string): ExecutorObservation | undefined;
  launch(
    options: ExecutorConfig,
    run: Run,
    home: string,
    work?: WorkProfile,
    observationFile?: string,
  ): Launch;
}
