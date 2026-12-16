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
  const clean = text
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /\b(?:bearer\s+|(?:[\w-]{0,64}(?:token|secret|password|api[_-]?key)|authorization)["']?\s*[:=]\s*["']?)(?:bearer\s+)?[^\s"',;]+/gi,
      "[redacted]",
    )
    .replace(
      /\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]+)\b/g,
      "[redacted]",
    )
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[redacted]@")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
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
