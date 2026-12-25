import { redact } from "./redact.ts";

// Only user-visible statements and operation metadata cross the worker boundary.
export type Observation = {
  source: string;
  kind: "finding" | "plan" | "tool" | "gap";
  text: string;
  operation?: string;
  mayWrite?: boolean;
  outcome?: "started" | "succeeded" | "failed" | "unknown";
};

export type Work = {
  position: number;
  source: string;
  run: string;
  attempt?: string;
  origin: string;
  kind:
    | Observation["kind"]
    | "request"
    | "answer"
    | "correction"
    | "report"
    | "question"
    | "job"
    | "workspace"
    | "review"
    | "interruption";
  text: string;
  operation?: string;
  mayWrite?: boolean;
  outcome?: string;
  // Only the producing generation may account for this record without a delivery.
  owner?: string;
};

export function excerpt(text: string, limit = 4096) {
  const shown = redact(text);
  const plain = shown.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
  // Without its control characters a text can read differently.
  const clean = plain === shown ? shown : redact(plain);
  return clean.length <= limit ? clean : clean.slice(0, limit) + " [excerpt]";
}

// Provisional labels can appear in the subject tree and confirmation dialogs.
export function displayTitle(value: unknown) {
  return typeof value === "string"
    ? excerpt(value, 120)
        .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
        .trim()
        .slice(0, 80)
    : "";
}
