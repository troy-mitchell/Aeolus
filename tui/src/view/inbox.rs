use super::{App, clear_overlay, panel};
use crate::archive::{choice as spoken_choice, deletes, spoken};
use crate::i18n::tr;
use crate::shell::items;
use crate::theme::*;
use ratatui::{prelude::*, widgets::Paragraph};

pub(super) fn draw(f: &mut Frame, app: &App, middle: Rect) {
    let rect = middle.centered(Constraint::Max(92), Constraint::Max(30));
    let mut label = if app.list.ignored {
        tr("Ignored").to_owned()
    } else {
        tr("Inbox").to_owned()
    };
    if let Some(subject) = &app.list.filter {
        label.push_str(&format!(
            " · {}",
            crate::transcript::sanitize(app.title(subject))
        ));
    }
    if !app.list.ignored
        && app.supports_disposition()
        && rect.width >= 58
        && app.list.filter.is_none()
    {
        label.push_str(tr(" · Mark read: R subject · A all"));
    }
    let hint = if app.list.ignored {
        tr(" i restore · g Inbox · Enter open · Esc close ")
    } else if app.supports_disposition() {
        tr(" Ctrl+J/K group · j/k select · Enter open · i ignore · g Ignored · Esc close ")
    } else {
        tr(" Ctrl+J/K group · j/k select · Enter open · Esc close ")
    };
    // Stopping applies only to the selected running conversation.
    let stop = match &app.list.running {
        Some(id) if app.pending_stop.as_ref().is_some_and(|p| p.subject == *id) => {
            Some(tr("x again to stop · Esc cancel"))
        }
        Some(id) if !app.list.ignored && app.can_stop(id) => Some(tr("x stop")),
        _ => None,
    };
    let hint = match stop {
        Some(stop) => format!(" {stop} ·{hint}"),
        None => hint.to_owned(),
    };
    let block = panel(&label, true).title_bottom(Line::from(hint).fg(if app.list.ignored {
        WARN
    } else {
        MUTED
    }));
    let inner = block.inner(rect);
    clear_overlay(f, rect);
    f.render_widget(block, rect);
    let rows = app.inbox_rows();
    let selected = app.inbox_index(&rows);
    let split = rows.partition_point(|i| App::needs(i));
    let running = app.running_rows();
    let active = app.inbox_group();
    if app.list.ignored {
        messages(f, app, inner, &rows, selected, tr("No ignored reminders"));
        return;
    }
    // Give empty groups a single line and share spare height among groups
    // with more rows. Very short panes show just the selected group.
    let counts = [split, rows.len() - split, running.len()];
    let compact = inner.height < 12;
    let mut heights = [3u16; 3];
    if compact {
        heights = [0; 3];
        heights[active] = inner.height;
    } else {
        let mut left = inner.height - 9;
        while left > 0 {
            let mut changed = false;
            for i in [active, (active + 1) % 3, (active + 2) % 3] {
                if left > 0 && usize::from(heights[i] - 2) < counts[i] * 2 {
                    heights[i] += 1;
                    left -= 1;
                    changed = true;
                }
            }
            if !changed {
                heights[active] += left;
                break;
            }
        }
    }
    let mut y = inner.y;
    for (group, name) in [tr("Needs you"), tr("Unread"), tr("Running")]
        .iter()
        .enumerate()
    {
        let area = Rect::new(inner.x, y, inner.width, heights[group]);
        y += area.height;
        if area.is_empty() {
            continue;
        }
        let frame = panel(&format!("{name} {}", counts[group]), group == active);
        let body = frame.inner(area);
        f.render_widget(frame, area);
        match group {
            0 => messages(
                f,
                app,
                body,
                &rows[..split],
                selected.filter(|n| *n < split),
                tr("No pending items"),
            ),
            1 => messages(
                f,
                app,
                body,
                &rows[split..],
                selected.and_then(|n| n.checked_sub(split)),
                tr("No unread replies"),
            ),
            _ => {
                let at = running
                    .iter()
                    .position(|id| app.list.running.as_deref() == Some(*id));
                let visible = usize::from(body.height).max(1);
                let first = (at.unwrap_or(0) + 1).saturating_sub(visible);
                let mut lines = vec![];
                for (index, id) in running.iter().enumerate().skip(first).take(visible) {
                    let run = app.active(id);
                    let wait = run.and_then(|r| {
                        crate::transcript::wait_status(r, crate::transcript::now_ms())
                    });
                    let state = run.map(crate::transcript::state).unwrap_or(tr("Running"));
                    let quiet = if run.and_then(crate::transcript::quiet_review).is_some() {
                        format!("{} · ", tr("Quiet"))
                    } else {
                        String::new()
                    };
                    let line = Line::from(vec![
                        format!(" {quiet}{} · ", wait.as_deref().unwrap_or(state)).fg(WARN),
                        crate::transcript::sanitize(app.title(id)).bold(),
                    ]);
                    lines.push(if at == Some(index) {
                        line.bg(SELECT)
                    } else {
                        line
                    });
                }
                if lines.is_empty() {
                    lines.push(tr(" No active work").fg(MUTED).into());
                }
                f.render_widget(Paragraph::new(lines), body);
            }
        }
    }
}

/// One unit is enough to tell old from new.
pub(super) fn age(seconds: u64) -> String {
    match seconds {
        0..60 => format!("{seconds}s"),
        60..3600 => format!("{}m", seconds / 60),
        3600..86400 => format!("{}h", seconds / 3600),
        _ => format!("{}d", seconds / 86400),
    }
}

fn messages(
    f: &mut Frame,
    app: &App,
    inner: Rect,
    rows: &[&serde_json::Value],
    selected: Option<usize>,
    empty: &str,
) {
    let visible = (usize::from(inner.height) / 2).max(1);
    let first = (selected.unwrap_or_default() + 1).saturating_sub(visible);
    let mut lines = vec![];
    let now = crate::transcript::now_ms();
    for (i, item) in rows.iter().enumerate().skip(first).take(visible) {
        let needs = App::needs(item);
        let (label, color) = match item["kind"].as_str() {
            Some("question") => (tr("Question"), WARN),
            Some("confirmation") => (tr("Confirm"), DANGER),
            Some("review") => (tr("Review"), if needs { DANGER } else { MUTED }),
            _ => (tr("Unread"), ACCENT),
        };
        let age = age(now.saturating_sub(item["at"].as_u64().unwrap_or(now)) / 1000);
        let title =
            crate::transcript::sanitize(app.title(item["subject"].as_str().unwrap_or_default()));
        let text = spoken(item["text"].as_str().unwrap_or_default());
        let text = crate::transcript::sanitize(&crate::markdown::summary(&text));
        let heading = Line::from(vec![
            format!(" {label:<8} ").fg(color),
            format!("{age:>4} · ").fg(MUTED),
            title.bold(),
        ]);
        let detail = Line::from(format!("   {text}").fg(MUTED));
        if selected == Some(i) {
            lines.extend([heading.bg(SELECT), detail.bg(SELECT)]);
        } else {
            lines.extend([heading, detail]);
        }
    }
    if lines.is_empty() {
        lines.push(format!(" {empty}").fg(MUTED).into());
    }
    f.render_widget(Paragraph::new(lines), inner);
}

pub(super) fn prompt(f: &mut Frame, app: &App, middle: Rect) {
    let p = app.prompt.as_ref().unwrap();
    let rect = middle.centered(Constraint::Max(86), Constraint::Max(28));
    let confirm = p.item["kind"] == "confirmation";
    let title = match p.discussion {
        Some("clarify") => tr("Clarify · decision stays open"),
        Some("supplement") => tr("Supplement · decision stays open"),
        _ if confirm => tr("Confirm"),
        _ => tr("Question"),
    };
    let block = panel(title, true);
    let inner = block.inner(rect);
    clear_overlay(f, rect);
    f.render_widget(block, rect);
    p.seen.set(false);
    if !p.current(app) {
        f.render_widget(tr("Question changed. Esc to close.").fg(WARN), inner);
        return;
    }
    let width = usize::from(inner.width.max(1));
    let question = items(&app.data["entries"])
        .iter()
        .find(|e| e["id"] == p.item["id"] && e["subject"] == p.item["subject"])
        .and_then(|e| e["text"].as_str())
        .filter(|text| !text.trim().is_empty());
    if confirm && question.is_none() {
        f.render_widget(
            tr("Full confirmation unavailable. Esc to close.").fg(WARN),
            inner,
        );
        return;
    }
    let question = question
        .or_else(|| p.item["text"].as_str())
        .unwrap_or_default();
    let wrap = |text: &str| crate::markdown::wrap_plain_limited(text, width, usize::MAX);
    let lines = wrap(&spoken(question));
    let mut labels = vec![];
    let mut selected = 0;
    for (i, choice) in p.choices().iter().enumerate() {
        let mark = if p.multiple() {
            if p.checked.contains(&i) {
                "[x] "
            } else {
                "[ ] "
            }
        } else if p.chosen && p.selected == i {
            "> "
        } else {
            "  "
        };
        if p.selected == i {
            selected = labels.len()
        }
        let choice = spoken_choice(question, choice.as_str().unwrap_or_default());
        for s in wrap(&format!("{mark}{choice}")) {
            labels.push(Line::from(
                if i == p.selected && (p.chosen || p.multiple()) {
                    s.bg(SELECT).bold()
                } else {
                    s.fg(FG)
                },
            ));
        }
    }
    let mut hints = vec![];
    if confirm {
        hints.push(if p.discussion.is_some() {
            tr("Y send")
        } else {
            tr("Y approve")
        });
    }
    if !labels.is_empty() {
        hints.push(if p.multiple() {
            tr("j/k select")
        } else {
            tr("j/k select · Space choose")
        });
        if p.multiple() {
            hints.push(tr("Space toggle"));
        }
        hints.push(tr("Enter send"));
    }
    if p.item["replyOptions"] == true {
        hints.push(tr("? clarify · + supplement"));
    }
    if p.can_type() {
        hints.push(tr("i type"));
    }
    if p.item["subject"] == "main" || p.inbox_answer() {
        hints.push(tr("N decline"));
    }
    hints.push(tr("Esc close"));
    let help_text = wrap(&hints.join(" · "));
    let footer = if p.error.is_empty() {
        help_text.clone()
    } else {
        wrap(&p.error)
    };
    let options = (labels.len() as u16).min(inner.height / 2);
    let [body, list, help] = Layout::vertical([
        Constraint::Min(1),
        Constraint::Length(options),
        Constraint::Length((help_text.len().max(footer.len()) as u16).min(3)),
    ])
    .areas(inner);
    let end = lines.len().saturating_sub(body.height as usize);
    let top = p.scroll.min(end);
    p.page.set(body.height.saturating_sub(1).max(1) as usize);
    p.end.set(end);
    p.seen.set(top == end && !body.is_empty());
    let text: Vec<_> = lines
        .into_iter()
        .skip(top)
        .take(body.height.into())
        .map(Line::from)
        .collect();
    f.render_widget(Paragraph::new(text), body);
    let start = selected.min(labels.len().saturating_sub(list.height.into()));
    f.render_widget(
        Paragraph::new(labels.into_iter().skip(start).collect::<Vec<_>>()),
        list,
    );
    let color = if !p.error.is_empty() {
        WARN
    } else if confirm && deletes(question) {
        DANGER
    } else {
        ACCENT
    };
    f.render_widget(Paragraph::new(footer.join("\n")).fg(color), help);
    if end > 0 {
        f.render_widget(
            Line::from(format!(
                " PgUp/PgDn {}/{} ",
                top + body.height as usize,
                end + body.height as usize
            ))
            .right_aligned()
            .fg(WARN),
            Rect::new(rect.x, rect.bottom().saturating_sub(1), rect.width, 1),
        );
    }
}
