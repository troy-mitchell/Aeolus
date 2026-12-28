/**
 * The daemon's state as a snapshot carries it. src/server/browser-state.ts
 * selects the fields and src/core/ defines them. The daemon sends more than
 * this. Add a field here when a shared module or a screen starts to read it.
 * A daemon can be older or newer than its client. Mark a field optional when
 * an older one omits it, and expect values that are not listed.
 *
 * @typedef {object} Subject
 * @property {string} id
 * @property {string} title
 * @property {string} [naming] "manual" if the user gave the title. Any other
 *   value belongs to automatic naming and can change without a new revision.
 * @property {string} adapter
 * @property {string} [cwd]
 * @property {string} [key] The project directory that conversations share, such
 *   as the top level of a Git repository. An older daemon omits it. Use cwd then.
 * @property {boolean} [general] It lives in the General directory and belongs
 *   to no project. Check this before key.
 * @property {{ at: number, text?: string }} [last] When the user last wrote, and
 *   one line about the last completed turn. Model output never moves the time.
 * @property {string | null} [model]
 * @property {{ adapter: string, level: string }} [effortPreference]
 * @property {string} [delegation] "off", or missing while delegation.yaml applies.
 * @property {number} [workspacePeers]
 *
 * A conversation that left the list. Its messages, runs and inbox items are
 * not in the snapshot.
 * @typedef {object} Archived
 * @property {string} id
 * @property {string} title
 * @property {string} [cwd]
 * @property {string} [key]
 * @property {boolean} [general]
 * @property {number} at When it was archived.
 * @property {string} [reason] "age" or "user", or missing for one that was hidden before the archive.
 * @property {number} lastActivity Zero if no record has a time.
 * @property {number} [unread]
 *
 * @typedef {object} Entry
 * @property {string} [id] Unique within a subject. A mirrored reply shares it.
 * @property {string} subject
 * @property {string} role
 * @property {string} text
 * @property {number} at
 * @property {string} [run] The exchange's ID for a console entry.
 * @property {string} [inputId]
 * @property {string} [answerTo] The question that it answers.
 * @property {string} [architect]
 * @property {boolean} [pendingAnswer]
 *
 * @typedef {object} Notice
 * @property {string} id The entry it announces.
 * @property {string} source The run or step that raised it.
 * @property {string} subject
 * @property {string} kind unread, question, confirmation or review.
 * @property {string} text
 * @property {number} [at]
 * @property {boolean} [needs] It waits for a decision.
 * @property {boolean} [muted]
 * @property {boolean} [requiresResolution]
 * @property {string} [questionId]
 * @property {{ choices: string[], multiple?: boolean, custom?: boolean }} [form]
 * @property {boolean} [replyOptions]
 *
 * @typedef {object} Exchange
 * @property {string} id
 * @property {string} text
 * @property {string} status queued, running or done.
 * @property {string} [kind] How the console answered, such as direct, or
 *   dispatch if it passed the request on.
 * @property {string} [subject]
 * @property {string} [run] The turn it was passed to.
 * @property {string} [inputId]
 * @property {string} [answer]
 * @property {boolean} [previewsRequest] The answer previews the request that
 *   was sent, which can be another one than `text`.
 *
 * @typedef {object} Profile
 * @property {string} adapter
 * @property {string | null} [model]
 * @property {boolean} [preferred]
 * @property {string} [effort]
 * @property {string[]} levels
 *
 * @typedef {object} Run
 * @property {string} id
 * @property {string} subject
 * @property {string} status queued, running, waiting_quota, delegated,
 *   waiting, uncertain, completed, cancelled or failed.
 * @property {string} text
 * @property {string} [attempt]
 * @property {string} [parent] The delegated turn that owns this job.
 * @property {string} [child]
 * @property {string} [architect]
 * @property {string} [executor]
 * @property {{ platform?: string, modelId?: string, effort?: string }} [executorTarget]
 * @property {string} [category]
 * @property {string} [complexity]
 * @property {number} [started]
 * @property {number} [ended]
 * @property {string} [result]
 * @property {string} [issue]
 * @property {boolean} [cancel]
 * @property {boolean} [clientAlive] The connection of an uncertain run is
 *   lost, but its client still works.
 * @property {Activity} [activity]
 * @property {string} [review]
 * @property {boolean} [reviewing]
 * @property {boolean} [directing]
 * @property {{ job: string, attempt?: string } | null} [directionTarget]
 * @property {string} [takeover]
 * @property {string} [recoveryOf]
 * @property {string[]} [blockedBy]
 * @property {string} [blockedReason]
 * @property {string} [slotWait]
 * @property {string} [serialReason]
 * @property {Parallel} [parallel]
 * @property {{ jobs: string[], reviewing?: string }} [group]
 * @property {Member} [member]
 * @property {{ id: string, name?: string, accepted?: boolean }[]} [dependencies]
 * @property {{ resource: string, name?: string, job: string }[]} [resourceHolders]
 * @property {{ state: string, branch: string, base: string }} [isolation]
 * @property {number} [nativeQuotaRetryAt]
 * @property {number} [nativeQuotaWindowMinutes]
 * @property {{ since?: number, checkAt?: number, selector?: string, availability?: string }} [quotaWait]
 *   `selector` is "pending" while an executor is chosen. `availability` is
 *   "setup" or "unknown" while no architect can be asked.
 * @property {number} [quotaWaitMs]
 * @property {{ attempt?: string, reason: string, deadline: number }} [externalWait]
 * @property {{ attempt?: string, quietThreshold?: number, excessMs?: number, checkAt?: number, reason?: string }} [supervision]
 * @property {Partial<ReplyPreview> & { attempt: string }} [interimReply]
 * @property {Timeline} [interruptTimeline]
 * @property {{ cause: string, unknownEffects?: boolean, recovery?: { action: string, change?: string } }} [interruption]
 * @property {{ id: string, subject: string, attempt: string, text: string, at?: number }} [quietReview]
 * @property {boolean} [queueAfterReview]
 * @property {boolean} [inputClosed]
 * @property {boolean} [canAmend]
 * @property {boolean} [canDirectJob]
 * @property {boolean} [canInterrupt]
 * @property {boolean} [canStopAndSend]
 * @property {boolean} [stoppingForInput]
 * @property {boolean} [canEndAndSend]
 * @property {boolean} [endingForInput]
 *
 * Commands one attempt has worked on.
 * @typedef {object} Timeline
 * @property {string} attempt
 * @property {{ id: string, started: number, superseded?: boolean }[]} segments
 * @property {number} [answeredAt]
 * @property {ReplyPreview & { id: string, at: number }} [preview]
 *
 * @typedef {object} ReplyPreview
 * @property {string} text
 * @property {number} [at]
 * @property {boolean} [truncated]
 * @property {string} [readId]
 * @property {boolean} [read]
 *
 * @typedef {object} Parallel
 * @property {{ global: number, project: number, account: number }} [limits]
 * @property {number} running
 * @property {number} [peak]
 * @property {number} [queued]
 * @property {number} [quota]
 * @property {number} [uncertain]
 * @property {number} [reviews]
 * @property {number} [consecutiveSerial]
 * @property {string} [serialReason]
 *
 * One job of a delegated batch.
 * @typedef {object} Member
 * @property {string} name
 * @property {number} [revision]
 * @property {boolean} [verificationOnly]
 * @property {string} [blocked]
 * @property {string} [review]
 * @property {string} [evidence]
 * @property {string} [replaces]
 * @property {string[]} [resources]
 *
 * @typedef {object} Activity
 * @property {PublicLine} [latest]
 * @property {{ tool: string, label: string, at?: number }} [current]
 * @property {number} [operations]
 * @property {number} [completed]
 * @property {number} [failed]
 * @property {boolean} [gap]
 * @property {string} [retry]
 * @property {number} [requestStartedAt]
 * @property {number} [lastProgressAt]
 * @property {number} [lastActivityAt]
 * @property {number} [backgroundCommands]
 * @property {{ items?: Subagent[], truncated?: boolean }} [subagents]
 * @property {{ modelMs: number, toolMs: number, tokens?: Tokens, lastUsage?: Tokens }} [timing]
 *
 * @typedef {{ context?: number, cacheRead?: number, output?: number, reasoning?: number }} Tokens
 *
 * A public update of an architect.
 * @typedef {{ kind: string, seq?: number, at?: number, text?: string, slot?: number, status?: string }} PublicLine
 *
 * @typedef {object} Subagent
 * @property {number} slot
 * @property {string} status
 * @property {string} [role]
 * @property {string} [step]
 * @property {number} [tokens]
 * @property {number} [tools]
 * @property {string} [title]
 * @property {string} [action]
 * @property {{ text: string, at: number }} [summary]
 * @property {{ text: string, at: number }} [progress]
 * @property {boolean} [resumed]
 * @property {boolean} [previousSession]
 *
 * The commands this daemon offers.
 * @typedef {object} Features
 * @property {string[]} [send]
 * @property {string[]} [jobs]
 * @property {string[]} [inbox]
 * @property {string[]} [subjects]
 * @property {string[]} [environment]
 * @property {string[]} [live] What GET /v1/live lists, such as turns.
 * @property {string[]} [preferences]
 * @property {string[]} [projects] "general" for conversations without a project,
 *   "directories" for choosing and creating a directory.
 *
 * A console message without its answer, from GET /v1/live. The daemon keeps
 * it in memory only, so a snapshot never holds it.
 * @typedef {object} LiveTurn
 * @property {string} id The exchange.
 * @property {"received" | "history" | "thinking" | "reading" | "dispatching"} phase
 * @property {number} since
 * @property {number} at
 * @property {number} seq Rises with each change. A lower one is older.
 * @property {string} [text] The end of the thinking, with credentials masked.
 * @property {number} [tokens] An estimate, when there is no text.
 *
 * @typedef {object} State
 * @property {number} throughSeq
 * @property {string} [language]
 * @property {Features} [features]
 * @property {{ usage?: string }} [preferences] What the user chose for every client.
 * @property {boolean} [mainstage] The console is set up.
 * @property {boolean} [quotaEnabled]
 * @property {boolean} [delegationAvailable]
 * @property {Profile[]} profiles
 * @property {Subject[]} subjects
 * @property {Entry[]} entries
 * @property {{ id: string, status: string, reason?: string }[]} inputs
 * @property {Run[]} runs
 * @property {Notice[]} inbox
 * @property {Exchange[]} exchanges
 * @property {Archived[]} [archived] Oldest first.
 * @property {number} [archiveAfterDays] 0 if none is archived by itself.
 * @property {{ id: string, at: number }[]} [deleted] The newest 200 deleted conversations.
 * @property {{ exchange?: number, target?: number, entries: number[], run?: number, previous?: { run: number, segment: number } }[]} [timeline]
 *
 * @typedef {object} Snapshot
 * @property {string} revision
 * @property {State} state
 */

/**
 * Apply a full snapshot or a positional patch to the exact revision before it.
 * @param {Snapshot | undefined} previous
 * @param {any} response
 * @returns {Snapshot}
 */
export function merge(previous, response) {
  if (!response.base && response.entryTextRefs === 1) {
    const { state, revision } = response;
    // Resolve only one hop within this response. Keep the materialized
    // strings even if a later patch removes or reorders the source rows.
    /** @param {any[]} rows @param {string[]} fields */
    const restore = (rows, fields) =>
      rows.map((row) => {
        let restored = row;
        for (const field of fields) {
          const i = row[field];
          if (typeof i !== "number") continue;
          const text = state.entries[i]?.text;
          if (!Number.isSafeInteger(i) || typeof text !== "string")
            throw Error("Invalid text reference");
          restored = { ...restored, [field]: text };
        }
        return restored;
      });
    return {
      revision,
      state: {
        ...state,
        entries: restore(state.entries, ["text"]),
        runs: restore(state.runs, ["text", "result"]),
        exchanges: restore(state.exchanges, ["text", "answer"]),
      },
    };
  }
  if (!response.base) return response;
  if (!previous || response.base !== previous.revision)
    throw Error("Stale update");
  /** @type {any} */
  const state = { ...previous.state, ...response.state };
  for (const key of Object.keys(response.patch)) {
    const { length, edits } = response.patch[key];
    const next = state[key].slice(0, length);
    for (const [index, row] of edits) next[index] = row;
    state[key] = next;
  }
  return { revision: response.revision, state };
}

/**
 * An update requested during a read must wait for a later read. In
 * particular, a POST receipt can arrive while a pre-command snapshot is in
 * flight.
 * @param {() => Promise<void>} read
 * @returns {() => Promise<void>}
 */
export function coalesce(read) {
  /** @type {Promise<void> | undefined} */
  let current;
  /** @type {Promise<void> | undefined} */
  let next;
  /** @returns {Promise<void>} */
  function update() {
    if (current) {
      next ??= current.then(() => {
        next = undefined;
        return update();
      });
      return next;
    }
    current = read().finally(() => {
      current = undefined;
    });
    return current;
  }
  return update;
}
