import { guardCommand } from "./commands.ts";
import { randomUUID } from "node:crypto";

// SSH still goes through Pi's native Bash tool and permission checks. The
// server keeps a foreground supervisor with a unique argv tag. No copied
// script, polling process, remote temporary file or reusable PID is needed.
const hostPattern = /^(?:[\w.][\w.-]*@)?[\w][\w.-]{0,252}$/;
const tokenPattern = /^[a-f0-9-]{36}$/;
export function quote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}
function ssh(host: string, body: string) {
  if (typeof host !== "string" || !hostPattern.test(host))
    throw Error("Expected one SSH host alias without options");
  return (
    "ssh -T -o BatchMode=yes -o ConnectTimeout=15 -- " +
    host +
    " " +
    quote(body)
  );
}

export function remoteJob(host: string, command: string, timeout: number) {
  const guard = guardCommand({
    toolName: "bash",
    input: { command: ssh(host, command) },
  });
  if (guard) throw Error(guard.reason);
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 7200)
    throw Error("Invalid check timeout");
  const token = randomUUID();
  // Give the remote deadline a chance to report before the transport
  // deadline. The receipt only corroborates the structured native exit.
  const body =
    "timeout -k 3s " +
    timeout +
    "s bash -eo pipefail -c " +
    quote(command) +
    "; rc=$?; printf '\\nAEOLUS_EXIT_" +
    token +
    '=%d\\n\' "$rc"; exit "$rc"';
  return {
    token,
    command: ssh(host, "bash -c " + quote(body) + " aeolus-check-" + token),
  };
}

export function remoteReceipt(token: string, text: string, code?: number) {
  return (
    Number.isSafeInteger(code) &&
    code !== 255 &&
    text
      .split("\n")
      .some((line) => line.trim() === "AEOLUS_EXIT_" + token + "=" + code)
  );
}

// This is an identity check only. A vanished wrapper does not prove that
// every descendant exited, nor does it establish a successful result.
export function remoteInspect(host: string, token: string) {
  if (typeof token !== "string" || !tokenPattern.test(token))
    throw Error("Invalid check identity");
  return ssh(
    host,
    'pgrep -u "$(id -u)" -f ' +
      quote("^bash -c .* aeolus-check-" + token + "$") +
      " >/dev/null",
  );
}
