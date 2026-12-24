# Terminal client

Own terminal lifetime, transport, editing and presentation. Keep work
and routing decisions in the daemon. Read [shell](src/shell/AGENTS.md)
for shell.rs and [view](src/view/AGENTS.md) for view.rs as well as their
child modules. Check [Markdown](src/markdown/AGENTS.md) for layout changes.

- Start in NORMAL with sidebars closed. Open subjects in NORMAL as previews and pin only on request.
- Keep focus on visible panes. At horizontal boundaries preserve tmux navigation.
- Use explicit reader and editor transitions. Keep the current message and grapheme cursor visible in console, preview and pinned views.
- Keep input responsive while awaiting snapshots, quota and reconnects.
- Keep glyph batching in the terminal backend after the cell diff. Preserve wide-cell positions, style boundaries, selection and copy semantics.
- Keep scroll regions inside terminal presentation. Restore margins and compare the entire resulting screen, including stationary columns alongside a preview. Verify styled cells against the ordinary diff.
- Closing a tab or the terminal cannot cancel its project run. Restore terminal modes on exit.
- Preserve the public [key map](../docs/guide/terminal.md) and update help with every binding change.
- Take entry provenance from the daemon's typed `kind`. Never infer it from
  role names or text. Entries without a kind keep rendering as before.
- Group project history by run and parent ID within a single subject. Preserve message addresses for selection, copy and inbox navigation. Use only typed daemon evidence for historical labels.
- Use the daemon's timeline when available. Keep console folds local to the
  client and exclude excerpts from read receipts. Link to original entries.
- Keep what the console is doing in live.rs, beside the snapshot. Its rules are
  those of `client/live.js`, with common cases in
  `tests/fixtures/console-work.json`. transcript/work.rs draws the block. Move
  and poll only while `App::working()` finds a row of it on the screen. A draw
  that only moves the sign must not void a pending pane check.
- Treat snapshot `features` as the daemon's offer. Hide an action an older
  daemon does not advertise instead of guessing its route.

## Verification

Run the Rust checks in [terminal verification](../docs/PROBES.md#terminal).
Rebuild before running both PTY and tmux scripts. A key that calls a new
daemon route also runs against the real daemon in a disposable home,
not only against a loopback snapshot. Check a narrow window,
reconnect, scrolling, cursor visibility and clipboard delivery. Record
which terminal paths were actually exercised.

See the [related guide](../docs/specs/05-tui.md) and [repository rules](../AGENTS.md).

Use the shared [language catalog](../ui/AGENTS.md) for interface labels.
Keep comparison keys, prompt identities and message bodies independent of
the selected language. Measure the translated text in terminal cells.
