//! `/` in Subjects and Activity.
use super::projects::{grouped, list, next_seq};
use super::*;

fn write(a: &mut App, text: &str) {
    for c in text.chars() {
        press(a, Char(c));
    }
}

fn find(a: &mut App, text: &str) {
    press(a, Char('/'));
    write(a, text);
}

fn selected(a: &App) -> String {
    a.selected_row().unwrap()
}

#[test]
fn subjects_are_found_by_title_and_folder() {
    for (text, found) in [
        ("GUIDE", vec!["docs"]),
        // The folder of a project stands for all of its conversations.
        ("parser", vec!["parser", "lexer", "quiet"]),
        ("the parser", vec!["parser"]),
        (" site ", vec!["docs"]),
        ("general", vec!["notes"]),
        ("mine", vec!["mine"]),
        (
            "e",
            vec!["parser", "lexer", "quiet", "docs", "notes", "mine"],
        ),
        // No row shows a parent folder. A slash asks for the whole path.
        ("work", vec![]),
        ("work/s", vec!["docs"]),
        ("/data", vec![]),
    ] {
        let mut a = list(grouped());
        find(&mut a, text);
        assert_eq!(a.tree(), found, "{text}");
        assert_eq!(a.selected_row().as_deref(), found.first().copied());
        let shown = rows(&a, 120);
        assert_eq!(shown.contains("No matches"), found.is_empty(), "{shown}");
        assert!(shown.contains(text.trim()), "{shown}");
    }
}

#[test]
fn a_search_takes_every_letter_and_esc_shows_all_again() {
    let mut a = list(grouped());
    let all = a.tree();
    find(&mut a, "");
    assert!(rows(&a, 120).contains("/ Search conversations"));
    assert_eq!(a.tree(), all);
    // These keys act on the row or leave the panel outside of the line.
    write(&mut a, "q n/xdamz");
    assert!(a.tree_open && a.overlay.is_empty() && a.shortcuts.is_none());
    assert_eq!((a.tree().len(), a.take_archive().is_none()), (0, true));
    assert!(bottom(&a, 120).trim_end().ends_with("Esc show all"));
    for key in [Up, Down, Enter, Enter, Char('m'), Char('d')] {
        press(&mut a, key);
        assert!(a.overlay.is_empty() && a.preview.is_none());
    }
    press(&mut a, Esc);
    assert_eq!((a.tree(), a.focus), (all.clone(), Focus::Tree));
    assert!(!rows(&a, 120).contains("│ /"));

    // The arrows choose while typing. Enter leaves the matches in the list,
    // whose keys act on the selected one.
    find(&mut a, "parser");
    a.paste("\n");
    press(&mut a, Down);
    assert!(
        bottom(&a, 120)
            .trim_end()
            .ends_with("Enter done · Esc show all · ↑/↓ select")
    );
    press(&mut a, Enter);
    assert_eq!((selected(&a).as_str(), a.tree().len()), ("lexer", 3));
    press(&mut a, Char('j'));
    press(&mut a, Char('j'));
    assert_eq!(selected(&a), "quiet");
    press(&mut a, Char('z'));
    assert!(a.folds.is_empty(), "nothing is folded behind the matches");
    press(&mut a, Char('r'));
    assert_eq!(a.overlay, "Rename");
    press(&mut a, Esc);
    // A preview returns to the matches, and a second search goes on.
    press(&mut a, Enter);
    assert_eq!((a.current(), a.focus), ("quiet", Focus::Read));
    press(&mut a, Esc);
    assert_eq!((a.focus, a.tree().len()), (Focus::Tree, 3));
    find(&mut a, "x");
    assert!(a.tree().is_empty());
    press(&mut a, Backspace);
    assert_eq!(a.tree().len(), 3);
    // So does a visit of the draft.
    ctrl(&mut a, 'j');
    assert_eq!((a.focus, a.tree().len()), (Focus::Input, 3));
    ctrl(&mut a, 'k');
    press(&mut a, Down);
    assert_eq!((a.focus, selected(&a).as_str()), (Focus::Tree, "lexer"));
    // Esc keeps the row that was found, and only the next one leaves.
    press(&mut a, Esc);
    assert_eq!((a.tree(), selected(&a).as_str()), (all.clone(), "lexer"));
    press(&mut a, Esc);
    assert_eq!(a.focus, Focus::Read);
    // A closed panel opens with all rows, and a line without text goes away.
    for close in ["q", " e"] {
        tree_focus(&mut a);
        find(&mut a, "site");
        press(&mut a, Enter);
        write(&mut a, close);
        assert!(!a.tree_open);
        assert_eq!(a.tree(), all);
    }
    tree_focus(&mut a);
    press(&mut a, Char('/'));
    ctrl(&mut a, 'l');
    assert!(!rows(&a, 120).contains("Search conversations"));
}

#[test]
fn a_search_looks_into_folded_groups() {
    let mut a = list(grouped());
    select_subject(&mut a, "docs");
    press(&mut a, Char('z'));
    assert!(!a.tree().contains(&"docs".into()));
    find(&mut a, "guide");
    let shown = rows(&a, 120);
    assert!(shown.contains("▾ site 1") && shown.contains("Write the guide"));
    assert!(!shown.contains("parser") && !shown.contains("Archived"));
    // The row is folded away again, so its project stands for it.
    press(&mut a, Esc);
    assert_eq!(selected(&a), "project:/work/site");
    assert!(!a.tree().contains(&"docs".into()));

    find(&mut a, "mine");
    press(&mut a, Enter);
    let shown = rows(&a, 160);
    assert!(shown.contains("▾ Archived 1"), "{shown}");
    assert!(shown.contains("a restore") && !shown.contains("z fold"));
    press(&mut a, Char('a'));
    let (_, path, _) = a.take_archive().unwrap();
    assert_eq!(path, "subjects/mine/restore");
    press(&mut a, Esc);
    assert_eq!(selected(&a), "archived");
    assert!(!a.archive.open);
}

#[test]
fn a_match_that_leaves_never_gives_its_key_to_the_next_one() {
    let mut a = list(grouped());
    find(&mut a, "the");
    press(&mut a, Enter);
    assert_eq!(a.tree(), ["parser", "lexer", "docs"]);
    press(&mut a, Down);
    let mut next = next_seq(&a);
    next["subjects"][3]["title"] = json!("Faster");
    a.update_snapshot(next);
    assert_eq!((a.tree().len(), selected(&a).as_str()), (2, "docs"));
    press(&mut a, Char('a'));
    assert!(a.take_archive().is_none());
    assert_eq!(a.info, "Subject changed. Select the item again.");
    // Another new conversation can go to every project.
    press(&mut a, Char('N'));
    assert_eq!(a.place_choices().len(), 3);
}

fn activity() -> App {
    let mut a = app(json!({
        "subjects":[
            {"id":"p","title":"Fix the parser","adapter":"codex"},
            {"id":"d","title":"Write the guide","adapter":"claude"}],
        "inputs":[{"id":"r3","run":"r3","subject":"p","text":"Compare both grammars"}],
        "runs":[
            {"id":"r1","subject":"p","status":"failed","started":1,"ended":10,"text":"Add a test"},
            {"id":"r2","subject":"d","status":"delegated","started":2,"ended":20,"text":"Draft it","child":"c"},
            {"id":"c","subject":"d","parent":"r2","status":"running","executor":"swift","started":3},
            {"id":"r3","subject":"p","status":"completed","started":4,"ended":30,"text":"internal"}]
    }));
    press(&mut a, Char(' '));
    press(&mut a, Char('f'));
    assert_eq!(a.focus, Focus::Feed);
    a
}

fn runs(a: &App) -> Vec<&str> {
    a.activity_rows().iter().map(|row| row.id).collect()
}

#[test]
fn activity_is_found_by_conversation_request_state_and_agent() {
    for (text, found) in [
        ("", vec!["r3", "r2", "r1"]),
        ("PARSER", vec!["r3", "r1"]),
        ("grammars", vec!["r3"]),
        ("a test", vec!["r1"]),
        ("failed", vec!["r1"]),
        ("running", vec!["r2"]),
        ("codex", vec!["r3", "r1"]),
        ("swift", vec!["r2"]),
        ("nothing", vec![]),
    ] {
        let mut a = activity();
        find(&mut a, text);
        assert_eq!(runs(&a), found, "{text}");
        assert_eq!(a.feed_target.as_deref(), found.first().copied());
        let shown = rows(&a, 120);
        assert_eq!(shown.contains("No matches"), found.is_empty(), "{shown}");
    }
}

#[test]
fn a_search_in_activity_opens_its_match_and_ends_with_the_panel() {
    let mut a = activity();
    assert!(bottom(&a, 120).contains("j/k select · Enter open · / search"));
    find(&mut a, "");
    assert!(rows(&a, 120).contains("/ Search activity"));
    write(&mut a, "parser");
    press(&mut a, Down);
    assert_eq!(a.feed_target.as_deref(), Some("r1"));
    press(&mut a, Enter);
    press(&mut a, Enter);
    assert_eq!((a.current(), a.focus), ("p", Focus::Read));
    press(&mut a, Esc);
    assert_eq!((a.focus, runs(&a).len()), (Focus::Feed, 2));
    press(&mut a, Char('k'));
    press(&mut a, Char('j'));
    press(&mut a, Esc);
    assert_eq!((a.focus, runs(&a).len()), (Focus::Feed, 3));
    assert_eq!(a.feed_target.as_deref(), Some("r1"));
    // Each panel has its own text.
    find(&mut a, "guide");
    press(&mut a, Enter);
    write(&mut a, " e");
    assert_eq!((a.tree().len(), runs(&a).len()), (2, 1));
    write(&mut a, " f f");
    assert_eq!((a.focus, runs(&a).len()), (Focus::Feed, 3));
    // Inside a conversation the title is the one of all rows.
    a.open("p".into());
    press(&mut a, Char('p'));
    ctrl(&mut a, 'l');
    find(&mut a, "parser");
    assert!(runs(&a).is_empty());
    press(&mut a, Esc);
    assert_eq!(runs(&a), ["r3", "r1"]);
}

#[test]
fn the_caret_stands_in_the_line_of_the_focused_panel() {
    let mut a = activity();
    find(&mut a, "é日");
    let (b, caret) = caret_frame(&a, 120, 30);
    let (x, y) = caret.unwrap();
    assert_eq!(
        (b[(x - 3, y)].symbol(), b[(x - 2, y)].symbol()),
        ("é", "日")
    );
    press(&mut a, Enter);
    assert_eq!(caret_frame(&a, 120, 30).1, None);

    let mut a = list(grouped());
    find(&mut a, "ab");
    for (width, height) in [(120, 30), (60, 20)] {
        let (b, caret) = caret_frame(&a, width, height);
        let (x, y) = caret.unwrap();
        assert_eq!((b[(x - 1, y)].symbol(), y), ("b", 2));
    }
    // The selected row stays in sight below the line, in any window.
    let mut data = grouped();
    let many = (0..60)
        .map(|i| json!({"id":format!("m{i}"),"title":format!("Item {i:02}"),"cwd":"/work/many"}));
    data["subjects"] = many.collect();
    let mut a = list(data);
    find(&mut a, "item");
    for _ in 0..60 {
        press(&mut a, Down);
    }
    assert_eq!(selected(&a), "m59");
    let shown = rows(&a, 120);
    assert!(
        shown.contains("/ item") && shown.contains("Item 59"),
        "{shown}"
    );
    for (width, height) in [(1, 1), (8, 4), (20, 6), (40, 3)] {
        caret_frame(&a, width, height);
    }
}
