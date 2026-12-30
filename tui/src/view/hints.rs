//! The context hint bar. One provider lists the keys that work in the
//! focused pane right now, highest priority first; the status row drops
//! hints from the end until the rest fit.
use crate::i18n::tr;
use crate::shell::{App, Focus, is_heading, items};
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
        focus if app.typing_search(focus) => {
            let rows = match focus {
                Focus::Tree => app.selected_row().is_some(),
                _ => !app.activity_rows().is_empty(),
            };
            vec![
                (app.searching(focus), tr("Enter done")),
                (true, tr("Esc show all")),
                (rows, tr("↑/↓ select")),
            ]
        }
        Focus::Tree => {
            let selected = app.selected_row();
            let stop = selected.as_deref().is_some_and(|s| app.can_stop(s));
            let notices = selected
                .as_deref()
                .is_some_and(|s| !app.tree_notices(s).is_empty());
            let heading = selected.as_deref().is_some_and(is_heading);
            let archived = selected
                .as_deref()
                .is_some_and(|s| app.archived_subject(s).is_some());
            let row = selected.is_some() && !heading && !archived;
            let subject = row && selected.as_deref() != Some("main");
            let searching = app.searching(Focus::Tree);
            vec![
                (armed, tr("x again to stop · Esc cancel")),
                (row, tr("Enter open")),
                (archived, tr("Enter details")),
                (archived, tr("a restore")),
                (heading, tr("Enter fold/expand")),
                (archived && !searching, tr("z fold")),
                (stop && !armed, tr("x stop")),
                (selected.is_some(), tr("m menu")),
                (true, tr("/ search")),
                (searching, tr("Esc show all")),
                (app.supports_disposition() && notices, tr("i ignore")),
                (app.can_rename(), tr("r rename")),
                (subject && app.supports_configure(), tr("c settings")),
                (app.new_here_target().is_some(), tr("n new here")),
                (app.offers_create(), tr("N new elsewhere")),
                (subject && app.supports_archive(), tr("a archive")),
                (
                    (subject || archived) && app.supports_delete(),
                    tr("d delete"),
                ),
                (true, tr("q close")),
                (true, tr("Space menu")),
            ]
        }
        Focus::Feed => {
            let rows = !app.activity_rows().is_empty();
            vec![
                (rows, tr("j/k select")),
                (rows, tr("Enter open")),
                (true, tr("/ search")),
                (app.searching(Focus::Feed), tr("Esc show all")),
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
