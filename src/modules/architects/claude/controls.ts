import type { Update } from "../../../contracts/architect.ts";

// A control acknowledgement authorizes one native user frame. The
// original input needs a correlated cancellation or terminal abort.
export function controls(
  session: string,
  abandon: (keepChildren: boolean) => void,
  background: () => Set<string> | undefined,
) {
  const sent = new Set<string>();
  const running = new Set<string>();
  const cancelled = new Set<string>();
  const apiFailures = new Set<string>();
  const cancellations = new Set<string>();
  const expired = new Set<string>();
  let interruptedRuns: Set<string> | undefined;
  let write: (frame: string) => void, emit: (event: Update) => void;
  let pending:
    | {
        id: string;
        prompt: string;
        request: string;
        previous: Set<string>;
        runs?: Set<string>;
        accepted: boolean;
        timeout: NodeJS.Timeout;
      }
    | undefined;

  function input(uuid: string, content: string) {
    sent.add(uuid);
    return (
      JSON.stringify({
        type: "user",
        uuid,
        session_id: session,
        message: { role: "user", content },
      }) + "\n"
    );
  }
  function clear() {
    clearTimeout(pending?.timeout);
    pending = undefined;
  }
  let reported = false;
  function uncertain() {
    if (reported) return;
    reported = true;
    emit({
      type: "reply",
      commandIds: [],
      outcome: {
        result: "",
        error: "Interrupted command without a confirmed control response",
        unconfirmed: true,
      },
    });
  }
  function retire(id: string) {
    if (cancelled.has(id)) return;
    cancelled.add(id);
    const failed = apiFailures.delete(id);
    cancellations.delete(id);
    running.delete(id);
    // A failed parent request can leave background children finishing
    // normally. The final activity drain closes any still unconfirmed.
    abandon(failed && !pending?.previous.has(id) && !expired.has(id));
    emit({ type: "receipt", id, state: "interrupted" });
    if (expired.delete(id)) uncertain();
    if (
      pending?.accepted &&
      [...pending.previous].every((key) => !running.has(key))
    )
      clear();
  }
  function reject(timeout = false) {
    if (!pending || pending.accepted) return;
    const { id, previous } = pending;
    clear();
    emit({ type: "receipt", id, state: "rejected" });
    if (timeout)
      for (const key of previous) if (running.has(key)) expired.add(key);
    if ([...previous].some((key) => cancelled.has(key))) uncertain();
  }

  return {
    input(id: string, prompt: string) {
      if (pending && !pending.accepted) {
        emit({ type: "receipt", id, state: "rejected" });
        return "";
      }
      return input(id, prompt);
    },
    dispose: clear,
    bind(send: typeof write, notify: typeof emit) {
      write = send;
      emit = notify;
    },
    interrupt(id: string, prompt: string) {
      const runs = background();
      if (pending || (!running.size && !runs) || expired.size) {
        emit({ type: "receipt", id, state: "rejected" });
        return;
      }
      const request = "interrupt:" + id;
      const timeout = setTimeout(() => reject(true), 15000).unref();
      pending = {
        id,
        prompt,
        request,
        previous: new Set(running),
        runs,
        accepted: false,
        timeout,
      };
      write(
        JSON.stringify({
          type: "control_request",
          request_id: request,
          request: { subtype: "interrupt" },
        }) + "\n",
      );
    },
    read(event: any, pairedDenial = false) {
      if (event.type === "control_response") {
        const reply = event.response;
        if (
          pending &&
          !pending.accepted &&
          reply?.request_id === pending.request
        ) {
          if (reply.subtype !== "success" || reply.error) reject();
          else {
            pending.accepted = true;
            interruptedRuns = pending.runs;
            clearTimeout(pending.timeout);
            write(input(pending.id, pending.prompt));
            if ([...pending.previous].every((id) => !running.has(id))) clear();
          }
        }
        return true;
      }
      // An API failure can end a command with cancelled instead of
      // completed. Neither frame by itself establishes consumption.
      if (
        event.type === "result" &&
        event.is_error === true &&
        event.terminal_reason === "api_error" &&
        Array.isArray(event.user_message_uuids)
      ) {
        for (const id of event.user_message_uuids) {
          if (!running.has(id)) continue;
          apiFailures.add(id);
          if (pairedDenial && cancellations.has(id)) retire(id);
        }
      }
      if (event.type !== "command_lifecycle" || !sent.has(event.command_uuid))
        return false;
      const id = event.command_uuid;
      if (cancelled.has(id)) return true;
      if (event.state === "started") running.add(id);
      // A bare cancellation predating an error is ambiguous. Only a
      // matched refusal can bracket the two receipts in either order.
      if (pairedDenial && event.state === "cancelled" && running.has(id))
        cancellations.add(id);
      if (
        event.state === "cancelled" &&
        (pending?.previous.has(id) || expired.has(id) || apiFailures.has(id))
      ) {
        retire(id);
        return true;
      }
      if (["completed", "rejected"].includes(event.state)) {
        running.delete(id);
        cancellations.delete(id);
        apiFailures.delete(id);
        expired.delete(id);
        if (
          pending?.previous.has(id) &&
          [...pending.previous].every((key) => !running.has(key))
        ) {
          if (pending.accepted) clear();
          else reject();
        }
      }
      return false;
    },
    interrupted(event: any) {
      const ids = event.user_message_uuids;
      const aborted =
        event.is_error === true &&
        [
          "aborted_tools",
          "aborted_streaming",
          "interrupted",
          "aborted",
        ].includes(event.terminal_reason);
      // An interrupted native review can return an abort after the
      // control ACK. It owns no user command to retire.
      const review =
        aborted &&
        event.origin?.kind === "task-notification" &&
        !event.user_message_uuid &&
        (ids === undefined || (Array.isArray(ids) && ids.length === 0)) &&
        interruptedRuns?.delete(event.origin.runId);
      if (review) return true;
      if (!aborted) interruptedRuns = undefined;
      const interrupted =
        aborted &&
        Array.isArray(ids) &&
        ids.length > 0 &&
        ids.every(
          (id) =>
            typeof id === "string" &&
            (cancelled.has(id) || expired.has(id) || pending?.previous.has(id)),
        );
      if (interrupted) for (const id of ids) retire(id);
      return interrupted;
    },
  };
}
