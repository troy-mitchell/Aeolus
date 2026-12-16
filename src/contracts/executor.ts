import type { WorkProfile } from "./profile.ts";
import type { Run } from "../core/db.ts";

export type ExecutorConfig = { adapter?: string; [key: string]: unknown };
export type Launch = {
  command: string;
  args: string[];
};
export interface ExecutorModule {
  id: string;
  resumable: boolean;
  workProfile?: boolean;
  validate(options: ExecutorConfig): void;
  fingerprint?(alias: string, home: string): string;
  launch(
    options: ExecutorConfig,
    run: Run,
    home: string,
    work?: WorkProfile,
  ): Launch;
}
