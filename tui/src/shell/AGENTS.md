# Interaction and drafts

Read these rules for ../shell.rs, reader interaction and drafts.rs.
Own key transitions, focus, tab identity and per-editor draft storage.

- Keep Space pending until a valid action or Esc. Invalid keys and elapsed time must not dismiss it.
- Keep Ctrl+K and Ctrl+J distinct from ordinary movement and submission. Stop j at the last transcript line.
- Preserve a scrolled viewport across draft focus and incoming replies in the console, previews and pinned tabs. Follow new text only from the tail.
- Move horizontally only to an open pane. Pass through to tmux at the edge.
- Ctrl+K after Ctrl+J returns to the originating sidebar if still open. Preserve the selected identity and changed-item guard across draft focus and snapshot updates.
- Keep preview, pin, H/L navigation and Space b d independent of run lifetime.
- Resolve Enter against the selected message in details.rs. Scope expansion
  by subject and run. Keep activity responses tied to the observed attempt.
- Limit visual selection and text objects to the intended message. Preserve yy and yi( behavior.
- Preserve the console fold and reader position by identity when a pending
  message moves. Opening a source link must not bypass read coverage.
- Keep vim commands of the draft in vim.rs. Let an unfinished command
  consume the next key before any global shortcut. Store the recipient and
  retry identity with every undo step and start a new history after a send
  or an explicit recipient. Leave `p`, `X`, `H` and `L` to their global actions.
- Let `X` act only in the reader and draft of the open conversation and `R`
  only in its reader. Neither may reach it from Subjects or Activity.
- Keep draft files private. Serialize compare-and-replace across clients and preserve recipient and retry identity.
- For draft format changes, test restoring an older file and saving it
  again. Preserve unfamiliar fields or refuse an unsafe overwrite.
- Discard removed subject views without retargeting input. Respect draft retirement markers even while offline.
- Bind usage selection to source and group identity. Capture the refresh target before queuing it and keep full refresh explicit.
- Check the selected inbox identity after refresh. Only an explicit user decision can confirm an action. Open single choices unselected and require full prompt review for long selections.
- Gate Ctrl+X and Ctrl+E on the advertised mode, current project worker, nonempty INSERT draft and absence of selection. In a conversation with a stop target, Ctrl+X with a completely empty draft and no selection stops that run instead; line breaks count as text. Whitespace alone must neither send nor stop. Ending a closed turn always takes two presses, and an extra press while it ends must not become a stop. Consume both keys before overlay or editor handling. Ineligible presses must leave the draft, selection, clipboard and cursor intact. Pin the mode and attempt on retry.
- Keep conversation settings in settings.rs. Send each change as one
  explicit request with a stable retry identity and never show it before
  the snapshot reports it. Keep explicit creation in create.rs. Only its
  `projects/create` recipient may carry a directory or General.
- Choose the place of a new conversation in places.rs. Number each read of a
  directory and drop every answer but the newest. Never take the folder of a
  conversation in General for another one.
- Keep the menu of a row in menu.rs. It decides which entries apply and calls
  the function of the key. Never give an entry an action of its own, and close
  the menu when its row leaves the list.
- Keep renaming in rename.rs. A failed request leaves the typed name in its
  line. An overlay that takes text uses field.rs and receives pasted text in
  `App::paste`, never the draft below it.
- Keep deletion in delete.rs. Only `Y` on a preview that was on the screen to
  its end confirms, and a held key never confirms a second preview. Remove a
  row only when the snapshot does. Afterwards `d` needs a new selection.
- Keep the groups and the order of the Subjects panel in projects.rs. Rows
  have IDs, also the headings, so use `selected_row` and `is_heading` before
  acting on a conversation. Folding is a view state of this process and is
  never stored.
- Keep the search of Subjects and Activity in search.rs. Take the visible rows
  from `tree` and `activity_rows`, so that no key reaches a row that the search
  leaves out. Places and titles still use all projects.
- Keep the archive in archive.rs. `a` acts at once because it can be taken
  back, so a held key must not do both, and a row that moved up needs a new
  selection. Move a row only when the snapshot does.
- Keep stopping in control.rs. Bind a two-press `x` stop to subject, run ID, status and attempt. Send the observed status and attempt on every stop. Disarm on any other key, focus or overlay change and on a snapshot that changes the run or attempt. Never stop a run that needs review.
- Keep Space j and Space x tied to the selected batch child. Verify parent, revision and attempt before submitting. Never reinterpret an older job draft as a project follow-up.
- Never send a restored answer to a different question. Preserve unsent text on transport failure.
- Keep drafts local during quota waits and allow cancellation until the daemon confirms a new state.
- Answer a subject's inbox request through its inbox address. Never route
  it to the running job or turn a delegated run into a writable turn.
- Ignore and restore change presentation only. Send the displayed item ID
  and `questionId`. Bind `i` to the displayed revision and keep list
  selection by identity.
- Count only successfully drawn foreground rows toward reading a reply.
  Require continuous coverage and a stable final view. Verify project
  mirrors against their original address. Suppress automatic reads during
  selection, obstruction, focus loss, tmux copy mode or disconnection.
  Keep all decisions and reviews requiring resolution explicit. Keep an
  inbox visit in inbox.rs until it is read, gone or left. Redraws and
  snapshots must not drop it, and a hidden pane only postpones it.
  Count a live reply only when the active run supplies its read address, as
  a complete preview or as the entry with that ID. Keep folded and truncated
  excerpts out of coverage.
- Guard empty-draft Ctrl+X between a held input receipt and its snapshot.
  A missing row during this interval cannot authorize a cancellation.

## Verification

Run the Rust suite and both [terminal scripts](../../../docs/PROBES.md#terminal).
Drive NORMAL to INSERT and back, switch subjects, restart with a draft,
race two editors and test navigation with panels open and closed.

See the [related guide](../../../docs/guide/terminal.md) and [repository rules](../../../AGENTS.md).
