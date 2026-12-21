//! The conversation settings overlay and the delegation tag in the
//! Subjects panel. Values come from the snapshot and the overlay state.
use super::{App, clear_overlay, head_cells, panel};
use crate::i18n::tr;
use crate::shell::Delegation;
use crate::theme::*;
use ratatui::{
    prelude::*,
    widgets::{Paragraph, Wrap},
};

pub(super) fn draw(f: &mut Frame, app: &App, middle: Rect) {
    let Some(s) = &app.settings else {
        return;
    };
    let rect = middle.centered(Constraint::Max(72), Constraint::Max(11));
    let enabled = app.settings_enabled(s);
    let hint = if enabled {
        tr(" Space toggle · Esc close ")
    } else {
        tr(" Esc close ")
    };
    let block = panel(tr(crate::shell::SETTINGS), true)
        .title_bottom(Line::from(hint.fg(MUTED)).right_aligned());
    let inner = block.inner(rect);
    clear_overlay(f, rect);
    f.render_widget(block, rect);
    let off = app.settings_off(s);
    let (value, color) = if s.saving.is_some() {
        (tr("Saving…"), WARN)
    } else if off {
        (tr("Off"), WARN)
    } else if app.delegation(&s.subject) == Delegation::Unavailable {
        (tr("Not configured"), MUTED)
    } else {
        (tr("On"), OK)
    };
    let title = crate::transcript::sanitize(app.title(&s.subject));
    let mut lines = vec![
        Line::from(head_cells(&title, usize::from(inner.width.saturating_sub(1))).bold()),
        Line::default(),
        Line::from(vec![
            format!("{}   ", tr("Delegation")).fg(FG),
            value.fg(color).bold(),
            Span::raw(" "),
            delegation_mark(app, &s.subject),
        ]),
        Line::from(app.delegation_effect(&s.subject, off).fg(MUTED)),
    ];
    if let Some(e) = &s.error {
        lines.push(Line::default());
        lines.push(Line::from(e.clone().fg(DANGER)));
    }
    f.render_widget(
        Paragraph::new(lines).wrap(Wrap { trim: false }),
        inner.inner(Margin::new(1, 0)),
    );
}

/// Use the title's first padding cell, leaving the state row and
/// notification counters independent of the delegation preference.
pub(super) fn delegation_mark(app: &App, id: &str) -> Span<'static> {
    if !app.delegation_off(id) {
        Span::raw(" ")
    } else if app.delegated_in_flight(id) {
        "◒".fg(WARN).bold()
    } else {
        "−".fg(WARN).bold()
    }
}
