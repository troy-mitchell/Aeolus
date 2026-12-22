import type { ModelSettings } from "../core/models.ts";

export type ModelInput = {
  system: string;
  text: string;
  history: string;
} & (
  | { kind: "summary" | "title"; tools: [] }
  | {
      kind: "turn";
      tools: { name: string; description: string; parameters: object }[];
    }
);

export type ModelRequest = ModelInput & {
  id: string;
  deadline: number;
  signal: AbortSignal;
};
export type Inference =
  { text: string } | { call: { name: string; arguments: unknown } };
export type ModelResult = {
  model: string;
  usage?: { input: number; output: number };
  output: Inference;
};
// Without a configured model the inspector uses the architect client's default.
// Console roles still require a full model ID.
export type NativeSettings = Pick<ModelSettings, "provider" | "maxTokens"> & {
  model?: string;
};
export interface ModelProvider<S = ModelSettings> {
  infer(settings: S, request: ModelRequest): Promise<ModelResult>;
}
