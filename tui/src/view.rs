use crate::i18n::tr;
mod activity;
mod archive;
mod delete;
mod hints;
mod inbox;
mod quota;
mod settings;
use crate::{
    shell::{App, Draft, Focus, SendMode, ShortcutMenu, items},
    theme::*,
    transcript::{transcript, work},
};
use ratatui::{
    buffer::CellWidth,
    prelude::*,
    widgets::{Block, Clear, Paragraph, Wrap},
};
use ratatui_textarea::TextArea;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

// A wide background glyph can straddle the left edge of an overlay.
// Keeping its leading cell would make the diff skip the first border
// cell and leave a hole when that row scrolls past a different glyph.
fn clear_overlay(f: &mut Frame, rect: Rect) {
    let visible = rect.intersection(f.area());
    if !visible.is_empty() && visible.left() > f.area().left() {
        for y in visible.top()..visible.bottom() {
            let cell = &mut f.buffer_mut()[(visible.left() - 1, y)];
            if cell.symbol().width() > 1 {
                cell.set_symbol(" ");
            }
        }
    }
    f.render_widget(Clear, rect);
}

/// The leading part of `text` that fits in `cells`, marked when shortened.
fn head_cells(text: &str, cells: usize) -> String {
    if text.width() <= cells {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut used = 0;
    for c in text.chars() {
        let w = UnicodeWidthChar::width(c).unwrap_or(0);
        if used + w + 1 > cells {
            break;
        }
        used += w;
        out.push(c);
    }
    if cells > 0 {
        out.push('…');
    }
    out
}

/// The trailing part of `text` that fits in `cells`, marked when shortened.
fn tail_cells(text: &str, cells: usize) -> String {
    if text.width() <= cells {
        return text.to_owned();
    }
    let mut out: Vec<char> = vec![];
    let mut used = 0;
    for c in text.chars().rev() {
        let w = UnicodeWidthChar::width(c).unwrap_or(0);
        if used + w + 1 > cells {
            break;
        }
        used += w;
        out.push(c);
    }
    let tail: String = out.into_iter().rev().collect();
    if cells > 0 {
        format!("…{tail}")
    } else {
        tail
    }
}

fn panel(label: &str, active: bool) -> Block<'static> {
    panel_frame(active).title(format!(" {label} "))
}

fn panel_frame(active: bool) -> Block<'static> {
    Block::bordered()
        .border_type(ratatui::widgets::BorderType::Rounded)
        .border_style(Style::default().fg(if active { ACCENT } else { MUTED }))
}

fn header(f: &mut Frame, app: &App, area: Rect, counts: [usize; 3]) {
    let mut left = Line::from(vec![
        format!(" {loc0} {}  ", counts[0], loc0 = tr("Needs you")).fg(if counts[0] > 0 {
            DANGER
        } else {
            MUTED
        }),
        format!("{loc0} {}  ", counts[1], loc0 = tr("Unread")).fg(ACCENT),
        format!("{loc0} {} ", counts[2], loc0 = tr("Running")).fg(WARN),
    ]);
    if left.width() + 9 > area.width as usize {
        left = Line::from(vec![
            " Aeolus".bold(),
            format!(" ?{} ", counts[0]).fg(if counts[0] > 0 { DANGER } else { MUTED }),
            format!("{} {loc0} ", counts[1], loc0 = tr("unread")).fg(ACCENT),
            format!("▶{} ", counts[2]).fg(WARN),
        ]);
    }
    let limit = (area.width as usize).saturating_sub(left.width()).max(9);
    let tabs: Vec<_> = app
        .tabs
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let title = app.title(&d.id).lines().next().unwrap_or("");
            let title =
                crate::markdown::wrap_plain_limited(title, limit.saturating_sub(2).clamp(1, 18), 1)
                    .pop()
                    .unwrap_or_default();
            let span = format!(" {title} ").fg(MUTED);
            if i == app.tab {
                span.fg(ACCENT).bg(SELECT).bold()
            } else {
                span
            }
        })
        .collect();
    let mut start = app.tab;
    let mut end = start + 1;
    let mut w = tabs[start].width();
    while start > 0 && w + tabs[start - 1].width() <= limit {
        start -= 1;
        w += tabs[start].width();
    }
    while end < tabs.len() && w + tabs[end].width() <= limit {
        w += tabs[end].width();
        end += 1;
    }
    let [info, bar] =
        Layout::horizontal([Constraint::Min(0), Constraint::Length(w as u16)]).areas(area);
    let version = concat!(" v", env!("CARGO_PKG_VERSION"), env!("AEOLUS_SUFFIX"));
    if area.width >= 44 && left.width() + 9 <= info.width as usize {
        left.spans.insert(0, " Aeolus ".bold());
        if left.width() + version.len() <= info.width as usize {
            left.spans.insert(1, version.fg(MUTED));
        }
    }
    f.render_widget(left, info);
    f.render_widget(Line::from(tabs[start..end].to_vec()).right_aligned(), bar);
}
pub(crate) type LayoutKey = (u64, usize, Option<usize>, bool, u64);
pub(crate) struct TranscriptFrame {
    id: String,
    key: LayoutKey,
    lines: Vec<Line<'static>>,
    starts: crate::transcript::Starts,
    /// What the console is working on. These lines change between layouts.
    blocks: Vec<work::Block>,
}
fn reader(f: &mut Frame, app: &App, draft: &Draft, rect: Rect, active: bool) -> (Rect, usize) {
    let id = draft.id.as_str();
    let cwd = if id == "main" {
        None
    } else {
        items(&app.data["subjects"])
            .iter()
            .find(|s| s["id"] == id)
            .and_then(|s| s["cwd"].as_str())
            .map(String::from)
    };
    let [dir, body] = Layout::vertical([
        Constraint::Length(u16::from(cwd.is_some())),
        Constraint::Min(0),
    ])
    .areas(rect);
    if let Some(cwd) = cwd {
        f.render_widget(
            Line::from(format!(" {loc0} {cwd}", loc0 = tr("Directory")).fg(MUTED)),
            dir,
        )
    }
    let subject = items(&app.data["subjects"]).iter().find(|s| s["id"] == id);
    let mut label = match subject.and_then(|s| s["adapter"].as_str()) {
        Some(adapter) => format!("{} · {}", app.title(id), adapter),
        None => app.title(id).to_owned(),
    };
    if let Some(n) = subject
        .and_then(|s| s["workspacePeers"].as_u64())
        .filter(|n| *n > 0)
    {
        label = format!("{} {n} · {label}", tr("Other active sessions"));
    }
    let block = panel(&label, active);
    let inner = block.inner(body);
    f.render_widget(block, body);
    // Reserve the reader marker even when the draft has focus.
    let width = usize::from(inner.width.saturating_sub(1).max(1));
    // Keep only the foreground surface and its background. Scrolling and
    // selection change the reader, never the immutable transcript layout.
    let slot = usize::from(app.preview.as_ref().is_some_and(|d| std::ptr::eq(d, draft)));
    let mut cached = app.frames[slot].borrow_mut();
    let selecting = app.selecting();
    let mut reader = draft.reader.borrow_mut();
    let expanded = draft.expanded_index(&app.data);
    let tick = if expanded.is_some() || (std::ptr::eq(draft, app.draft()) && app.clock_visible(id))
    {
        crate::transcript::now_ms() / 1000
    } else {
        0
    };
    let key = (app.revision, width, expanded, app.online, tick);
    if selecting && let Some(frame) = cached.as_ref().filter(|c| c.id == id) {
        // Keep the original logical lines. Re-rendering width-sensitive
        // Markdown or a truncated progress label can move either endpoint.
        reader.rewrap(&frame.lines, &frame.starts, width);
    } else if app.revision == 0
        || reader.layout != Some(key)
        || cached.as_ref().is_none_or(|c| c.id != id || c.key != key)
    {
        let (mut lines, starts, blocks) = if id == "main" {
            crate::transcript::stage(app, width)
        } else {
            let (lines, starts) = transcript(app, id, expanded, width);
            (lines, starts, vec![])
        };
        // A separator belongs between messages, never below the last visible row.
        if lines.last().is_some_and(|line| line.spans.is_empty()) {
            lines.pop();
        }
        if lines.is_empty() {
            lines.push(Line::from(
                tr(" Press i to type or Space for shortcuts.").fg(MUTED),
            ))
        }

        reader.sync(&lines, &starts, width);
        reader.layout = Some(key);

        *cached = Some(TranscriptFrame {
            id: id.to_owned(),
            key,
            lines,
            starts,
            blocks,
        });
    }
    if inner.is_empty() {
        return (inner, 0);
    }
    let frame = cached.as_mut().unwrap();
    if !selecting {
        for block in &frame.blocks {
            for (i, line) in block.lines(&app.live, width).into_iter().enumerate() {
                reader.replace(block.line + i, &line);
                frame.lines[block.line + i] = line;
            }
        }
    }
    let lines = &frame.lines;
    let unobscured = !selecting
        && app.online
        && !app.blurred
        && app.overlay.is_empty()
        && app.shortcuts.is_none()
        && app.prompt.is_none()
        && app.recovery.is_none()
        && matches!(app.focus, Focus::Read | Focus::Input);
    if active
        && unobscured
        && inner.width > 1
        && let Some((key, explicit)) = draft.seek.take()
        && let Some(index) = items(&app.data["entries"])
            .iter()
            .position(|e| e["subject"] == id && e["id"] == key)
        && reader.locate(crate::transcript::Message::Entry(index))
        && explicit
        && (app.inbox().iter().any(|i| {
            i["id"] == key
                && matches!(i["kind"].as_str(), Some("unread" | "review"))
                && i["requiresResolution"] != true
        }) || app
            .active(id)
            .and_then(crate::transcript::quiet_review)
            .is_some_and(|notice| notice["id"] == key))
    {
        app.viewed.borrow_mut().push_back(key);
    }
    if active
        && draft.reveal_details.take()
        && let Some(index) = expanded
    {
        reader.reveal_run(index, usize::from(inner.height));
    }
    reader.paint(
        f,
        inner,
        lines,
        active,
        message_marker(app.data["messageMarkerColor"].as_str()),
    );
    for line in frame
        .blocks
        .iter()
        .flat_map(|b| b.line..b.line + work::ROWS)
    {
        let row = lines[line].to_string();
        let indent = row.len() - row.trim_start().len();
        if let Some(y) = reader.painted(line, inner.height) {
            let at = Position::new(inner.x + indent as u16, inner.y + y);
            app.live.mark(at, f.buffer_mut());
        }
    }
    if unobscured && std::ptr::eq(draft, app.draft()) {
        for entry in reader.displayed_entries(inner) {
            app.visible_reply(entry, inner.width);
        }
    }
    // The panel owns its vertical borders on each text row. Keep the
    // narrower content bounds above for wrapping, selection and receipts.
    let band = Rect {
        y: inner.y,
        height: inner.height,
        ..body
    };
    (band, reader.painted_top)
}
/// The screen cell under the draft's cursor. Valid once `text` is drawn in
/// `inner`, because drawing records the scroll offset.
fn cursor_cell(text: &TextArea<'_>, inner: Rect) -> Option<Position> {
    let (cursor, at) = (text.cursor(), text.screen_cursor());
    let (top, left) = text.scroll_offset();
    let line = &text.lines()[cursor.0];
    let end = line
        .char_indices()
        .nth(cursor.1)
        .map_or(line.len(), |(i, _)| i);
    // The component adds up single characters, but the grid draws a joined
    // emoji as one glyph. Without the difference the cursor drifts right.
    let cells = |s: &str| i64::from(s.cell_width());
    let drift: i64 = line[..end]
        .graphemes(true)
        .filter(|g| !g.contains(char::is_control))
        .map(|g| {
            let single = g.chars().map(|c| cells(c.encode_utf8(&mut [0; 4])));
            single.sum::<i64>() - cells(g)
        })
        .sum();
    let col = i64::try_from(at.col).ok()? - drift - i64::from(left);
    let cell = Position::new(
        u16::try_from(col).ok()?.checked_add(inner.x)?,
        u16::try_from(at.row)
            .ok()?
            .checked_sub(top)?
            .checked_add(inner.y)?,
    );
    inner.contains(cell).then_some(cell)
}
/// Draw one draft. NORMAL paints a block into the cells. INSERT returns the
/// position instead, because a cell cannot show a bar between two glyphs.
fn editor(f: &mut Frame, app: &App, draft: &Draft, area: Rect, active: bool) -> Option<Position> {
    let name = if let Some(cwd) = crate::shell::creation_dir(draft) {
        let label = tr("New conversation in");
        // Panel borders and the spaces around the title take four cells.
        let room = usize::from(area.width.saturating_sub(4)).saturating_sub(label.width() + 1);
        format!("{label} {}", tail_cells(cwd, room))
    } else if let Some((path, body)) = draft
        .recipient
        .as_ref()
        .filter(|(path, _)| path.starts_with("job/"))
    {
        let action = if body["mode"] == "redirect" {
            tr("Redirect job · Ctrl+X")
        } else {
            tr("Amend job · Enter")
        };
        format!("{action} · {:.8}", &path[4..])
    } else if (draft.id == "main" && app.addressing())
        || app
            .active(&draft.id)
            .is_some_and(|r| r["status"] == "waiting")
    {
        let label = match draft
            .recipient
            .as_ref()
            .and_then(|(_, v)| v["mode"].as_str())
        {
            Some("clarify") => tr("Clarify"),
            Some("supplement") => tr("Supplement"),
            _ => tr("Answer"),
        };
        format!("{label} · {}", app.title(&draft.id))
    } else {
        format!("{term0} {}", app.title(&draft.id), term0 = tr("To"))
    };
    let mut b = panel(&name, active && app.focus == Focus::Input);
    if active && app.send_keys() && app.supports_send(SendMode::Queue) {
        let hint = if app
            .running_draft()
            .is_some_and(|r| r["inputClosed"] == true)
        {
            if app.supports_send(SendMode::StopAndSend) {
                if area.width >= 44 {
                    tr(" Ctrl+X stop & send · Ctrl+E queue ")
                } else {
                    tr(" ^X stop & send · ^E queue ")
                }
            } else if app.supports_send(SendMode::EndAndSend) {
                if area.width >= 48 {
                    tr(" Ctrl+X end turn & send · Ctrl+E queue ")
                } else {
                    tr(" ^X end & send · ^E queue ")
                }
            } else if area.width >= 36 {
                tr(" Input closed · Ctrl+E queue ")
            } else {
                tr(" ^E queue ")
            }
        } else if app
            .running_draft()
            .is_some_and(|r| r["queueAfterReview"] == true)
        {
            if app.supports_send(SendMode::Interrupt) {
                if area.width >= 62 {
                    tr(" Ctrl+X ask architect (may stop job) · Enter / Ctrl+E queue ")
                } else {
                    tr(" ^X may stop job · ^E queue ")
                }
            } else if area.width >= 46 {
                tr(" Enter / Ctrl+E queue after review ")
            } else {
                tr(" Queue after review ")
            }
        } else {
            match (app.supports_send(SendMode::Interrupt), area.width) {
                (true, 53..) => tr(" Enter next step · Ctrl+X interrupt · Ctrl+E queue "),
                (true, 35..) => tr(" Ctrl+X interrupt · Ctrl+E queue "),
                (true, _) => tr(" ^X interrupt · ^E queue "),
                (false, 57..) => tr(" Ctrl+E queue · Worker lacks native interrupt support "),
                (false, _) => tr(" Ctrl+E queue "),
            }
        };
        b = b.title_bottom(Line::from(hint).right_aligned());
    } else if active && app.send_keys() && app.supports_send(SendMode::Interrupt) {
        b = b.title_bottom(Line::from(tr(" Ctrl+X interrupt ")).right_aligned());
    } else if active && app.inserting() && app.can_release() {
        b = b.title_bottom(Line::from(tr(" Ctrl+X end turn & send held ")).right_aligned());
    } else if active && app.inserting() && app.ctrl_x_stops() && app.can_stop(&draft.id) {
        b = b.title_bottom(Line::from(tr(" Ctrl+X stop ")).right_aligned());
    }
    let inner = b.inner(area);
    f.render_widget(b, area);
    let text: &TextArea<'_> = &draft.text;
    f.render_widget(text, inner);
    if !active || app.focus != Focus::Input {
        return None;
    }
    let cell = cursor_cell(text, inner)?;
    if app.inserting() {
        return Some(cell);
    }
    f.buffer_mut()[cell].set_style(Style::new().bg(CURSOR).fg(DARK));
    None
}
fn tree(f: &mut Frame, app: &App, rect: Rect, active: bool) {
    let mut tree = vec![];
    let mut sel = 0;
    let groups = app.subject_groups();
    let mut index = 0;
    for (n, name) in [tr("Needs you"), tr("Running"), tr("Idle")]
        .iter()
        .enumerate()
    {
        tree.push(Line::from(
            format!(" ▾ {name} {}", groups[n].len()).fg([DANGER, WARN, MUTED][n]),
        ));
        for &id in &groups[n] {
            let (needs, unread) = app.counts(Some(id));
            let mark = if needs > 0 {
                format!("? {needs}")
            } else if n == 1 {
                "●".into()
            } else {
                " ".into()
            };
            let suffix = if unread > 0 {
                format!(" · {unread} {loc0}", loc0 = tr("unread"))
            } else {
                String::new()
            };
            let width = usize::from(rect.width.saturating_sub(2));
            let available = width
                .saturating_sub(mark.width() + suffix.width() + 2)
                .max(1);
            let title = crate::markdown::wrap_plain_limited(
                &crate::transcript::sanitize(app.title(id)),
                available,
                1,
            )
            .pop()
            .unwrap_or_default();
            let mut title_line = Line::from(vec![
                settings::delegation_mark(app, id),
                format!("{mark} {title}{suffix}").fg(FG),
            ]);
            if index == app.selected {
                sel = tree.len();
                title_line = title_line.bg(SELECT).bold();
            }
            tree.push(title_line);
            index += 1;
            if let Some(r) = app.active(id).filter(|_| !app.running(id)) {
                let color = if r["status"] == "uncertain" {
                    DANGER
                } else {
                    MUTED
                };
                tree.push(Line::from(
                    format!("   {}", crate::transcript::state(r)).fg(color),
                ));
            }
        }
    }
    let width = usize::from(rect.width.saturating_sub(2));
    if let Some(line) = archive::rows(app, width, index, &mut tree) {
        sel = line;
    }
    clear_overlay(f, rect);
    f.render_widget(
        Paragraph::new(tree)
            .block(panel(tr("Subjects"), active))
            .scroll(((sel as u16 + 3).saturating_sub(rect.height), 0)),
        rect,
    )
}
fn preview(f: &mut Frame, app: &App, d: &Draft, area: Rect) -> ((Rect, usize), Option<Position>) {
    let w = ((area.width as u32 * 85 / 100) as u16)
        .max(80)
        .min(area.width.saturating_sub(2));
    let h = ((area.height as u32 * 85 / 100) as u16)
        .max(12)
        .min(area.height.saturating_sub(2));
    let rect = area.centered(Constraint::Length(w), Constraint::Length(h));
    let b = panel(tr("Preview"), true);
    let inner = b.inner(rect);
    clear_overlay(f, rect);
    f.render_widget(b, rect);
    let [body, input] = Layout::vertical([
        Constraint::Min(2),
        Constraint::Length(app.editor().lines().len().clamp(1, 6) as u16 + 2),
    ])
    .areas(inner);
    let viewport = reader(f, app, d, body, app.focus == Focus::Read);
    (viewport, editor(f, app, d, input, true))
}
fn menus(f: &mut Frame, app: &App, middle: Rect) {
    if app.prompt.is_some() {
        return inbox::prompt(f, app, middle);
    }
    if app.shortcuts.is_none() && app.overlay.is_empty() {
        return;
    }
    let mut lines: Vec<Line> = vec![];
    let (label, r) = if let Some(menu) = app.shortcuts {
        let title = match menu {
            ShortcutMenu::Root => {
                if app.preview.is_none() {
                    lines.extend([
                        tr(" e   Subjects panel").into(),
                        tr(" f   Activity panel").into(),
                    ]);
                }
                if app.can_close_tab() {
                    lines.push(tr(" b   Tabs").into());
                }
                if app.uncertain().is_some() {
                    lines.push(tr(" r   Review interrupted run").into());
                }
                lines.push(tr(" n   Inbox").into());
                if app.quota_enabled() {
                    lines.push(tr(" u   Usage").into());
                }
                lines.push(tr(" h   Help").into());
                "Space"
            }
            ShortcutMenu::Tabs => {
                lines.push(tr(" d   Close current tab").into());
                "Space b"
            }
        };
        let width = middle.width.min(30);
        let bottom = f.area().bottom().saturating_sub(1).max(middle.y);
        let height = (bottom - middle.y).min(lines.len() as u16 + 2);
        (
            title,
            Rect::new(middle.right() - width, bottom - height, width, height),
        )
    } else {
        if let Some((id, issue, attempt)) = &app.recovery {
            lines.extend([
                tr("Confirm only after all related processes have stopped.")
                    .fg(WARN)
                    .into(),
                tr("Y marks this run failed and releases the workspace. Esc cancels.").into(),
                tr("Queued work may start immediately. No input will be replayed.").into(),
                "".into(),
                format!("{loc0} {id}", loc0 = tr("Run")).into(),
                format!(
                    "{term0}: {}",
                    issue.as_str().unwrap_or("unknown"),
                    term0 = tr("Cause")
                )
                .into(),
            ]);
            if let Some(r) = app
                .uncertain()
                .filter(|r| r["id"] == *id && r["issue"] == *issue && r["attempt"] == *attempt)
            {
                lines.push(r["result"].as_str().unwrap_or_default().into());
            } else {
                lines.push(
                    tr("Run changed. Close this dialog and check again.")
                        .fg(WARN)
                        .into(),
                );
            }
        } else if app.overlay == "Architect quota" {
            return quota::draw(f, app);
        } else if app.overlay == "Inbox" {
            return inbox::draw(f, app, middle);
        } else if app.overlay == crate::shell::SETTINGS {
            return settings::draw(f, app, middle);
        } else if app.overlay == crate::shell::DELETION {
            return delete::draw(f, app, middle);
        } else if app.overlay == crate::shell::ARCHIVE {
            return archive::draw(f, app, middle);
        } else {
            lines.extend([
                format!(
                    "Aeolus v{}   {} {}{}",
                    env!("CARGO_PKG_VERSION"),
                    tr("Commit"),
                    env!("AEOLUS_REVISION"),
                    env!("AEOLUS_SUFFIX")
                )
                .bold()
                .into(),
                format!("{} {}",tr("License"), env!("CARGO_PKG_LICENSE"))
                    .fg(MUTED)
                    .into(),
                "".into(),
                tr("Ctrl+H/L panes or tmux   Ctrl+J draft   Ctrl+K back to reader or sidebar").into(),
                tr("i/a/I/A/o/O or Ctrl+J insert   Enter send   Alt+Enter newline").into(),
                tr("Esc normal mode   h/j/k/l 0 ^ $ w/b/e f/F gg/G move   d/c/y with a motion, iw or doubled").into(),
                tr("Draft   x D C s S delete or change   u undo   Ctrl+R redo").into(),
                tr("Enter preview   p pin   H/L switch tabs   Esc close preview").into(),
                tr("Reader   J/K next/previous message   v/V/Ctrl+V select text, lines or a column   y copy   yy line   yi( inside parentheses").into(),
                tr("Console   z fold or expand this turn   Enter open the source").into(),
                tr("R rotate   X cancel   q quit").into(),
                tr("Stop   X or Ctrl+X with an empty draft   x twice in Subjects or Inbox Running").into(),
                if app.data["features"]["jobs"].is_array() {tr("Job card   Space j adjust   Space x cancel job   X cancel run").into()}else{"".into()},
                if app.quota_enabled() {
                    tr("Space b d close pinned tab   Space u usage (j/k select, r selected, R all)")
                } else {
                    tr("Space b d close pinned tab")
                }
                .into(),
                tr("Space e Subjects   Space f Activity   Space n Inbox").into(),
                subject_keys(app).into(),
                tr("Inbox   Ctrl+J/K switch groups   j/k select   Enter open").into(),
                if app.supports_disposition() {
                    tr("Inbox   i ignore one   g ignored   i restore   R read subject   A read all")
                } else {
                    tr("Enter in Inbox   Open one result or question")
                }
                .into(),
                tr("Question   j/k or Space select   Enter send   Y approve   N decline").into(),
            ]);
            if app.running_draft().is_some() {
                let modes = if app.supports_send(SendMode::StopAndSend) {
                    tr("Input closed   Ctrl+X stops the client and sends next   Ctrl+E queues")
                } else if app.supports_send(SendMode::EndAndSend) {
                    tr(
                        "Input closed   Ctrl+X twice ends this turn and sends the draft or a held message   Ctrl+E queues",
                    )
                } else if app
                    .running_draft()
                    .is_some_and(|r| r["inputClosed"] == true)
                    && app.supports_send(SendMode::Queue)
                {
                    tr("Input closed   Ctrl+E queues a new turn after this client exits")
                } else if app
                    .running_draft()
                    .is_some_and(|r| r["queueAfterReview"] == true)
                    && app.supports_send(SendMode::Queue)
                {
                    if app.supports_send(SendMode::Interrupt) {
                        tr("Ctrl+X ask architect now (may stop job)   Enter or Ctrl+E queue")
                    } else {
                        tr("Delegated project   Enter or Ctrl+E queues a new turn after review")
                    }
                } else if app.supports_send(SendMode::Interrupt)
                    && app.supports_send(SendMode::Queue)
                {
                    tr("Running project   Ctrl+X interrupt and send   Ctrl+E queue next turn")
                } else if app.supports_send(SendMode::Interrupt) {
                    tr("Running project   Ctrl+X interrupt and send")
                } else if app.supports_send(SendMode::Queue) {
                    tr("Ctrl+E queue next turn   This worker lacks native interrupt support")
                } else {
                    tr("This daemon does not offer additional send modes")
                };
                lines.insert(5, modes.into());
                lines.insert(
                    6,
                    tr("Send only in INSERT with text and no selection. Otherwise ignored.").into(),
                );
            }
        }
        (tr(app.overlay.as_str()), middle.inner(Margin::new(3, 1)))
    };
    clear_overlay(f, r);
    f.render_widget(
        Paragraph::new(lines)
            .block(panel(label, true))
            .wrap(Wrap { trim: false }),
        r,
    );
}
/// What the daemon offers for the selected conversation in Subjects.
fn subject_keys(app: &App) -> String {
    let keys: Vec<_> = [
        (app.supports_configure(), tr("c conversation settings")),
        (
            app.offers_create(),
            tr("n new conversation in the same directory"),
        ),
        (app.supports_archive(), tr("a archive or restore")),
        (app.supports_archive(), tr("z fold Archived")),
        (app.supports_delete(), tr("d delete conversation")),
    ]
    .into_iter()
    .filter_map(|(offered, key)| offered.then_some(key))
    .collect();
    if keys.is_empty() {
        String::new()
    } else {
        format!("{}   {}", tr("Subjects"), keys.join("   "))
    }
}
pub fn render(f: &mut Frame, app: &App) {
    render_frame(f, app);
}

/// The foreground reader's text rows, including the panel's side borders,
/// and the first visual row it actually painted.
pub struct ReaderViewport {
    pub subject: String,
    pub area: Rect,
    pub top: usize,
}

/// What the terminal needs besides the cells of a frame.
pub struct Drawn {
    /// Set while the foreground reader has focus and nothing covers it.
    pub reader: Option<ReaderViewport>,
    /// Where typed text goes. Set only in INSERT while nothing covers the
    /// draft. The terminal shows its own cursor there and hides it otherwise.
    pub caret: Option<Position>,
}

pub fn render_frame(f: &mut Frame, app: &App) -> Drawn {
    let now = if app.selecting() {
        app.frame_ms.get().unwrap_or_else(crate::transcript::now_ms)
    } else {
        crate::transcript::now_ms()
    };
    app.frame_ms.set(Some(now));
    crate::transcript::at_time(now, || draw_frame(f, app))
}

fn draw_frame(f: &mut Frame, app: &App) -> Drawn {
    app.viewed.borrow_mut().clear();
    app.begin_frame();
    let area = f.area();
    let pinned = &app.tabs[app.tab];
    let [top, middle, input, status] = Layout::vertical([
        Constraint::Length(1),
        Constraint::Min(2),
        Constraint::Length(pinned.text.lines().len().clamp(1, 8) as u16 + 2),
        Constraint::Length(1),
    ])
    .areas(area);
    let (needs, unread) = app.counts(None);
    header(
        f,
        app,
        top,
        [
            needs,
            unread,
            app.subject_ids().filter(|id| app.running(id)).count(),
        ],
    );
    let base = app.preview.is_none();
    let compact = middle.width < 100;
    let right = if app.feed {
        (middle.width / 3).clamp(16, 36)
    } else {
        0
    };
    let left = if app.tree_open && !compact { 32 } else { 0 };
    let [side, center, feed] = Layout::horizontal([
        Constraint::Length(left),
        Constraint::Min(1),
        Constraint::Length(right),
    ])
    .areas(middle);
    let mut viewport = reader(f, app, pinned, center, base && app.focus == Focus::Read);
    if app.feed {
        activity::render(f, app, feed, base && app.focus == Focus::Feed)
    }
    if left > 0 || (app.tree_open && app.focus == Focus::Tree) {
        let rect = if left > 0 {
            side
        } else {
            Rect::new(middle.x, middle.y, middle.width.min(34), middle.height)
        };
        tree(f, app, rect, base && app.focus == Focus::Tree)
    }
    let mut caret = editor(f, app, pinned, input, base);
    if let Some(d) = &app.preview {
        (viewport, caret) = preview(f, app, d, area);
    }
    let reading = app.focus == Focus::Read;
    let reader = app.draft().reader.borrow();
    let (mode, badge) = if app.inserting() {
        (tr("INSERT"), OK)
    } else if reading && reader.mode() != "NORMAL" {
        (tr(reader.mode()), VISUAL)
    } else {
        (tr("NORMAL"), ACCENT)
    };
    let pending = app.pending_keys();
    let focus = match app.focus {
        Focus::Read => tr("Reader"),
        Focus::Input => tr("Draft"),
        Focus::Tree => tr("Subjects"),
        Focus::Feed => tr("Activity"),
    };
    let left = Line::from(vec![
        format!(" {mode} ").fg(DARK).bg(badge).bold(),
        format!("{pending} ").fg(ACCENT),
        format!("{focus}  ").fg(FG),
        if app.online {
            "● ".fg(OK)
        } else {
            tr("Offline ").fg(DANGER)
        },
        app.draft()
            .save_error
            .as_ref()
            .unwrap_or(&app.info)
            .clone()
            .fg(FG),
    ]);
    // Hints take only the cells the status segment leaves, plus one gap.
    let used = u16::try_from(left.width() + 1)
        .unwrap_or(u16::MAX)
        .min(status.width);
    let hint = hints::fit(&hints::hints(app), usize::from(status.width - used));
    f.render_widget(left, status);
    if !hint.is_empty() {
        let [_, right] =
            Layout::horizontal([Constraint::Length(used), Constraint::Min(0)]).areas(status);
        f.render_widget(Line::from(hint.fg(MUTED)).right_aligned(), right);
    }
    menus(f, app, middle);
    app.live.settle(f.buffer_mut());
    let uncovered = app.overlay.is_empty()
        && app.shortcuts.is_none()
        && app.prompt.is_none()
        && app.recovery.is_none();
    Drawn {
        reader: (reading && uncovered && !viewport.0.is_empty()).then(|| ReaderViewport {
            subject: app.current().to_owned(),
            area: viewport.0,
            top: viewport.1,
        }),
        caret: caret.filter(|_| uncovered),
    }
}
