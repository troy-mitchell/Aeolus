//! An item opened from the inbox is read once the user has seen it.
use super::*;
use std::time::Instant;

fn long(name: &str) -> String {
    format!("{name}  \n{}", "line  \n".repeat(112))
}

/// Replies longer than the screen, which coverage alone cannot read here.
fn visit_app() -> App {
    app(json!({
        "subjects":[{"id":"s","title":"Project"}],
        "entries":[
            {"id":"before","subject":"s","role":"Architect","text":long("Before")},
            {"id":"old","subject":"s","role":"Architect","text":long("First")},
            {"id":"new","subject":"s","role":"Architect","text":long("Later")}
        ],
        "inbox":[
            {"id":"old","subject":"s","kind":"unread","text":"First"},
            {"id":"new","subject":"s","kind":"unread","text":"Later"}
        ]
    }))
}

/// Open the `n`th row of the inbox.
fn visit(a: &mut App, n: usize) {
    keys(a, " n");
    keys(a, &"j".repeat(n));
    press(a, Enter);
}

/// A draw numbered `frame` reached the terminal, as the main loop reports it.
fn drawn(a: &mut App, frame: u64) -> String {
    let text = screen(a, 80);
    a.drawn(frame);
    text
}

/// A pane check of frame `seq` comes back while `frame` is the newest draw.
fn check(a: &mut App, now: Instant, seq: u64, frame: u64, visible: bool) -> Option<String> {
    a.pane_seen(now, seq, frame, visible);
    a.take_read().map(|(path, _)| path)
}

#[test]
fn a_visit_survives_redraws_snapshots_and_a_stale_hidden_check() {
    let mut a = visit_app();
    visit(&mut a, 0);
    assert_eq!(a.current(), "s");
    let now = Instant::now();
    assert!(drawn(&mut a, 1).contains("First"));
    assert!(check(&mut a, now, 0, 1, true).is_none());
    // The working sign moves and a snapshot arrives before the check returns.
    drawn(&mut a, 1);
    a.update_snapshot(a.data.clone());
    drawn(&mut a, 2);
    assert!(check(&mut a, now, 1, 2, false).is_none());
    assert!(a.has_reads());
    drawn(&mut a, 3);
    assert_eq!(check(&mut a, now, 1, 3, true).unwrap(), "inbox/old/read");
    assert!(check(&mut a, now, 3, 3, true).is_none());
    assert!(!a.has_reads());
}

#[test]
fn a_long_reply_needs_the_visit_and_leaving_or_another_item_ends_it() {
    let mut a = visit_app();
    let now = Instant::now();
    a.open("s".into());
    for frame in 1..4 {
        drawn(&mut a, frame);
        assert!(check(&mut a, now, frame, frame, true).is_none());
    }
    visit(&mut a, 0);
    drawn(&mut a, 4);
    a.open("main".into());
    drawn(&mut a, 5);
    assert!(check(&mut a, now, 4, 5, true).is_none());
    a.open("s".into());
    drawn(&mut a, 6);
    assert!(check(&mut a, now, 6, 6, true).is_none());
    assert!(!a.has_reads());
    visit(&mut a, 0);
    drawn(&mut a, 7);
    visit(&mut a, 1);
    assert!(drawn(&mut a, 8).contains("Later"));
    assert_eq!(check(&mut a, now, 7, 8, true), None);
    assert_eq!(check(&mut a, now, 8, 8, true).unwrap(), "inbox/new/read");
    assert!(check(&mut a, now, 8, 8, true).is_none());
}

#[test]
fn a_blurred_hidden_or_offline_view_postpones_the_visit() {
    let mut a = visit_app();
    let now = Instant::now();
    visit(&mut a, 0);
    a.set_blurred(true);
    drawn(&mut a, 1);
    assert!(check(&mut a, now, 1, 1, true).is_none());
    a.set_blurred(false);
    drawn(&mut a, 2);
    assert!(check(&mut a, now, 2, 2, false).is_none());
    a.disconnected();
    drawn(&mut a, 3);
    assert!(check(&mut a, now, 3, 3, true).is_none());
    a.online = true;
    drawn(&mut a, 4);
    assert_eq!(check(&mut a, now, 4, 4, true).unwrap(), "inbox/old/read");
}

#[test]
fn a_visit_waits_for_its_entry_and_scrolls_to_it_once() {
    let mut a = visit_app();
    let now = Instant::now();
    let entry = a.data["entries"][1].clone();
    a.data["entries"].as_array_mut().unwrap().remove(1);
    visit(&mut a, 0);
    drawn(&mut a, 1);
    assert!(check(&mut a, now, 1, 1, true).is_none());
    let mut next = a.data.clone();
    next["entries"].as_array_mut().unwrap().insert(1, entry);
    a.update_snapshot(next);
    let view = drawn(&mut a, 2);
    assert!(view.contains("First") && !view.contains("Before"), "{view}");
    // The user scrolls away before the check returns.
    keys(&mut a, "gg");
    a.update_snapshot(a.data.clone());
    assert!(drawn(&mut a, 3).contains("Before"));
    assert!(drawn(&mut a, 4).contains("Before"));
    // The check of the frame that showed it still counts.
    assert!(check(&mut a, now, 3, 4, true).is_none());
    assert_eq!(check(&mut a, now, 2, 4, true).unwrap(), "inbox/old/read");
}

#[test]
fn a_failed_visit_is_sent_again_a_few_times_and_a_refusal_never() {
    let mut a = visit_app();
    let now = Instant::now();
    let at = |ms| now + Duration::from_millis(ms);
    visit(&mut a, 0);
    drawn(&mut a, 1);
    let path = check(&mut a, now, 1, 1, true).unwrap();
    let mut failed = now;
    for wait in [1000, 2000, 4000] {
        a.read_failed(&path, false, failed);
        drawn(&mut a, 1);
        assert!(a.has_reads());
        let due = failed + Duration::from_millis(wait);
        assert!(check(&mut a, due - Duration::from_millis(1), 1, 1, true).is_none());
        assert_eq!(check(&mut a, due, 1, 1, true), Some(path.clone()));
        failed = due;
    }
    a.read_failed(&path, false, failed);
    drawn(&mut a, 1);
    assert!(check(&mut a, at(60000), 1, 1, true).is_none());
    assert!(!a.has_reads());

    let mut a = visit_app();
    visit(&mut a, 0);
    drawn(&mut a, 1);
    let path = check(&mut a, now, 1, 1, true).unwrap();
    a.read_failed(&path, true, now);
    drawn(&mut a, 1);
    assert!(check(&mut a, at(60000), 1, 1, true).is_none());
}

#[test]
fn opening_a_decision_never_reads_it() {
    for (kind, resolve) in [
        ("question", false),
        ("confirmation", false),
        ("review", true),
        ("unread", true),
    ] {
        let mut a = visit_app();
        let now = Instant::now();
        a.data["inbox"].as_array_mut().unwrap().truncate(1);
        a.data["inbox"][0]["kind"] = json!(kind);
        a.data["inbox"][0]["requiresResolution"] = json!(resolve);
        if kind != "unread" && kind != "review" {
            a.data["inbox"][0]["questionId"] = json!("q");
        }
        visit(&mut a, 0);
        assert_eq!(a.current(), "s");
        drawn(&mut a, 1);
        assert!(check(&mut a, now, 1, 1, true).is_none(), "{kind}");
        a.overlay.clear();
        a.prompt = None;
        drawn(&mut a, 2);
        assert!(check(&mut a, now, 2, 2, true).is_none(), "{kind}");
    }
    // A report that needs no resolution is read by opening it.
    let mut a = visit_app();
    a.data["inbox"][0]["kind"] = json!("review");
    visit(&mut a, 0);
    drawn(&mut a, 1);
    assert_eq!(
        check(&mut a, Instant::now(), 1, 1, true).unwrap(),
        "inbox/old/read"
    );
}

#[test]
fn console_replies_of_every_plain_exchange_kind_are_covered() {
    for (kind, read) in [
        ("direct", true),
        ("managed", true),
        ("clarify", true),
        ("ask", false),
        ("choose", false),
    ] {
        let mut a = app(json!({
            "exchanges":[{"id":"x","kind":kind,"text":"Ask","status":"done","answer":"Reply"}],
            "entries":[{"id":"u","subject":"main","run":"x","role":"Console","text":"Reply"}],
            "inbox":[{"id":"u","source":"x","subject":"main","kind":"unread"}]
        }));
        screen(&a, 100);
        dwell(&mut a);
        assert_eq!(a.take_read().is_some(), read, "{kind}");
    }
}
