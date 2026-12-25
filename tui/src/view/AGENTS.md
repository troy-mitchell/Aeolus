# Terminal presentation

Apply these rules to ../view.rs and its child renderers. Derive visible
state from the selected conversation, current layout and daemon snapshot.

- Keep shortcut hints in the lower-right area. Reserve space for hints and status before wrapping content.
- Draw conversation settings and the one-cell Subjects delegation mark from the
  snapshot in settings.rs. Never show an unconfirmed value. Show a
  directory in the editor title only for the explicit new-conversation
  recipient.
- Draw a deletion in delete.rs from the daemon's preview. Name what stays as
  clearly as what goes.
- Draw the archived conversations and their panel in archive.rs. Show only
  facts from the snapshot and never promise messages that are not there.
  Translate the daemon's fixed texts about the archive in ../archive.rs and
  leave titles, paths and the user's words alone.
- Draw the block cursor of the focused draft in NORMAL. In INSERT report the
  caret and let terminal.rs show the terminal's own bar cursor there. Report
  none while anything covers the draft.
- Give each mode label its own background. Keep its text and position.
- Take pane hints from the single provider in hints.rs. Follow focus and state, show only keys that act now and drop the lowest priority first. Overlays keep their own hint lines.
- Show the current message in the margin and heading across the console, floating previews and pinned tabs. Keep body styling, status colors, the cursor and explicit selections distinct.
- Report only the unobscured foreground reader's painted rows. Clear a background glyph that straddles an overlay boundary before drawing its border.
- Keep activity readable at subject level and put delivery details in the matching view.
- Render pending answers and held turns once. Keep send hints in sync with the current worker and explain unavailable native interrupts in help.
- Build usage frames from the daemon list. Keep observation age with its adapter or account and reserve a separate shortcut row. Preserve grouping when counters overflow the screen.
- Highlight the selected usage frame. Keep it visible across jumps and resizes, and keep every row of oversized frames reachable.
- Format usage amounts only in the view. For finite USD and CNY subscriptions only, use display zero below half a cent for text, color and fill. Preserve small wallet values and the daemon snapshot. Draw budgets from reported remaining and allowance without subtracting holds.
- Use the daemon's per-turn concurrency counts and serial reasons. Keep job claims and resource waits tied to their child. Preserve selection across updates.
- Derive platform activity from running children in the live snapshot. Account freshness and health checks cannot indicate active work.
- Keep daemon-reported emergency use and recovery trials visible alongside any local selector explanation.
- Keep reset and expiry separate. Show unlimited and unavailable amounts
  explicitly. Never turn missing data into a zero balance.
- Preserve cached values during refresh. Hide disabled actions and handle missing or stale data.
- Keep the producing architect visible in both transcripts. Derive running tool time from its start and refresh locally. Reject an activity response for a replaced attempt.
- Show native subagents from the parent snapshot separately from executor jobs. Fit one child per line and preserve unknown usage. Show current architect work first. Prefer fresh summaries and public progress over task titles and operation labels.
- Separate only explicit `previousSession` rows from current counts. Keep the same slot when a child resumes.
- Merge public milestones with tool history by sequence in the selected attempt. Do not use a child completion to infer that the architect has reviewed it.
- Show one compact card per delegated child. Keep the full assignment,
  report and bounded tool history in details loaded on demand. Mark cached
  details stale while offline and drop activity from an earlier attempt.
- Keep old failures with the originating turn. Match the earlier-version notice in the transcript and activity panel, including the explicit limit exception.
- Count decisions and unread replies separately. A muted decision still
  leaves a waiting or uncertain state visible.

## Verification

Run `cargo test --locked --manifest-path tui/Cargo.toml`.
Assert rendered cells at narrow and wide sizes, including long names,
multiple quota windows, empty panels and a disconnected daemon.
Exercise resize in a real terminal when changing layout.

See the [related guide](../../../docs/specs/05-tui.md) and [repository rules](../../../AGENTS.md).
