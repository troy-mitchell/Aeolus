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
use unicode_width::UnicodeWidthStr;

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

/// The row under a subject: its run state, then the delegation tag in the
/// longest form that fits. At narrow widths the state is shortened or
/// dropped before the tag.
pub(super) fn tree_state(
    state: Option<(String, Color)>,
    tags: &[&str],
    width: usize,
) -> Option<Line<'static>> {
    const INDENT: &str = "   ";
    const GAP: &str = " · ";
    // The state keeps a few cells or makes room for the tag.
    const STATE: usize = 6;
    let room = width.saturating_sub(INDENT.width());
    let mut spans = vec![Span::raw(INDENT)];
    let Some(last) = tags.last() else {
        let (state, color) = state?;
        spans.push(state.fg(color));
        return Some(Line::from(spans));
    };
    let tag = tags
        .iter()
        .find(|t| t.width() <= room)
        .map_or_else(|| head_cells(last, room), |t| (*t).to_owned());
    let rest = room.saturating_sub(tag.width() + GAP.width());
    if let Some((state, color)) = state.filter(|(s, _)| rest >= STATE.min(s.width())) {
        spans.push(head_cells(&state, rest).fg(color));
        spans.push(GAP.fg(MUTED));
    }
    spans.push(tag.fg(WARN));
    Some(Line::from(spans))
}

#[test]
fn the_tag_takes_the_longest_form_that_fits_and_the_state_yields_first() {
    let text = |state: Option<&str>, width| {
        tree_state(
            state.map(|s| (s.to_owned(), MUTED)),
            &[
                "Delegation off · jobs finishing",
                "Delegation off · finishing",
            ],
            width,
        )
        .unwrap()
        .to_string()
    };
    assert_eq!(text(None, 40), "   Delegation off · jobs finishing");
    assert_eq!(text(None, 30), "   Delegation off · finishing");
    assert_eq!(text(None, 12), "   Delegati…");
    assert_eq!(
        text(Some("Waiting for quota"), 60),
        "   Waiting for quota · Delegation off · jobs finishing"
    );
    assert_eq!(
        text(Some("Waiting for quota"), 44),
        "   Waitin… · Delegation off · jobs finishing"
    );
    assert_eq!(
        text(Some("Waiting for quota"), 34),
        "   Delegation off · jobs finishing"
    );
    assert_eq!(tree_state(None, &[], 30), None);
}
