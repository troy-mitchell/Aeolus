// What a console turn is doing right now. The daemon keeps this in memory for
// signed-in clients. It never enters the ledger, an event, a snapshot, the
// console history, a model request, a log or a file.

/**
 * - `received`: accepted, waiting for its turn.
 * - `history`: tidying the history, with compaction and topic search.
 * - `thinking`: the console model works on the request.
 * - `reading`: loading a skill or a report between two model requests.
 * - `dispatching`: the plan is being applied.
 */
export type LivePhase =
  "received" | "history" | "thinking" | "reading" | "dispatching";

export type LiveTurn = {
  // The exchange ID.
  id: string;
  phase: LivePhase;
  // When the turn began and when this record last changed, in milliseconds.
  since: number;
  at: number;
  // Rises with every change of any turn. A client ignores a record with a
  // lower number than the one it shows.
  seq: number;
  // The end of the thinking: at most 400 characters of plain text without
  // control characters. Known credentials are masked. It stays until the
  // next model request of the turn reports something.
  text?: string;
  // Estimated thinking tokens of one model request. It replaces `text` when
  // the provider only counts.
  tokens?: number;
};

export type Live = { turns: LiveTurn[] };
