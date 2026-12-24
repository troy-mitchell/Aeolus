//! The archived conversations below the other groups in Subjects, and the
//! panel of one. `client/archive.js` lists the same facts in the same order.
use super::{App, clear_overlay, hints, inbox::age, panel, tail_cells};
use crate::archive::days;
use crate::i18n::tr;
use crate::markdown::wrap_plain_limited;
use crate::shell::{ARCHIVED, items};
use crate::theme::*;
use crate::transcript::{now_ms, sanitize, utc_time};
use ratatui::{prelude::*, widgets::Paragraph};
use serde_json::Value;

const DAY: u64 = 24 * 60 * 60 * 1000;

fn since(at: u64) -> String {
    age(now_ms().saturating_sub(at) / 1000)
}

/// The unread results that wait in an archived conversation.
fn unread(s: &Value) -> Option<u64> {
    s["unread"].as_u64().filter(|n| *n > 0)
}

/// Add the heading and, while it is unfolded, two lines for each
/// conversation. `index` counts the rows above. Returns the last line of the
/// selected row.
pub(super) fn rows(
    app: &App,
    width: usize,
    mut index: usize,
    lines: &mut Vec<Line<'static>>,
) -> Option<usize> {
    let count = app.archived().count();
    if count == 0 {
        return None;
    }
    let mut selected = None;
    let fold = if app.archive.open { "▾" } else { "▸" };
    let mut heading = Line::from(format!(" {fold} {} {count}", tr("Archived")).fg(MUTED));
    if index == app.selected {
        selected = Some(lines.len());
        heading = heading.bg(SELECT).bold();
    }
    lines.push(heading);
    for s in app.archived().filter(|_| app.archive.open) {
        index += 1;
        let title = wrap_plain_limited(
            &sanitize(s["title"].as_str().unwrap_or_default()),
            width.saturating_sub(4).max(1),
            1,
        )
        .pop()
        .unwrap_or_default();
        let mut facts = vec![];
        if let Some(at) = s["lastActivity"].as_u64().filter(|at| *at > 0) {
            facts.push(since(at));
        }
        if let Some(n) = unread(s) {
            facts.push(format!("{n} {}", tr("unread")));
        }
        let facts = format!("   {} · ", facts.join(" · "));
        let cwd = sanitize(s["cwd"].as_str().unwrap_or_default());
        let place = tail_cells(&cwd, width.saturating_sub(Line::from(&*facts).width() + 1));
        let mut title = Line::from(format!("   {title}").fg(FG));
        if index == app.selected {
            selected = Some(lines.len() + 1);
            title = title.bg(SELECT).bold();
        }
        lines.push(title);
        lines.push(format!("{facts}{place}").fg(MUTED).into());
    }
    selected
}

/// Why and when, or nothing for one that was hidden before the archive.
fn reason(s: &Value) -> Option<String> {
    let at = s["at"].as_u64()?;
    match s["reason"].as_str()? {
        "age" => Some(days(
            at.saturating_sub(s["lastActivity"].as_u64()?) / DAY,
            "Archived after {days} day without activity",
            "Archived after {days} days without activity",
        )),
        "user" => Some(format!("{} · {}", tr("Archived by you"), utc_time(at))),
        _ => None,
    }
}

fn content(app: &App, width: usize) -> Vec<Line<'static>> {
    let Some(d) = &app.archive.dialog else {
        return vec![];
    };
    let archived = app.archived_subject(&d.subject);
    let subject = archived.or_else(|| {
        items(&app.data["subjects"])
            .iter()
            .find(|s| s["id"] == d.subject)
    });
    let mut lines: Vec<Line> = vec![];
    let mut add = |text: &str, color: Color, bold: bool| {
        for part in wrap_plain_limited(&sanitize(text), width.max(1), usize::MAX) {
            let line = Line::from(part.fg(color));
            lines.push(if bold { line.bold() } else { line });
        }
    };
    add(app.title(&d.subject), FG, true);
    add(
        subject.and_then(|s| s["cwd"].as_str()).unwrap_or_default(),
        MUTED,
        false,
    );
    add(" ", FG, false);
    if let Some(note) = &d.note {
        add(note, WARN, false);
    }
    let Some(s) = archived else {
        return lines;
    };
    if d.note.is_some() {
        add(" ", FG, false);
    }
    if let Some(at) = s["lastActivity"].as_u64().filter(|at| *at > 0) {
        add(
            &format!(
                "{} · {} · {} {}",
                tr("Last activity"),
                utc_time(at),
                since(at),
                tr("ago")
            ),
            FG,
            false,
        );
    }
    if let Some(text) = reason(s) {
        add(&text, FG, false);
    }
    if let Some(n) = unread(s) {
        add(&format!("{} · {n}", tr("Unread results")), FG, false);
    }
    add(" ", FG, false);
    add(
        tr("Its messages are kept. Restore the conversation to read them."),
        MUTED,
        false,
    );
    lines
}

pub(super) fn draw(f: &mut Frame, app: &App, middle: Rect) {
    let Some(d) = &app.archive.dialog else {
        return;
    };
    let width = middle.width.min(78);
    let lines = content(app, usize::from(width.saturating_sub(4)));
    let rows = u16::try_from(lines.len() + 2).unwrap_or(u16::MAX);
    let rect = middle.centered(Constraint::Length(width), Constraint::Max(rows));
    let mut keys = vec![];
    if app.archive.restoring(&d.subject) {
        keys.push(tr("Restoring…"));
    } else if !d.refused {
        keys.push(tr("a restore and open"));
        if app.supports_delete() {
            keys.push(tr("d delete"));
        }
    }
    keys.push(tr("Esc close"));
    let hint = hints::fit(&keys, usize::from(width.saturating_sub(4)));
    let title = if d.refused {
        tr("Not archived")
    } else {
        tr("Archived conversation")
    };
    let block =
        panel(title, true).title_bottom(Line::from(format!(" {hint} ").fg(MUTED)).right_aligned());
    let inner = block.inner(rect).inner(Margin::new(1, 0));
    clear_overlay(f, rect);
    f.render_widget(block, rect);
    f.render_widget(Paragraph::new(lines), inner);
}

/// Whether the row is in this group, its heading or a conversation.
pub(super) fn owns(app: &App, id: &str) -> bool {
    id == ARCHIVED || app.archived_subject(id).is_some()
}
