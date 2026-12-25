//! The context hint bar. One provider lists the keys that work in the
//! focused pane right now, highest priority first; the status row drops
//! hints from the end until the rest fit.
use super::archive::owns;
use crate::i18n::tr;
use crate::shell::{ARCHIVED, App, Focus, items};
use unicode_width::UnicodeWidthStr;

const SEPARATOR: &str = " · ";

/// Translated hints for the current focus and state, highest priority first.
/// Modal overlays, prompts and the shortcut menu own their own hint lines.
pub(crate) fn hints(app: &App) -> Vec<&'static str> {
    if !app.overlay.is_empty()
        || app.prompt.is_some()
        || app.recovery.is_some()
        || app.shortcuts.is_some()
    {
        return vec![];
    }
    let id = app.current();
    let console = id == "main";
    let preview = app.preview.is_some();
    let online = app.online;
    let armed = app.pending_stop.is_some();
    let ending = app.end_armed();
    let end = (ending, tr("Ctrl+X again to end · Esc cancel"));
    let release = app.can_release() && !ending;
    let blank = app.draft().is_blank();
    // Each row is (shown in this state, hint). Add a hint with one row.
    let rows: Vec<(bool, &'static str)> = match app.focus {
        Focus::Tree => {
            let selected = app.tree().get(app.selected).cloned();
            let stop = selected.as_deref().is_some_and(|s| app.can_stop(s));
            let notices = selected
                .as_deref()
                .is_some_and(|s| !app.tree_notices(s).is_empty());
            let archived = selected.as_deref().is_some_and(|s| owns(app, s));
            let row = selected.as_deref().is_some_and(|s| s != ARCHIVED);
            let subject = row && !archived && selected.as_deref() != Some("main");
            vec![
                (armed, tr("x again to stop · Esc cancel")),
                (selected.is_some() && !archived, tr("Enter open")),
                (archived && row, tr("Enter details")),
                (archived && row, tr("a restore")),
                (archived && !row, tr("Enter fold/expand")),
                (archived && row, tr("z fold")),
                (stop && !armed, tr("x stop")),
                (app.supports_disposition() && notices, tr("i ignore")),
                (subject && app.supports_configure(), tr("c settings")),
                (app.new_here_dir().is_some(), tr("n new here")),
                (subject && app.supports_archive(), tr("a archive")),
                (
                    (subject || archived && row) && app.supports_delete(),
                    tr("d delete"),
                ),
                (true, tr("q close")),
                (true, tr("Space menu")),
            ]
        }
        Focus::Feed => {
            let rows = !crate::feed::rows(&app.data, &app.tabs[app.tab].id).is_empty();
            vec![
                (rows, tr("j/k select")),
                (rows, tr("Enter open")),
                (true, tr("Space menu")),
            ]
        }
        Focus::Input if app.insert_mode => {
            vec![
                end,
                (!ending, tr("Esc normal")),
                (true, tr("Alt+Enter newline")),
            ]
        }
        Focus::Input => {
            let stop = app.ctrl_x_stops() && app.can_stop(id);
            vec![
                end,
                (release, tr("Ctrl+X end turn & send held")),
                (stop && !release && !ending, tr("Ctrl+X stop")),
                (true, tr("i insert")),
                (online && !blank, tr("Enter send")),
                (preview, tr("p pin")),
                (preview, tr("Esc close")),
                (true, tr("Space menu")),
            ]
        }
        Focus::Read if app.selecting() => vec![(true, tr("y copy")), (true, tr("Esc cancel"))],
        Focus::Read if console => {
            let card = matches!(
                app.draft().reader.borrow().message(),
                Some(crate::transcript::Message::Card(_) | crate::transcript::Message::Preview(_))
            );
            let opens = card
                || matches!(app.draft().reader.borrow().message(), Some(crate::transcript::Message::Entry(i) | crate::transcript::Message::Excerpt(i))
                    if app.data["entries"][i]["subject"] != "main")
                || items(&app.data["exchanges"])
                    .iter()
                    .any(|x| x["subject"].is_string());
            vec![
                (true, tr("i insert")),
                (opens, tr("Enter open")),
                (app.data["timeline"].is_array(), tr("z fold/expand")),
                (true, tr("Space menu")),
                (true, tr("q quit")),
            ]
        }
        Focus::Read => vec![
            end,
            (app.can_stop(id), tr("X stop")),
            (release, tr("Ctrl+X end turn & send held")),
            (true, tr("i insert")),
            (true, tr("Enter details")),
            (preview, tr("p pin")),
            (preview, tr("Esc close")),
            (online, tr("R rotate")),
            (true, tr("Space menu")),
        ],
    };
    rows.into_iter()
        .filter_map(|(shown, hint)| shown.then_some(hint))
        .collect()
}

/// Join the longest priority prefix whose width fits in `cells`.
pub(crate) fn fit(hints: &[&str], cells: usize) -> String {
    let mut line = String::new();
    for hint in hints {
        let next = if line.is_empty() {
            (*hint).to_owned()
        } else {
            format!("{line}{SEPARATOR}{hint}")
        };
        if next.width() > cells {
            break;
        }
        line = next;
    }
    line
}
