//! `m` in Subjects: the actions of the selected row.
use super::projects::{grouped, list, next_seq};
use super::*;

/// Select a row and open its menu.
fn menu(data: Value, row: &str) -> App {
    let mut a = list(data);
    a.archive.open = true;
    select_subject(&mut a, row);
    press(&mut a, Char('m'));
    assert_eq!(a.overlay, "Menu");
    a
}

fn entries(a: &App) -> Vec<String> {
    let entries = a.menu_entries().0.into_iter();
    entries.map(|e| format!("{} {}", e.label, e.hint)).collect()
}

/// Move to an entry with j and choose it with Enter.
fn choose(a: &mut App, label: &str) {
    let labels = entries(a);
    let at = labels.iter().position(|e| e.starts_with(label)).unwrap();
    for _ in 0..at {
        press(a, Char('j'));
    }
    assert_eq!(a.menu_entries().1, at);
    press(a, Enter);
}

#[test]
fn a_menu_lists_what_the_row_can_do_now() {
    let mut data = grouped();
    data["inbox"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"m","subject":"main","kind":"unread","text":"Ready"}));
    let conversation = |middle: &[&str], switch: &str| {
        let mut all = vec![
            "Open Enter".to_owned(),
            "Rename r".into(),
            format!("Delegation on/off {switch}"),
            "Conversation settings c".into(),
        ];
        all.extend(middle.iter().map(|s| (*s).to_owned()));
        all.extend([
            "New conversation in this project n".into(),
            "Archive a".into(),
            "Delete d".into(),
        ]);
        all
    };
    // A question is no unread message, and only running work can stop.
    for (row, expected) in [
        ("parser", conversation(&[], "On")),
        ("docs", conversation(&["Mark as read i"], "On")),
        ("lexer", conversation(&["Stop x"], "Off")),
        ("notes", conversation(&[], "On")),
    ] {
        assert_eq!(entries(&menu(data.clone(), row)), expected, "{row}");
    }
    let named = |row: &str| {
        let a = menu(data.clone(), row);
        (a.menu_title(), entries(&a).join(", "))
    };
    let both = |a: &str, b: &str| (a.to_owned(), b.to_owned());
    assert_eq!(
        named("mine"),
        both("Mine", "Open Enter, Restore a, Delete d")
    );
    assert_eq!(named("main"), both("Console", "Open Enter, Mark as read i"));
    assert_eq!(
        named("project:/work/parser"),
        both("parser", "New conversation here n, Fold z")
    );
    assert_eq!(
        named("project:general"),
        both("General", "New conversation here n, Fold z")
    );
    assert_eq!(named("archived"), both("Archived", "Fold z"));

    // Without assignments there is nothing to turn on.
    data["delegationAvailable"] = json!(false);
    let without = entries(&menu(data.clone(), "parser"));
    assert!(!without.iter().any(|e| e.starts_with("Delegation")));
    assert!(without.contains(&"Conversation settings c".into()));
    let off = entries(&menu(data.clone(), "lexer"));
    assert!(off.contains(&"Delegation on/off Off".into()), "{off:?}");
    // An older daemon offers less.
    data["features"] = json!({});
    data.as_object_mut().unwrap().remove("profiles");
    assert_eq!(
        entries(&menu(data.clone(), "lexer")),
        ["Open Enter", "Stop x"]
    );
    assert_eq!(entries(&menu(data, "docs")), ["Open Enter"]);
}

#[test]
fn an_entry_acts_like_its_key() {
    // Chosen with the arrows, with its key in the menu and without the menu.
    for way in 0..3 {
        let run = |row: &str, label: &str, key: KeyCode| {
            let mut a = menu(grouped(), row);
            match way {
                0 => choose(&mut a, label),
                1 => {
                    press(&mut a, key);
                }
                _ => {
                    press(&mut a, Esc);
                    assert_eq!((a.overlay.as_str(), a.focus), ("", Focus::Tree));
                    press(&mut a, key);
                }
            }
            assert!(a.menu.is_none());
            a
        };
        assert_eq!(run("quiet", "Open", Enter).current(), "quiet");
        let a = run("quiet", "Rename", Char('r'));
        assert_eq!(a.rename.as_ref().unwrap().subject, "quiet");
        let a = run("quiet", "Conversation settings", Char('c'));
        assert_eq!(a.settings.as_ref().unwrap().subject, "quiet");
        assert!(a.settings.as_ref().unwrap().saving.is_none());
        let mut a = run("docs", "Mark as read", Char('i'));
        assert!(a.take_disposition().unwrap().0.contains("inbox/u/"));
        // Stopping and deleting still ask.
        let a = run("lexer", "Stop", Char('x'));
        assert!(a.pending_stop.is_some());
        assert_eq!(a.info, "Press x again to stop Speed up the lexer");
        let mut a = run("quiet", "Delete", Char('d'));
        assert_eq!(a.overlay, "Delete conversation");
        assert_eq!(a.take_deletion().unwrap().1, "subjects/quiet/deletion");
        let mut a = run("quiet", "Archive", Char('a'));
        assert_eq!(a.take_archive().unwrap().1, "subjects/quiet/archive");
        let mut a = run("mine", "Restore", Char('a'));
        assert_eq!(a.take_archive().unwrap().1, "subjects/mine/restore");
        assert_eq!(run("mine", "Open", Enter).overlay, crate::shell::ARCHIVE);
        let a = run("notes", "New conversation", Char('n'));
        assert_eq!(creating(&a), Some(json!({"general":true})));
        let a = run("project:/work/site", "New conversation", Char('n'));
        assert_eq!(creating(&a), Some(json!({"cwd":"/work/site"})));
        let a = run("project:/work/site", "Fold", Char('z'));
        assert!(!a.tree().contains(&"docs".into()));
    }
}

#[test]
fn the_switch_in_the_menu_sends_one_change_and_shows_it() {
    if let Some(requests) = loopback("menu::the_switch_in_the_menu_sends_one_change_and_shows_it") {
        assert_eq!(requests.len(), 1, "{requests:?}");
        assert_eq!(requests[0].0, "subjects/lexer/configure");
        assert_eq!(requests[0].1["delegation"], "inherit");
        return;
    }
    let mut a = menu(grouped(), "lexer");
    choose(&mut a, "Delegation on/off");
    let s = a.settings.as_ref().unwrap();
    assert_eq!((s.subject.as_str(), s.saving), ("lexer", Some("inherit")));
    assert!(rows(&a, 120).contains("Saving…"));
}

#[test]
fn a_menu_belongs_to_its_row() {
    let mut a = menu(grouped(), "lexer");
    // Another project moves up and an entry comes, but the row is the same.
    let mut next = next_seq(&a);
    next["subjects"][1]["last"]["at"] = json!(crate::transcript::now_ms());
    a.update_snapshot(next);
    assert_eq!(a.overlay, "Menu");
    press(&mut a, Char('j'));
    press(&mut a, Down);
    press(&mut a, Down);
    press(&mut a, Down);
    assert_eq!(a.menu_entries().0[a.menu_entries().1].label, "Stop");
    // The turn ends. What moved up is not chosen.
    let mut next = next_seq(&a);
    next["runs"][0]["status"] = json!("completed");
    a.update_snapshot(next);
    let (shown, at) = a.menu_entries();
    assert_eq!((shown[at].label, a.overlay.as_str()), ("Open", "Menu"));
    // Unknown keys and keys of other rows leave it open.
    for key in [Char('x'), Char('i'), Char('z'), Char('N'), Tab, Left] {
        press(&mut a, key);
        assert_eq!(a.overlay, "Menu", "{key:?}");
    }
    ctrl(&mut a, 'd');
    a.paste("d");
    assert!(a.overlay == "Menu" && a.take_deletion().is_none());
    // The conversation goes. Its neighbour gets no action.
    let mut next = next_seq(&a);
    next["subjects"].as_array_mut().unwrap().remove(3);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.menu.is_none());
    assert_eq!(a.info, "Subject changed. Select the item again.");
    // A row that has just moved up needs a choice first.
    select_subject(&mut a, "quiet");
    let mut next = next_seq(&a);
    next["subjects"].as_array_mut().unwrap().remove(2);
    a.update_snapshot(next);
    assert!(!a.tree().contains(&"quiet".into()));
    press(&mut a, Char('m'));
    assert!(a.overlay.is_empty() && a.menu.is_none());
    press(&mut a, Char('m'));
    assert_eq!(a.overlay, "Menu");
}

#[test]
fn the_menu_fits_and_marks_the_deletion() {
    let long = "重写解析器并补充所有边界情况的测试".repeat(2);
    let mut data = grouped();
    data["subjects"][3]["title"] = json!(long);
    for language in [None, Some("zh-CN")] {
        for (width, height) in [(40, 24), (80, 24), (140, 40), (60, 13)] {
            crate::i18n::select(language);
            let mut a = menu(data.clone(), "lexer");
            press(&mut a, Down);
            for _ in 0..12 {
                press(&mut a, Down);
            }
            let mut t = Terminal::new(TestBackend::new(width, height)).unwrap();
            t.draw(|f| view::render(f, &a)).unwrap();
            crate::i18n::select(None);
            let b = t.backend().buffer();
            // The last entry is selected and red, also where the menu scrolls.
            let reds: Vec<_> = (0..height)
                .filter(|y| {
                    let start = (width - width.min(44)) / 2 + 2;
                    let cell = &b[(start, *y)];
                    cell.fg == crate::theme::DANGER && cell.bg == crate::theme::SELECT
                })
                .collect();
            assert_eq!(reds.len(), 1, "{language:?} {width}");
            let edge = (width - width.min(44)) / 2;
            for x in [edge, edge + width.min(44) - 1] {
                assert_eq!(b[(x, reds[0])].symbol(), "│", "{language:?} {width}");
            }
            assert_eq!(b[(edge + width.min(44) - 3, reds[0])].symbol(), "d");
        }
    }
}

#[test]
fn space_offers_the_new_keys_in_subjects_only() {
    let mut a = list(grouped());
    select_subject(&mut a, "quiet");
    for language in [None, Some("zh-CN")] {
        crate::i18n::select(language);
        press(&mut a, Char(' '));
        let shown = rows(&a, 80);
        press(&mut a, Esc);
        crate::i18n::select(None);
        let shown = shown.replace(' ', "");
        let labels = if language.is_some() {
            ["│m菜单", "│r重命名", "│N新建会话"]
        } else {
            ["│mMenu", "│rRename", "│NNewconversation"]
        };
        for label in labels {
            assert!(shown.contains(label), "{label}\n{shown}");
        }
    }
    let space = |a: &mut App, key: KeyEvent| {
        press(a, Char(' '));
        a.key(key);
    };
    let plain = |c| KeyEvent::new(Char(c), KeyModifiers::NONE);
    space(&mut a, plain('m'));
    assert_eq!(a.overlay, "Menu");
    press(&mut a, Esc);
    space(&mut a, plain('r'));
    assert_eq!(a.overlay, "Rename");
    press(&mut a, Esc);
    // Terminals report the capital with and without Shift.
    for shift in [KeyModifiers::NONE, KeyModifiers::SHIFT] {
        space(&mut a, KeyEvent::new(Char('N'), shift));
        assert_eq!(a.overlay, "New conversation");
        press(&mut a, Esc);
    }
    // A heading has no name to change.
    select_subject(&mut a, "project:/work/parser");
    space(&mut a, plain('r'));
    assert!(a.overlay.is_empty() && a.shortcuts.is_some());
    press(&mut a, Esc);
    ctrl(&mut a, 'l');
    assert_eq!(a.focus, Focus::Read);
    press(&mut a, Char(' '));
    let shown = rows(&a, 80);
    assert!(!shown.contains(" m   Menu") && !shown.contains(" r   Rename"));
    for key in ['m', 'r', 'N'] {
        a.key(plain(key));
        assert!(a.overlay.is_empty() && a.shortcuts.is_some(), "{key}");
    }
    press(&mut a, Esc);
    // An interrupted run keeps its key.
    let mut data = grouped();
    data["runs"] = json!([{"id":"r","subject":"quiet","status":"uncertain","issue":"worker_lost","attempt":"a"}]);
    let mut a = list(data);
    a.open("quiet".into());
    press(&mut a, Char('p'));
    tree_focus(&mut a);
    press(&mut a, Char(' '));
    let shown = rows(&a, 80);
    assert!(shown.contains("Review interrupted run") && !shown.contains(" r   Rename"));
    press(&mut a, Char('r'));
    assert_eq!(a.overlay, "Review interrupted run");
}

#[test]
fn the_new_keys_lead_the_hints_that_fit() {
    let mut a = list(grouped());
    select_subject(&mut a, "quiet");
    let hints = "Enter open · m menu · / search · r rename · c settings · n new here · N new elsewhere · a archive";
    assert!(bottom(&a, 120).trim_end().ends_with(hints));
    assert!(
        bottom(&a, 80)
            .trim_end()
            .ends_with("Enter open · m menu · / search · r rename · c settings")
    );
    select_subject(&mut a, "project:/work/parser");
    let hints = "Enter fold/expand · m menu · / search · n new here · N new elsewhere · q close · Space menu";
    assert!(bottom(&a, 120).trim_end().ends_with(hints));
}
