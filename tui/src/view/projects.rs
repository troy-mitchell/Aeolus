//! The Subjects panel: what waits in total, the conversations of each
//! project in two lines, and the archive below them.
use super::{App, archive, clear_overlay, inbox::age, panel, search_line, settings};
use crate::archive::spoken;
use crate::i18n::tr;
use crate::markdown::summary;
use crate::shell::{Focus, Heading, last_message};
use crate::theme::*;
use crate::transcript::{doing, fit_spans, now_ms, sanitize, state};
use ratatui::{prelude::*, widgets::Paragraph};
use serde_json::Value;

/// The rows below a heading start under its name.
const INDENT: &str = "   ";

fn cells(spans: &[Span]) -> usize {
    spans.iter().map(Span::width).sum()
}

/// A line with something at each end. The left end gives way, so the two
/// never overlap, whatever the width of the glyphs.
pub(super) fn ends(
    left: Vec<Span<'static>>,
    right: Vec<Span<'static>>,
    width: usize,
) -> Line<'static> {
    let right = fit_spans(right, width);
    let taken = cells(&right);
    let mut spans = fit_spans(left, width.saturating_sub(taken + usize::from(taken > 0)));
    let gap = width.saturating_sub(cells(&spans) + taken);
    spans.push(" ".repeat(gap).into());
    spans.extend(right);
    spans.into()
}

/// What waits for the user, is unread or runs, in this order.
fn marks(needs: usize, unread: usize, running: bool) -> Vec<Span<'static>> {
    let shown = [
        (needs > 0).then(|| format!("? {needs}").fg(DANGER)),
        (unread > 0).then(|| format!("{unread} {}", tr("unread")).fg(ACCENT)),
        running.then(|| "●".fg(WARN)),
    ];
    let mut spans = vec![];
    for mark in shown.into_iter().flatten() {
        if !spans.is_empty() {
            spans.push(" ".into());
        }
        spans.push(mark);
    }
    spans
}

/// The totals of the header above the projects, without zeros. The short form
/// is the one of a narrow header.
fn totals(app: &App, width: usize) -> Option<Line<'static>> {
    let [needs, unread, running] = app.totals();
    let long = [
        (needs, DANGER, format!(" {} {needs} ", tr("Needs you"))),
        (unread, ACCENT, format!(" {} {unread} ", tr("Unread"))),
        (running, WARN, format!(" {} {running} ", tr("Running"))),
    ];
    let short = [
        (needs, DANGER, format!(" ?{needs} ")),
        (unread, ACCENT, format!(" {unread} {} ", tr("unread"))),
        (running, WARN, format!(" ▶{running} ")),
    ];
    [long, short]
        .map(|row| {
            let shown = row.into_iter().filter(|(n, ..)| *n > 0);
            shown
                .map(|(_, color, text)| text.fg(color))
                .collect::<Vec<_>>()
        })
        .into_iter()
        .find(|spans| cells(spans) <= width)
        .filter(|spans| !spans.is_empty())
        .map(Line::from)
}

/// Why a conversation waits or what it does, else what its last turn said.
fn note(app: &App, id: &str, subject: &Value) -> Option<Span<'static>> {
    // The words of a message, as the inbox shows them.
    let words = |text: &Value| {
        let text = sanitize(&summary(&spoken(text.as_str().unwrap_or_default())));
        (!text.is_empty()).then_some(text)
    };
    let notices = app.tree_notices(id);
    let question = notices.iter().find(|item| App::needs(item));
    if let Some(text) = question.and_then(|item| words(&item["text"])) {
        return Some(text.fg(FG));
    }
    let Some(run) = app.active(id) else {
        return words(&subject["last"]["text"]).map(|text| text.fg(MUTED));
    };
    Some(if app.running(id) {
        doing(run).fg(MUTED)
    } else if run["status"] == "uncertain" {
        state(run).fg(DANGER)
    } else {
        state(run).fg(MUTED)
    })
}

/// Minutes, hours or days. The panel does not count seconds.
fn since(subject: &Value) -> Option<Span<'static>> {
    let at = Some(last_message(subject)).filter(|at| *at > 0)?;
    let seconds = now_ms().saturating_sub(at) / 1000;
    let text = if seconds < 60 {
        "<1m".into()
    } else {
        age(seconds)
    };
    Some(text.fg(MUTED))
}

/// One conversation. `twin` marks a title that its project has twice.
fn conversation(
    app: &App,
    (id, subject, twin): (&str, &Value, bool),
    indent: &'static str,
    width: usize,
) -> Vec<Line<'static>> {
    let (needs, unread) = app.counts(Some(id));
    let mut right = marks(needs, unread, app.running(id));
    if right.is_empty() {
        right.extend(since(subject));
    }
    if twin {
        // The end of the title gives way first, not what tells them apart.
        let short: String = id.chars().take(8).collect();
        right.insert(0, format!("{short} ").fg(MUTED));
    }
    let title = sanitize(app.title(id)).fg(FG);
    let mut lines = vec![ends(vec![indent.into(), title], right, width)];
    let mut left = vec![indent.into()];
    left.extend(note(app, id, subject));
    let label = settings::delegation_label(app, id);
    if left.len() > 1 || label.is_some() {
        lines.push(ends(left, label.into_iter().collect(), width));
    }
    lines
}

/// A folded heading says what is hidden below it.
fn heading(app: &App, heading: &Heading, subjects: &[&Value], width: usize) -> Line<'static> {
    let folded = app.folded(heading);
    let mut right = vec![];
    if folded {
        let ids = || subjects.iter().filter_map(|s| s["id"].as_str());
        let (needs, unread) = ids()
            .map(|id| app.counts(Some(id)))
            .fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
        right = marks(needs, unread, ids().any(|id| app.running(id)));
    }
    // A long name gives way to its count.
    let count = format!(" {}", subjects.len());
    let taken = cells(&right) + usize::from(!right.is_empty()) + count.len();
    let fold = if folded { "▸" } else { "▾" };
    let name = format!(" {fold} {}", sanitize(&heading.name)).fg(ACCENT);
    let mut left = fit_spans(vec![name], width.saturating_sub(taken));
    left.push(count.fg(MUTED));
    ends(left, right, width)
}

/// Returns the place of the typed text while the search takes the keys.
pub(super) fn draw(f: &mut Frame, app: &App, rect: Rect, active: bool) -> Option<Position> {
    let width = usize::from(rect.width.saturating_sub(2));
    let selected = app.selected_row();
    let mut lines: Vec<Line> = totals(app, width).into_iter().collect();
    let mut bottom = 0;
    let mut add = |id: &str, mut rows: Vec<Line<'static>>| {
        if selected.as_deref() == Some(id) {
            bottom = lines.len() + rows.len() - 1;
            rows[0] = std::mem::take(&mut rows[0]).bg(SELECT).bold();
        }
        lines.append(&mut rows);
    };
    if app.console_waits() {
        let row = ("main", &Value::Null, false);
        add("main", conversation(app, row, " ", width));
    }
    for project in app.shown_projects() {
        let subjects = &project.subjects;
        let mut indent = " ";
        if let Some(h) = &project.heading {
            add(&h.id, vec![heading(app, h, subjects, width)]);
            if app.folded(h) {
                continue;
            }
            indent = INDENT;
        }
        for s in subjects {
            let id = s["id"].as_str().unwrap_or_default();
            let twin = subjects.iter().filter(|o| o["title"] == s["title"]).count() > 1;
            add(id, conversation(app, (id, s, twin), indent, width));
        }
    }
    for (id, rows) in archive::rows(app, width) {
        add(&id, rows);
    }
    if selected.is_none() && app.searching(Focus::Tree) {
        lines.push(tr(" No matches").fg(MUTED).into());
    }
    clear_overlay(f, rect);
    let block = panel(tr("Subjects"), active);
    let inner = block.inner(rect);
    f.render_widget(block, rect);
    let (list, caret) = search_line(f, app, Focus::Tree, inner, tr("Search conversations"));
    let scroll = (bottom + 1).saturating_sub(usize::from(list.height));
    f.render_widget(
        Paragraph::new(lines).scroll((u16::try_from(scroll).unwrap_or(u16::MAX), 0)),
        list,
    );
    caret
}
