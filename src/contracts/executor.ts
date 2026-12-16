import type { WorkProfile } from "./profile.ts";
import type { Run } from "../core/db.ts";

export type ExecutorConfig = { adapter?: string; [key: string]: unknown };
export type ExecutorTarget = {
  platform: string;
  model: string;
  modelId: string;
  account?: string;
};
export type Launch = {
  command: string;
  args: string[];
};
export interface ExecutorModule {
  id: string;
  resumable: boolean;
  workProfile?: boolean;
  validateModel?(id: string): void;
  validate(options: ExecutorConfig): void;
  fingerprint?(alias: string, home: string, target?: ExecutorTarget): string;
  launch(
    options: ExecutorConfig,
    run: Run,
    home: string,
    work?: WorkProfile,
  ): Launch;
}
