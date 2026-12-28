import type { ModelSettings } from "../core/models.ts";

// Progress of one inference while it runs. `text` continues the thinking
// exactly where the previous update ended. `tokens` is the estimated number of
// thinking tokens so far and replaces the previous number. A provider without
// such data never reports.
export type Thinking = { text?: string; tokens?: number };

export type ModelInput = {
  system: string;
  text: string;
  history: string;
} & (
  | { kind: "summary" | "title"; tools: [] }
  | {
      kind: "turn";
      tools: { name: string; description: string; parameters: object }[];
      // Only a console turn has a reader. Its owner accepts an update at any
      // time and never throws to the provider.
      onThinking?: (update: Thinking) => void;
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
  // The home of an architect that is not the client's default.
  home?: string;
};
export interface ModelProvider<S = ModelSettings> {
  infer(settings: S, request: ModelRequest): Promise<ModelResult>;
}
