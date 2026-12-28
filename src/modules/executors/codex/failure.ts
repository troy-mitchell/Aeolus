// What a failed turn says about the service. Read structured fields only.
// The daemon can give a refused assignment to another platform.
import type { ExecutorObservation } from "../../../contracts/executor.ts";

type Kind = ExecutorObservation["kind"];
export type TurnError = { message?: unknown; codexErrorInfo?: unknown };

const names: Record<string, Kind> = {
  unauthorized: "authentication",
  usageLimitExceeded: "quota",
  apiKeySpendLimitExceeded: "quota",
  projectSpendLimitExceeded: "quota",
  organizationSpendLimitExceeded: "quota",
  gatewaySpendLimitExceeded: "quota",
  rateLimitExceeded: "throttled",
  modelNotFound: "model",
  internalServerError: "platform",
  serverOverloaded: "platform",
};
const codes: Record<number, Kind> = {
  401: "authentication",
  402: "quota",
  403: "authentication",
  429: "throttled",
  500: "platform",
  502: "platform",
  503: "platform",
  504: "platform",
};
// The only failure without a code of its own. Compare the whole sentence.
const truncated = "Incomplete response returned, reason: max_output_tokens";

function httpStatus(info: unknown) {
  if (!info || typeof info !== "object") return;
  for (const value of Object.values(info)) {
    const status = value?.httpStatusCode;
    if (Number.isInteger(status)) return status as number;
  }
}

export function failureKind(error?: TurnError): Kind | undefined {
  const { codexErrorInfo: info, message } = error ?? {};
  if (message === truncated) return "output_limit";
  if (typeof info === "string")
    return Object.hasOwn(names, info) ? names[info] : undefined;
  const status = httpStatus(info);
  return status === undefined ? undefined : codes[status];
}

/** Whether the service declined a request before it produced anything. */
export function refusal(error: TurnError, everyRequestSeen: boolean) {
  const { codexErrorInfo: info } = error;
  if (typeof info === "string")
    return (
      Object.hasOwn(names, info) &&
      !["internalServerError", "serverOverloaded"].includes(info)
    );
  const status = httpStatus(info);
  return (
    (status !== undefined && [401, 402, 403, 429].includes(status)) ||
    // An unreported attempt before it could have started the work.
    (status === 503 && everyRequestSeen)
  );
}

/** When a used-up subscription window ends. */
export function resetTime(limits: any) {
  const ends = [limits?.primary, limits?.secondary].flatMap((window) =>
    window?.usedPercent >= 100 && Number.isSafeInteger(window.resetsAt)
      ? [window.resetsAt * 1000]
      : [],
  );
  return ends.length ? Math.max(...ends) : undefined;
}
