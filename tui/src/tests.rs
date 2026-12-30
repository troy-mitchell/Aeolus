use crate::{
    shell::{App, Focus, Step},
    view,
};
use ratatui::{
    Terminal,
    backend::TestBackend,
    crossterm::event::{
        KeyCode::{self, *},
        KeyEvent, KeyEventKind, KeyModifiers,
    },
    prelude::{Buffer, Color, Line, Modifier},
};
use serde_json::{Value, json};
use std::time::Duration;

mod menu;
mod places;
mod projects;
mod rename;
mod search;
mod visit;

fn app(data: Value) -> App {
    let mut app = App {
        data,
        online: true,
        ..Default::default()
    };
    app.open("main".into());
    app
}
fn screen(app: &App, width: u16) -> String {
    let mut t = Terminal::new(TestBackend::new(width, 40)).unwrap();
    t.draw(|f| {
        view::render(f, app);
    })
    .unwrap();
    t.backend()
        .buffer()
        .content
        .iter()
        .map(|c| c.symbol())
        .collect::<String>()
        .replace(' ', "")
}
fn ctrl(a: &mut App, c: char) {
    assert!(!a.key(KeyEvent::new(Char(c), KeyModifiers::CONTROL)));
}
fn press(a: &mut App, k: KeyCode) {
    assert!(!a.key(KeyEvent::new(k, KeyModifiers::NONE)));
}
#[test]
fn main_preserves_input_order_and_event_position() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Project","cwd":"/hidden","adapter":"private"}],
        "exchanges":[{"id":"a","text":"promptA","status":"running"},{"id":"b","text":"promptB","status":"done","subject":"s"}],
        "entries":[
            {"subject":"main","run":"a","role":"You","text":"promptA"},
            {"subject":"main","run":"r","role":"Project","text":"result"},
            {"subject":"main","run":"b","role":"You","text":"promptB"},
            {"subject":"main","run":"b","role":"Console","text":"answerB"}
        ]
    }));
    let s = screen(&a, 120);
    assert!(!s.contains("/hidden") && !s.contains("private"));
    assert!(s.contains("Console·Working") && s.contains("answerB"));
    assert_eq!(s.matches("promptA").count(), 1);
    a.paste(" continue\n follow-up ");
    let (path, body) = a.request().unwrap();
    assert_eq!(path, "mainstage/send");
    assert_eq!(
        body,
        json!({"requestId":body["requestId"],"text":" continue\n follow-up "})
    );
    assert_eq!(a.request().unwrap().1, body);
    a.data["exchanges"][0]["status"] = json!("done");
    a.data["entries"]
        .as_array_mut()
        .unwrap()
        .push(json!({"subject":"main","run":"a","role":"Console","text":"answerA"}));
    let s = screen(&a, 100);
    let mut rest = s.as_str();
    for term in ["promptA", "answerA", "result", "promptB", "answerB"] {
        assert_eq!(s.matches(term).count(), 1);
        rest = rest.split_once(term).unwrap().1;
    }
    ctrl(&mut a, 'k');
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(screen(&a, 90).contains("/hidden"));
}
#[test]
fn console_routes_new_work_and_subjects_only_accept_followups() {
    let mut a =
        app(json!({"mainstage":true,"subjects":[{"id":"s","title":"Project","adapter":"codex"}]}));
    press(&mut a, Char('N'));
    assert_eq!(a.current(), "main");
    assert!(a.preview.is_none());
    a.paste("Inspect ~/Project");
    let (path, body) = a.request().unwrap();
    assert_eq!(path, "mainstage/send");
    assert_eq!(body["text"], "Inspect ~/Project");
    assert!(body.get("cwd").is_none());
    a.open("s".into());
    ctrl(&mut a, 'j');
    a.paste("follow-up");
    let (path, b) = a.request().unwrap();
    assert_eq!(path, "subjects/s/send");
    assert_eq!(b, json!({"requestId":b["requestId"],"text":"follow-up"}));
}
#[test]
fn narrow_tree_and_disconnected_drafts() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"English"}]}));
    a.narrow = true;
    a.paste("sample draft");
    press(&mut a, Esc);
    press(&mut a, Char(' '));
    press(&mut a, Char('e'));
    assert!(a.focus == Focus::Tree);
    assert!(screen(&a, 35).contains("English"));
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    ctrl(&mut a, 'j');
    a.paste("draft");
    ctrl(&mut a, 'k');
    press(&mut a, Char('p'));
    press(&mut a, Tab);
    press(&mut a, Char('i'));
    a.online = false;
    press(&mut a, Enter);
    for width in [35, 90, 120] {
        let s = screen(&a, width);
        assert!(s.contains("Aeolus") && s.contains("sampledraft") && s.contains("Offline"));
        if width >= 100 {
            assert!(s.contains("Subjects"));
        }
    }
    a.key(KeyEvent::new(Char('h'), KeyModifiers::CONTROL));
    assert_eq!(a.focus, Focus::Input);
    assert_eq!(a.pane_move.take(), Some(crate::shell::PaneDirection::Left));
    a.key(KeyEvent::new(Char('k'), KeyModifiers::CONTROL));
    assert!(a.focus == Focus::Read);
}
#[test]
fn jump_to_question_and_guard_stale_draft() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Question"},{"id":"f","title":"Failed"}],
        "inbox":[{"kind":"review","subject":"f","id":"failed"},{"kind":"question","id":"ask","subject":"s","questionId":"q1"}],
        "runs":[{"id":"r","subject":"s","status":"waiting","questionId":"q1"},{"id":"e","subject":"f","status":"failed"}]
    }));
    press(&mut a, Esc);
    press(&mut a, Char(' '));
    press(&mut a, Char('n'));
    let s = screen(&a, 50);
    assert!(s.contains("Question") && s.contains("Failed"));
    assert_eq!(a.inbox_rows()[0]["id"], "ask");
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    ctrl(&mut a, 'j');
    a.paste("answer");
    let (path, b) = a.request().unwrap();
    assert_eq!(path, "runs/r/answer");
    assert_eq!(b["questionId"], "q1");
    a.data["runs"][0]["questionId"] = json!("q2");
    assert!(a.request().is_err());
    press(&mut a, Enter);
    assert!(a.info.contains("Pending question changed"));
    assert_eq!(a.editor().lines(), ["answer"]);
}
#[test]
fn native_receipts_and_delegation() {
    let mut a = app(json!({
        "runs":[{"id":"r","subject":"s","status":"delegated"},{"id":"child","subject":"s","parent":"r","status":"completed","usage":{"tokens":234}}],
        "entries":[{"subject":"s","role":"You","text":"second","inputId":"i"}],
        "inputs":[{"subject":"s","id":"i","run":"r","text":"second","reason":"Channel closed"}]
    }));
    a.open("s".into());
    for (state, label) in [
        ("sending", "Sending"),
        ("queued", "CLIqueued"),
        ("started", "Running"),
        ("completed", "Processed"),
        ("rejected", "Not delivered·Channel closed"),
        ("unknown", "Needs review"),
    ] {
        a.data["inputs"][0]["status"] = json!(state);
        let s = screen(&a, 90);
        assert!(
            s.contains(&label.replace(' ', ""))
                && s.contains("Delegating")
                && !s.contains("Completed"),
            "{s}"
        );
        assert_eq!(s.matches("second").count(), 1);
    }
    press(&mut a, Enter);
    let s = screen(&a, 90);
    assert!(s.contains("Timeunknown") && s.contains("Usageunknown") && !s.contains("234"));
    // An older unlinked child still has its own details when it becomes the active card.
    a.data["runs"][0]["child"] = json!("child");
    let _ = screen(&a, 90);
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(1))
    );
    press(&mut a, Enter);
    let child = screen(&a, 90);
    assert!(child.contains("234") && !child.contains("Usageunknown"));
}

#[test]
fn one_receipt_for_each_rejected_input() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Task"}],
        "exchanges":[{"id":"x","text":"followup","status":"done","inputId":"i","subject":"s"}],
        "entries":[
            {"subject":"main","run":"x","role":"You","text":"followup"},
            {"subject":"main","run":"x","role":"Console","text":"Waiting for receipt"},
            {"subject":"s","run":"r","role":"You","text":"followup","inputId":"i"},
            {"subject":"s","run":"r","role":"Not delivered","text":"Channel closed","inputId":"i"},
            {"subject":"main","run":"r","role":"Task","text":"Channel closed","inputId":"i"}
        ],
        "inputs":[{"id":"i","subject":"s","run":"r","text":"followup","status":"rejected","reason":"Channel closed"}]
    }));
    for id in ["main", "s"] {
        a.open(id.into());
        let s = screen(&a, 90);
        assert!(!s.contains("Waitingforreceipt"));
        for token in ["followup", "Not delivered", "Channel closed"] {
            assert_eq!(s.matches(&token.replace(' ', "")).count(), 1);
        }
    }
}

#[test]
fn preserve_intermediate_replies_with_native_input_ids() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Task"}],
        "exchanges":[{"id":"x","text":"promptB","status":"done","inputId":"b","subject":"s"}],
        "inputs":[
            {"subject":"s","run":"r","id":"b","text":"promptB","status":"completed"},
            {"subject":"s","run":"r","id":"c","text":"promptC","status":"completed"}
        ],
        "entries":[
            {"subject":"s","run":"r","role":"You","text":"promptA"},
            {"subject":"s","run":"r","role":"You","text":"promptB","inputId":"b"},
            {"subject":"s","run":"r","role":"You","text":"promptC","inputId":"c"},
            {"subject":"s","run":"r","role":"Architect","text":"replyA","inputId":"original"},
            {"subject":"s","run":"r","role":"Architect","text":"replyB","inputId":"b"},
            {"subject":"s","run":"r","role":"Architect","text":"replyC"},
            {"subject":"main","run":"x","role":"You","text":"promptB"},
            {"subject":"main","run":"x","role":"Console","text":"Waiting for receipt"},
            {"subject":"main","run":"r","role":"Task","text":"replyB","inputId":"b"}
        ]
    }));
    a.open("s".into());
    let subject = screen(&a, 90);
    for term in [
        "promptA", "promptB", "promptC", "replyA", "replyB", "replyC",
    ] {
        assert_eq!(subject.matches(term).count(), 1, "{term}");
    }
    a.open("main".into());
    let main = screen(&a, 90);
    assert_eq!(main.matches("replyB").count(), 1);
    assert!(main.contains("Processed") && !main.contains("Waitingforreceipt"));
}

#[test]
fn main_stage_reports_native_delivery_even_for_direct_subject_input() {
    let mut a = app(json!({
        "exchanges":[{"id":"x","text":"followup","status":"done","inputId":"i","subject":"s"}],
        "entries":[
            {"subject":"main","run":"x","role":"You","text":"followup"},
            {"subject":"main","run":"x","role":"Console","text":"Waiting for receipt"},
            {"subject":"main","run":"r","role":"Task","text":"Native session rejected the input","inputId":"j"}
        ],
        "inputs":[
            {"id":"i","subject":"s","run":"r","text":"followup","status":"sending"},
            {"id":"j","subject":"s","run":"r","text":"direct","status":"rejected","reason":"Native session rejected the input"}
        ]
    }));
    let main = screen(&a, 90);
    assert!(main.contains("Sending") && !main.contains("Sent"));
    assert_eq!(
        main.matches("Notdelivered·Nativesessionrejectedtheinput")
            .count(),
        1
    );
    a.data["inputs"][0]["status"] = json!("unknown");
    a.data["inputs"][0]["reason"] = json!("Disconnected");
    a.data["entries"].as_array_mut().unwrap().push(
        json!({"subject":"main","run":"r","role":"Task","text":"Disconnected","inputId":"i"}),
    );
    let main = screen(&a, 90);
    assert_eq!(main.matches("Disconnected").count(), 1);
    assert!(main.contains("Needsreview·Disconnected"));
}

#[test]
fn navigation_overlays_and_focus() {
    let mut a = App::default();
    press(&mut a, Enter);
    a.online = true;
    a.data = json!({"mainstage":false,"subjects":[{"id":"one","title":"Alpha"},{"id":"two","title":"Beta"}]});
    press(&mut a, Char('i'));
    a.paste("a");
    let first = a.request().unwrap();
    press(&mut a, Enter);
    assert!(a.info.contains("Console disabled"));
    press(&mut a, Backspace);
    a.paste("b");
    assert_ne!(a.request().unwrap(), first);
    a.paste("c");
    assert_eq!(a.request().unwrap().1["text"], "bc");
    press(&mut a, Esc);
    for (key, label) in [('f', "No activity"), ('h', "quit")] {
        press(&mut a, Char(' '));
        assert!(screen(&a, 120).contains("Activity"));
        press(&mut a, Char(key));
        assert!(screen(&a, 120).contains(&label.replace(' ', "")));
        press(&mut a, Esc);
        a.data["events"] = json!([{"seq":1,"topic":"accepted"}]);
    }
    keys(&mut a, " e");
    ctrl(&mut a, 'k');
    press(&mut a, Enter);
    press(&mut a, Up);
    press(&mut a, Char('y'));
    press(&mut a, Char('y'));
    assert!(a.clipboard.take().unwrap().starts_with("Console disabled"));
    press(&mut a, Down);
    assert_eq!(a.focus, Focus::Read);
    press(&mut a, Down);
    assert_eq!(a.focus, Focus::Read);
    for key in [Esc, Char('q')] {
        a.key(KeyEvent::new(Char('h'), KeyModifiers::CONTROL));
        press(&mut a, Down);
        assert_eq!(a.selected, 1);
        press(&mut a, Up);
        assert_eq!(a.selected, 0);
        press(&mut a, key);
        assert!(a.focus == Focus::Read);
    }
    press(&mut a, BackTab);
    assert_eq!(a.current(), "main");
    a.key(KeyEvent::new(Char('j'), KeyModifiers::CONTROL));
    assert!(a.focus == Focus::Input);
    press(&mut a, Esc);
    assert!(a.key(KeyEvent::new(Char('q'), KeyModifiers::NONE)));
}

#[test]
fn terminal_reports_failures_unconfirmed_inputs_and_active_cancellation() {
    let mut a = app(json!({
      "subjects":[{"id":"one","title":"Alpha"},{"id":"other","title":"Beta"}],
      "exchanges":[
        {"kind":"failed","status":"done"},{"kind":"interrupted","status":"done"},
        {"status":"uncertain"},{"status":"waiting"}],
      "runs":[
        {"id":"1","subject":"one","status":"failed"},
        {"id":"2","subject":"one","status":"cancelled"},
        {"id":"3","subject":"one","status":"uncertain"},
        {"id":"q","subject":"one","status":"queued"},
        {"id":"4","subject":"one","status":"running","cancel":true,"progress":"checking"},
        {"id":"5","subject":"other","status":"waiting","questionId":"q"}],
      "inputs":[{"id":"missing","subject":"one","text":"receipt","status":"unknown"}],
      "entries":[{"subject":"one","role":"Error","text":"problem"}]
    }));
    let main = screen(&a, 120);
    for label in ["Failed", "Interrupted", "Needs review", "Waiting for reply"] {
        assert!(main.contains(&label.replace(' ', "")));
    }
    press(&mut a, Esc);
    for key in [Char(' '), Char('n'), Down, Up, Esc] {
        press(&mut a, key);
    }
    a.open("other".into());
    assert!(screen(&a, 120).contains("Answer"));
    a.draft_mut().expanded = Some("5".into());
    assert!(screen(&a, 120).contains("Waiting"));
    a.open("one".into());
    press(&mut a, Enter);
    let body = screen(&a, 120);
    for label in [
        "Failed",
        "Cancelled",
        "Needs review",
        "Cancelling",
        "Queued",
        "checking",
        "receipt",
        "problem",
    ] {
        assert!(body.contains(&label.replace(' ', "")), "{label}");
    }
}

#[test]
fn session_commands_report_transport_and_delivery_errors() {
    use std::{
        io::{Read, Write},
        os::unix::net::UnixListener,
        process::Command,
    };
    // Only the child test process sees the socket override. No real daemon
    // is contacted and concurrent tests never share mutable environment.
    if std::env::var_os("AEOLUS_ISOLATED_TEST").is_none() {
        let path = std::env::temp_dir().join(format!("aeolus-{}.sock", uuid::Uuid::new_v4()));
        let state = path.with_extension("state");
        let worker_state = state.clone();
        let socket = UnixListener::bind(&path).unwrap();
        socket.set_nonblocking(true).unwrap();
        let worker = std::thread::spawn(move || {
            let mut requests = vec![];
            for response in [
                r#"{"delivery":"sending"}"#,
                r#"{"delivery":"rejected"}"#,
                r#"{"delivered":true}"#,
                r#"{"ok":true}"#,
                r#"{"error":"cannot cancel"}"#,
                "malformed",
                r#"{"runId":"r"}"#,
                r#"{"error":"retry"}"#,
                "invalid utf8",
                "no header",
                r#"{"exchangeId":"accepted"}"#,
                "disconnect",
                "{}",
                r#"{"throughSeq":1}"#,
                "id: invalid\n",
                r#"{"throughSeq":2}"#,
                "invalid utf8",
                r#"{"throughSeq":3}"#,
                "id: 4\n",
                r#"{"error":"gone"}"#,
                r#"{"throughSeq":4}"#,
                "id: 5\n",
                "{}",
                r#"{"throughSeq":5}"#,
                "id: 5\nid: 6\n",
                r#"{"throughSeq":6}"#,
            ] {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(6);
                let mut stream = loop {
                    if let Ok((stream, _)) = socket.accept() {
                        break stream;
                    }
                    assert!(std::time::Instant::now() < deadline, "missing request");
                    std::thread::sleep(std::time::Duration::from_millis(5));
                };
                if response == "disconnect" {
                    // Drop the socket while the request exceeds its send buffer.
                    drop(stream);
                    continue;
                }
                let mut bytes = vec![];
                loop {
                    let mut part = [0u8; 2048];
                    let count = stream.read(&mut part).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&part[..count]);
                    if let Some((header, body)) =
                        std::str::from_utf8(&bytes).unwrap().split_once("\r\n\r\n")
                        && (header.starts_with("GET ")
                            || serde_json::from_str::<Value>(body).is_ok())
                    {
                        if header.contains("/runs/r/resolve") {
                            let payload: Value = serde_json::from_str(body).unwrap();
                            assert_eq!(payload["confirmStopped"], true);
                            assert_eq!(payload["expectedIssue"], "worker_lost");
                        }
                        requests.push(header.split_whitespace().nth(1).unwrap().to_owned());
                        break;
                    }
                }
                if response == r#"{"delivered":true}"# {
                    std::fs::write(
                        worker_state.join("drafts/draft-s.json"),
                        "changed elsewhere",
                    )
                    .unwrap();
                }
                if response == "invalid utf8" {
                    stream.write_all(&[0xff]).unwrap();
                    continue;
                }
                if response == "no header" {
                    stream.write_all(b"not HTTP").unwrap();
                    continue;
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{}",
                    response.len(),
                    response
                )
                .unwrap();
            }
            requests
        });
        let output = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "tests::session_commands_report_transport_and_delivery_errors",
            ])
            .env("AEOLUS_SOCKET", &path)
            .env("AEOLUS_ISOLATED_TEST", "1")
            .env("AEOLUS_TEST_DRAFTS", state)
            .output()
            .unwrap();
        std::fs::remove_file(path).unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert_eq!(
            worker.join().unwrap(),
            [
                "/v1/subjects/s/send",
                "/v1/subjects/s/send",
                "/v1/subjects/s/send",
                "/v1/subjects/s/rotate",
                "/v1/runs/r/cancel",
                "/v1/subjects/s/rotate",
                "/v1/runs/r/resolve",
                "/v1/mainstage/send",
                "/v1/mainstage/send",
                "/v1/mainstage/send",
                "/v1/mainstage/send",
                "/v1/snapshot",
                "/v1/snapshot",
                "/v1/events/stream",
                "/v1/snapshot",
                "/v1/events/stream",
                "/v1/snapshot",
                "/v1/events/stream",
                "/v1/snapshot",
                "/v1/snapshot",
                "/v1/events/stream",
                "/v1/snapshot",
                "/v1/snapshot",
                "/v1/events/stream",
                "/v1/snapshot",
            ]
        );
        return;
    }
    let mut a = app(json!({"runs":[{"id":"r","subject":"s","status":"running"}]}));
    a.open("s".into());
    press(&mut a, Char('i'));
    for label in ["", "Not delivered"] {
        a.paste("hello");
        press(&mut a, Enter);
        assert_eq!(a.info, label);
        assert_eq!(
            a.editor().lines(),
            &[if label.is_empty() { "" } else { "hello" }]
        );
        assert!(!a.inserting());
    }
    use std::os::unix::fs::DirBuilderExt;
    let concurrent = std::path::PathBuf::from(std::env::var_os("AEOLUS_TEST_DRAFTS").unwrap());
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&concurrent)
        .unwrap();
    a.enable_drafts(&concurrent);
    press(&mut a, Enter);
    assert!(a.info.contains("Accepted, check draft"));
    assert_eq!(
        std::fs::read_to_string(concurrent.join("drafts/draft-s.json")).unwrap(),
        "changed elsewhere"
    );
    std::fs::remove_dir_all(concurrent).unwrap();
    a.drafts = None;
    // The draft does not offer R. The reader does.
    press(&mut a, Char('R'));
    assert!(a.info.contains("Accepted, check draft"));
    ctrl(&mut a, 'k');
    press(&mut a, Char('R'));
    assert_eq!(a.info, "Accepted");
    press(&mut a, Char('X'));
    assert_eq!(a.info, "cannot cancel");
    press(&mut a, Char('R'));
    assert!(a.info.contains("expected"));
    a.data["runs"][0]["status"] = json!("uncertain");
    a.data["runs"][0]["issue"] = json!("worker_lost");
    for key in [' ', 'r', 'Y'] {
        press(&mut a, Char(key));
    }
    assert!(a.info.contains("Marked stopped"));
    a.data["runs"] = json!([]);
    press(&mut a, Char('X'));

    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&state)
        .unwrap();
    a.enable_drafts(&state);
    a.open("main".into());
    ctrl(&mut a, 'j');
    a.paste("create exactly once");
    let original = a.request().unwrap();
    for error in ["retry", "UTF-8", "No response"] {
        press(&mut a, Enter);
        assert!(a.info.contains(error), "{}", a.info);
        a = App {
            online: true,
            ..Default::default()
        };
        a.enable_drafts(&state);
        a.open("main".into());
        assert_eq!(a.request().unwrap(), original);
    }
    press(&mut a, Enter);
    assert_eq!(a.current(), "main");
    assert!(!state.join("drafts/draft-main.json").exists());
    std::fs::remove_dir_all(state).unwrap();
    assert!(!a.inserting());
    let result = crate::daemon::call(
        "mainstage/send",
        Some(json!({"text":"x".repeat(4*1024*1024)})),
    );
    assert!(result.is_err());

    // Broken streams and unusable snapshots must force a reconnect before
    // showing newer data. A replayed event must not trigger another fetch.
    let (tx, rx) = std::sync::mpsc::channel();
    let listener = std::thread::spawn(move || crate::daemon::listen(tx));
    for seq in [0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 6] {
        let snapshot = rx.recv_timeout(std::time::Duration::from_secs(4)).unwrap();
        if seq == 0 {
            assert!(snapshot.is_null());
        } else {
            assert_eq!(snapshot["throughSeq"], seq);
        }
    }
    drop(rx);
    listener.join().unwrap();
}

#[test]
fn incomplete_receipts_and_inactive_controls_preserve_the_editor() {
    let mut a = app(
        json!({"inputs":[{"subject":"s"},{"subject":"s","id":"b","status":"rejected","reason":"Not delivered,CLI closed","text":"retry"}]}),
    );
    ctrl(&mut a, 'j');
    a.paste("draft");
    let original = a.request().unwrap();
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    a.paste("ignored");
    a.key(KeyEvent::new(Char('z'), KeyModifiers::CONTROL));
    a.key(KeyEvent::new(Char('h'), KeyModifiers::CONTROL));
    press(&mut a, Enter);
    assert_eq!(a.request().unwrap(), original);
    assert!(screen(&a, 100).contains("draft"));
    a.open("s".into());
    assert_eq!(screen(&a, 120).matches("Notdelivered").count(), 1);
    press(&mut a, Esc);
    press(&mut a, Tab);
    press(&mut a, BackTab);
    assert_eq!(a.current(), "main");
}

#[test]
fn input_modes_are_independent_of_focus_and_never_send_during_navigation() {
    let mut a = app(json!({}));
    press(&mut a, Char('i'));
    a.paste("abc AB\nsecond");
    press(&mut a, Esc);
    assert_eq!(a.focus, Focus::Input);
    assert!(!a.inserting());
    press(&mut a, Char('0'));
    press(&mut a, Char('x'));
    assert_eq!(a.editor().lines(), ["abc AB", "econd"]);
    for key in ['d', 'd'] {
        press(&mut a, Char(key))
    }
    assert_eq!(a.editor().lines(), ["abc AB"]);
    ctrl(&mut a, 'k');
    assert_eq!(a.focus, Focus::Read);
    ctrl(&mut a, 'j');
    assert_eq!(a.focus, Focus::Input);
    assert!(!a.inserting());
    ctrl(&mut a, 'j');
    assert!(a.inserting());
    a.key(KeyEvent::new(Enter, KeyModifiers::ALT));
    assert_eq!(a.editor().lines().len(), 2);
    press(&mut a, Esc);
    press(&mut a, Char('a'));
    assert!(a.inserting());
    press(&mut a, Char(' '));
    assert!(a.shortcuts.is_none());
}

#[test]
fn preview_keeps_the_parent_and_draft_until_pinned() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}],
      "entries":[{"subject":"s","role":"You","text":"PositionA\nPositionB"}]}));
    a.paste("Console draft");
    keys(&mut a, " e");
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    assert_eq!(a.tabs.len(), 1);
    assert_eq!(a.current(), "s");
    assert!(screen(&a, 120).contains("ppin"));
    ctrl(&mut a, 'h');
    assert_eq!(a.focus, Focus::Read);
    press(&mut a, Up);
    press(&mut a, Char('i'));
    a.paste("Preview draft");
    let pending = a.request().unwrap();
    press(&mut a, Esc);
    press(&mut a, Esc);
    assert_eq!(a.focus, Focus::Tree);
    assert_eq!(a.editor().lines(), ["Console draft"]);
    press(&mut a, Enter);
    assert_eq!(a.request().unwrap(), pending);
    press(&mut a, Char('p'));
    assert!(a.preview.is_none());
    assert_eq!(a.tabs.len(), 2);
    screen(&a, 120);
    keys(&mut a, "yy");
    assert_eq!(a.clipboard.take().as_deref(), Some("PositionA"));
    press(&mut a, Char('H'));
    assert_eq!(a.current(), "main");
    press(&mut a, Char('L'));
    assert_eq!(a.request().unwrap(), pending);
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    assert_eq!(a.tabs.len(), 2);
    assert!(a.preview.is_none());
}

#[test]
fn activity_is_a_scoped_column_and_follows_the_selected_request_across_updates() {
    let mut a = app(json!({
       "subjects":[{"id":"a","title":"Integration"},{"id":"b","title":"fix"}],
       "runs":[
           {"id":"a1","subject":"a","text":"Integration","status":"waiting","question":"Publish?","started":20},
           {"id":"child","subject":"a","parent":"a1","text":"internal","status":"completed","result":"Internal step"},
           {"id":"b1","subject":"b","text":"fix","status":"completed","result":"**Checks passed**","ended":10}],
       "events":[{"topic":"input.started"},{"topic":"run.progress"}]
    }));
    ctrl(&mut a, 'k');
    press(&mut a, Char(' '));
    let mut t = Terminal::new(TestBackend::new(140, 30)).unwrap();
    t.draw(|f| {
        view::render(f, &a);
    })
    .unwrap();
    let at = |x, y| t.backend().buffer()[(x, y)].symbol();
    assert_eq!(at(132, 0), "C");
    assert!((110..140).any(|x| at(x, 23) == "S"));
    assert!(!(0..140).any(|x| at(x, 29) == "S"));
    press(&mut a, Char('f'));
    assert!(a.overlay.is_empty());
    let all = screen(&a, 140);
    for label in ["Activity·All", "Publish?", "Checks passed"] {
        assert!(all.contains(&label.replace(' ', "")), "{label}");
    }
    for label in ["Internal step", "input.started", "run.progress", "**"] {
        assert!(!all.contains(&label.replace(' ', "")));
    }
    ctrl(&mut a, 'l');
    assert_eq!(a.focus, Focus::Feed);
    press(&mut a, Down);
    a.data["runs"][1]["ended"] = json!(32);
    a.data["runs"][2]["ended"] = json!(30);
    press(&mut a, Enter);
    assert_eq!(a.current(), "b");
    press(&mut a, Esc);
    assert_eq!(a.focus, Focus::Feed);
    press(&mut a, Enter);
    press(&mut a, Char('p'));
    let local = screen(&a, 140);
    assert!(local.contains("Activity·fix") && !local.contains("Publish?"));
    ctrl(&mut a, 'l');
    ctrl(&mut a, 'h');
    assert_eq!(a.focus, Focus::Read);
    press(&mut a, Char(' '));
    press(&mut a, Char('f'));
    assert!(!a.feed);
}

#[test]
fn markdown_is_styled_in_replies_and_user_input_is_literal() {
    let a = app(
        json!({"exchanges":[{"id":"x","text":"**verbatim**","status":"done"}],
 "entries":[{"subject":"main","role":"Console","run":"x","text":"# Heading\n\n**bold** and `inline`\n\n|Column|\n|---|\n|content|"}]}),
    );
    for width in [35, 80, 132] {
        let page = screen(&a, width);
        for word in ["**verbatim**", "Heading", "bold", "inline", "content"] {
            assert!(page.contains(&word.replace(' ', "")), "{word}");
        }
        assert!(
            !page.contains("#Heading") && !page.contains("**bold**") && !page.contains("`inline`")
        );
    }
}

#[test]
fn draft_shows_the_latest_reply_before_reader_focus() {
    // Each history line fits the outer panel but wraps inside its borders.
    let history = format!("Prior {}\n", "x".repeat(26)).repeat(5);
    let mut a = app(json!({
        "exchanges":[{"id":"a","status":"done","text":history},
                     {"id":"b","status":"running","text":"Inspect ~/sample and review the report"}]
    }));
    let mut t = Terminal::new(TestBackend::new(34, 15)).unwrap();
    t.draw(|f| view::render(f, &a)).unwrap();
    a.data["exchanges"][1]["status"] = json!("done");
    a.data["entries"] = json!([
        {"subject":"main","role":"Console","run":"b","text":"**Checks passed**. See the detailed result."}
    ]);
    t.draw(|f| view::render(f, &a)).unwrap();
    let draft = t.backend().buffer();
    // Only the draft shows a cursor. Its one line sits above the status row.
    assert_eq!(cursor_blocks(draft), [(1, 12)]);
    let text = draft.content.iter().map(|c| c.symbol()).collect::<String>();
    assert!(text.contains("result."), "{draft:?}");
    ctrl(&mut a, 'k');
    t.draw(|f| view::render(f, &a)).unwrap();
    keys(&mut a, "yy");
    assert_eq!(
        a.clipboard.as_deref(),
        Some("Checks passed. See the detailed result.")
    );
}

#[test]
fn a_single_visible_row_stays_on_the_scrolled_line_in_the_draft() {
    let mut a = app(json!({"entries":[{"subject":"main","role":"You","text":"first\nlast"}]}));
    let mut t = Terminal::new(TestBackend::new(32, 8)).unwrap();
    ctrl(&mut a, 'k');
    t.draw(|f| view::render(f, &a)).unwrap();
    keys(&mut a, "ggj");
    t.draw(|f| view::render(f, &a)).unwrap();
    assert_eq!(t.backend().buffer()[(2, 2)].symbol(), "f");
    ctrl(&mut a, 'j');
    t.draw(|f| view::render(f, &a)).unwrap();
    assert_eq!(t.backend().buffer()[(2, 2)].symbol(), "f");
    assert_ne!(t.backend().buffer()[(2, 2)].bg, crate::theme::CURSOR);
    ctrl(&mut a, 'k');
    t.draw(|f| view::render(f, &a)).unwrap();
    assert_eq!(t.backend().buffer()[(2, 2)].bg, crate::theme::CURSOR);
    keys(&mut a, "yy");
    assert_eq!(a.clipboard.as_deref(), Some("first"));
}

#[test]
fn transcript_wraps_stay_put_across_focus_changes_and_resize() {
    let text = "Earlier line\n".repeat(20)
        + "Check ~/sample 🦀🦀🦀🦀 for changes in cafe\u{301} and report back.";
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Example","cwd":"/sample"}],
        "entries":[{"subject":"main","role":"You","text":text},
                   {"subject":"s","role":"You","text":text}]
    }));
    for mode in ["console", "preview", "pinned"] {
        match mode {
            "preview" => a.open("s".into()),
            "pinned" => press(&mut a, Char('p')),
            _ => {}
        }
        for width in [120, 36, 81, 48] {
            let mut t = Terminal::new(TestBackend::new(width, 22)).unwrap();
            let mut rows = |a: &App| {
                t.draw(|f| view::render(f, a)).unwrap();
                t.backend()
                    .buffer()
                    .content
                    .chunks_exact(width as usize)
                    .take(21)
                    .map(|row| {
                        row.iter()
                            .map(|c| c.symbol())
                            .collect::<String>()
                            .replace('▎', " ")
                    })
                    .collect::<Vec<_>>()
            };
            if a.focus == Focus::Read {
                ctrl(&mut a, 'j');
            }
            let draft = rows(&a);
            ctrl(&mut a, 'k');
            assert_eq!(draft, rows(&a), "{mode} at width {width}");
        }
    }
}

#[test]
fn scrolled_text_stays_in_place_while_typing_and_receiving_new_replies() {
    for mode in ["console", "preview", "pinned"] {
        let subject = if mode == "console" { "main" } else { "s" };
        let history = (0..85)
            .map(|i| format!("row{i:02} wrapped 界面 🦀 {}", "x".repeat(44)))
            .collect::<Vec<_>>()
            .join("\n");
        let mut a = app(json!({"subjects":[{"id":"s","title":"Project"}],
            "entries":[{"id":"old","subject":subject,"role":"You","text":history}]}));
        if mode == "console" {
            ctrl(&mut a, 'k');
        } else {
            a.open("s".into());
            if mode == "pinned" {
                press(&mut a, Char('p'));
            }
        }
        let lines = |a: &App, width: u16| {
            let mut t = Terminal::new(TestBackend::new(width, 22)).unwrap();
            t.draw(|f| view::render(f, a)).unwrap();
            t.backend()
                .buffer()
                .content
                .chunks_exact(width as usize)
                .map(|row| {
                    row.iter()
                        .map(|cell| cell.symbol())
                        .collect::<String>()
                        .replace('▎', " ")
                })
                .filter(|s| s.contains("row"))
                .collect::<Vec<_>>()
        };
        lines(&a, 59);
        keys(&mut a, "gg");
        for _ in 0..30 {
            press(&mut a, Char('j'));
        }
        let before = lines(&a, 59);
        assert!(
            !before.is_empty()
                && !before
                    .iter()
                    .any(|s| s.contains("row84") || s.contains("row00")),
            "{mode}: {before:?}"
        );
        ctrl(&mut a, 'j');
        assert_eq!(a.focus, Focus::Input);
        assert_eq!(before, lines(&a, 59), "{mode}");
        press(&mut a, Char('i'));
        a.paste("draft");
        a.data["entries"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"new","subject":subject,"role":"Architect","text":"NEW_REPLY"}));
        a.revision += 1;
        assert_eq!(before, lines(&a, 59), "{mode}");
        ctrl(&mut a, 'k');
        assert_eq!(before, lines(&a, 59), "{mode}");
        for w in [95, 43, 70] {
            let next = lines(&a, w);
            ctrl(&mut a, 'j');
            assert_eq!(next, lines(&a, w));
            ctrl(&mut a, 'k');
            assert_eq!(next, lines(&a, w));
        }
        keys(&mut a, "G");
        assert!(screen(&a, 100).contains("NEW_REPLY"));
        ctrl(&mut a, 'j');
        assert_eq!(a.editor().lines(), ["draft"]);
        a.data["entries"].as_array_mut().unwrap().push(json!({"id":"fresh","subject":subject,"role":"Architect","text":"next  \n".repeat(70)+"FOLLOW_TAIL"}));
        a.revision += 1;
        assert!(screen(&a, 100).contains("FOLLOW_TAIL"));
        ctrl(&mut a, 'k');
        assert!(screen(&a, 100).contains("FOLLOW_TAIL"));
    }
}

#[test]
fn bottom_keeps_reader_focus_until_ctrl_j() {
    for (subject, pinned) in [(false, false), (true, false), (true, true)] {
        let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}],
            "exchanges":[{"id":"m","status":"done","text":"first\nlast"}],
            "entries":[{"subject":"s","role":"You","text":"first\nlast"}]}));
        if subject {
            a.open("s".into());
            if pinned {
                press(&mut a, Char('p'));
            }
            press(&mut a, Char('i'));
        }
        a.paste("unsent");
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Read);
        screen(&a, 120);
        press(&mut a, Char('l'));
        for key in [Char('j'), Down, Down, Char('j')] {
            press(&mut a, key);
            assert_eq!(a.focus, Focus::Read);
        }
        keys(&mut a, "vy");
        assert_eq!(a.clipboard.take().as_deref(), Some("a"));
        press(&mut a, Char('k'));
        press(&mut a, Char('j'));
        assert_eq!(a.focus, Focus::Read);
        keys(&mut a, "yy");
        assert_eq!(a.clipboard.take().as_deref(), Some("last"));
        press(&mut a, Char('k'));
        ctrl(&mut a, 'j');
        assert_eq!(a.focus, Focus::Input);
        assert!(!a.inserting());
        ctrl(&mut a, 'k');
        screen(&a, 120);
        keys(&mut a, "yy");
        assert_eq!(a.clipboard.take().as_deref(), Some("first"));
        assert_eq!(a.editor().lines(), ["unsent"]);
        assert_eq!(a.preview.is_some(), subject && !pinned);
        assert_eq!(a.tab, usize::from(pinned));
    }
}

#[test]
fn empty_reader_keeps_focus_before_and_after_first_draw() {
    let mut a = app(json!({}));
    ctrl(&mut a, 'k');
    for draw in [false, true] {
        if draw {
            screen(&a, 80);
        }
        for key in [Down, Char('j')] {
            press(&mut a, key);
            assert_eq!(a.focus, Focus::Read);
        }
    }
    ctrl(&mut a, 'j');
    assert_eq!(a.focus, Focus::Input);
    assert!(!a.inserting());
}

#[test]
fn space_menu_tracks_bottom_right_above_status_on_resize_and_preview() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}]}));
    a.paste("one\ntwo\nthree");
    ctrl(&mut a, 'k');
    for (w, h, preview) in [(140, 40, false), (80, 24, false), (24, 12, true)] {
        if preview {
            a.open("s".into());
        }
        press(&mut a, Char(' '));
        let mut t = Terminal::new(TestBackend::new(w, h)).unwrap();
        t.draw(|f| {
            view::render(f, &a);
        })
        .unwrap();
        let buf = t.backend().buffer();
        let top = h - 1 - if preview { 5 } else { 7 };
        assert_eq!(buf[(w.saturating_sub(30), top)].symbol(), "╭");
        assert_eq!(buf[(w - 1, h - 2)].symbol(), "╯");
        assert_eq!(buf[(1, h - 1)].symbol(), "N");
        press(&mut a, Esc);
        assert!(a.shortcuts.is_none());
        assert_eq!(a.preview.is_some(), preview);
    }
}

#[test]
fn short_transcript_cannot_accumulate_invisible_scroll() {
    let mut a = app(json!({}));
    ctrl(&mut a, 'k');
    let mut t = Terminal::new(TestBackend::new(80, 24)).unwrap();
    for _ in 0..4 {
        press(&mut a, Char('k'));
        t.draw(|f| view::render(f, &a)).unwrap();
        assert_eq!(a.focus, Focus::Read);
    }
    press(&mut a, Char('j'));
    assert_eq!(a.focus, Focus::Read);
}

#[test]
fn space_menu_waits_for_an_available_shortcut_or_escape() {
    let mut a = app(json!({}));
    keys(&mut a, " ? iz ");
    ctrl(&mut a, 'h');
    ctrl(&mut a, 'j');
    press(&mut a, Enter);
    a.paste("ignore");
    assert!(a.shortcuts.is_some() && !a.inserting());
    assert!(a.pane_move.is_none());
    assert_eq!(a.editor().lines(), [""]);
    assert!(screen(&a, 80).contains("Activitypanel"));
    press(&mut a, Esc);
    assert!(a.shortcuts.is_none() && !a.feed);
    assert_eq!(a.focus, Focus::Input);
    keys(&mut a, " ?f");
    assert!(a.shortcuts.is_none() && a.feed);
    a.open("s".into());
    keys(&mut a, " ef");
    assert!(a.shortcuts.is_some() && a.feed && !a.tree_open);
    assert!(!screen(&a, 120).contains("Activitypanel"));
    press(&mut a, Esc);
    assert!(a.preview.is_some() && a.shortcuts.is_none());
    for (key, label) in [('n', "Inbox"), ('h', "Help")] {
        press(&mut a, Char(' '));
        press(&mut a, Char(key));
        assert!(a.shortcuts.is_none());
        assert_eq!(a.overlay, label);
        press(&mut a, Esc);
    }
}

#[test]
fn tree_starts_closed_and_only_opens_on_request() {
    for width in [80, 120] {
        let mut a = app(json!({"subjects":[{"id":"s","title":"Hidden project"}]}));
        a.narrow = width < 100;
        assert!(!screen(&a, width).contains("Hiddenproject"));
        ctrl(&mut a, 'h');
        assert_eq!(a.pane_move.take(), Some(crate::shell::PaneDirection::Left));
        assert!(!screen(&a, width).contains("Hiddenproject"));
        keys(&mut a, " e");
        assert!(a.tree_open && a.shortcuts.is_none());
        assert!(screen(&a, width).contains("Hiddenproject"));
        keys(&mut a, " e");
        assert!(!a.tree_open && a.shortcuts.is_none());
        assert!(!screen(&a, width).contains("Hiddenproject"));
    }
}

fn reading(text: &str) -> App {
    let mut a = app(json!({"exchanges":[{"id":"x","status":"done","text":text}]}));
    a.paste("unsent");
    ctrl(&mut a, 'k');
    screen(&a, 80);
    a
}
fn keys(a: &mut App, seq: &str) {
    for c in seq.chars() {
        press(a, Char(c));
    }
}
#[test]
fn main_reader_highlights_message_grapheme_cursor_and_visual_selection() {
    let mut a = reading("🦀e\u{301}B (foo)");
    let mut t = Terminal::new(TestBackend::new(80, 20)).unwrap();
    t.draw(|f| view::render(f, &a)).unwrap();
    let b = t.backend().buffer();
    assert_eq!(b[(2, 3)].symbol(), "🦀");
    assert_eq!(b[(2, 3)].bg, crate::theme::CURSOR);
    assert_eq!(b[(1, 2)].symbol(), "▎");
    assert_eq!(b[(1, 2)].fg, crate::theme::OK);
    assert_eq!(b[(1, 3)].symbol(), "▎");
    assert_eq!(b[(12, 2)].bg, ratatui::style::Color::Reset);
    assert_eq!(b[(4, 3)].bg, ratatui::style::Color::Reset);
    keys(&mut a, "vl");
    t.draw(|f| view::render(f, &a)).unwrap();
    let b = t.backend().buffer();
    assert_eq!(b[(2, 3)].bg, crate::theme::ACCENT);
    assert_eq!(b[(4, 3)].bg, crate::theme::CURSOR);
    assert!(screen(&a, 80).contains("VISUAL"));
    keys(&mut a, "y");
    assert_eq!(a.clipboard.take().unwrap(), "🦀e\u{301}");
    assert_eq!(a.editor().lines(), ["unsent"]);
    assert_eq!(a.focus, Focus::Read);
}

#[test]
fn reader_focus_uses_the_margin_and_heading_without_repainting_the_body() {
    use crate::theme::{ACCENT, CURSOR, DANGER, OK};
    use ratatui::style::{Color, Modifier};
    for width in [54, 132] {
        for mode in ["console", "preview", "pin"] {
            let subject = if mode == "console" { "main" } else { "s" };
            let mut a = app(json!({
                "subjects":[{"id":"s","title":"Workspace"}],
                "entries":[
                    {"subject":subject,"role":"Error","kind":"status","text":"Problem"},
                    {"subject":subject,"role":"Architect","text":"Body **bold** and `code` end"}
                ]
            }));
            if subject == "s" {
                a.open("s".into());
                if mode == "pin" {
                    press(&mut a, Char('p'));
                }
            }
            ctrl(&mut a, 'k');
            let mut t = Terminal::new(TestBackend::new(width, 24)).unwrap();
            let draw = |t: &mut Terminal<TestBackend>, a: &App| {
                t.draw(|f| view::render(f, a)).unwrap();
                t.backend().buffer().clone()
            };
            let active = draw(&mut t, &a);
            let find = |label: &str| {
                let len = label.len();
                active
                    .content
                    .windows(len)
                    .position(|cells| cells.iter().map(|c| c.symbol()).collect::<String>() == label)
                    .unwrap_or_else(|| panic!("{mode} {width} {label}"))
            };
            let role = find("Architect");
            let body = find("Body");
            let error = find("Error");
            let code = find("code");
            let bold = find("bold");
            assert_eq!(active.content[role - 1].symbol(), "▎");
            assert_eq!(active.content[role - 1].fg, OK);
            for (raw, expected) in [
                ("#3Ab05f", Color::Rgb(58, 176, 95)),
                ("#+12345", OK),
                ("中文", OK),
            ] {
                a.data["messageMarkerColor"] = json!(raw);
                let changed = draw(&mut t, &a);
                for (old, new) in active.content.iter().zip(&changed.content) {
                    if old.symbol() == "▎" {
                        assert_eq!(new.fg, expected);
                    } else {
                        assert_eq!(new, old);
                    }
                }
            }
            assert_eq!(active.content[body - 1].symbol(), "▎");
            assert_eq!(active.content[role].fg, ACCENT);
            assert!(active.content[role].modifier.contains(Modifier::BOLD));
            assert_eq!(active.content[role].bg, Color::Reset);
            assert_eq!(active.content[body].bg, CURSOR);
            assert_eq!(active.content[body + 1].bg, Color::Reset);
            assert_eq!(active.content[body + 30].bg, Color::Reset);
            assert!(active.content[bold].modifier.contains(Modifier::BOLD));
            assert_eq!(active.content[error - 1].symbol(), " ");
            keys(&mut a, "Kj");
            let moved = draw(&mut t, &a);
            assert_eq!(moved.content[error - 1].symbol(), "▎");
            assert_eq!(moved.content[error].fg, DANGER);
            assert_eq!(moved.content[role - 1].symbol(), " ");
            assert_eq!(moved.content[role].fg, OK);
            assert!(!moved.content[role].modifier.contains(Modifier::BOLD));
            assert_eq!(moved.content[code], active.content[code]);
            assert_eq!(moved.content[bold], active.content[bold]);
            ctrl(&mut a, 'j');
            let unfocused = draw(&mut t, &a);
            assert_eq!(unfocused.content[error - 1].symbol(), " ");
        }
    }
}

#[test]
fn main_yanks_text_objects_without_crossing_message_boundaries() {
    let mut a = reading("call(outer(AB) tail) [array] {obj} \"str\"");
    for (seq, want) in [
        ("yiw", "call"),
        ("0yi(", "outer(AB) tail"),
        ("0f(f(yi)", "AB"),
        ("ya(", "(AB)"),
        ("0yi[", "array"),
        ("0yi{", "obj"),
        ("0yi\"", "str"),
        ("0vey", "call"),
        ("0vi(y", "outer(AB) tail"),
    ] {
        keys(&mut a, seq);
        assert_eq!(a.clipboard.take().as_deref(), Some(want), "{seq}");
        assert_eq!(a.focus, Focus::Read);
    }
    keys(&mut a, "yi<");
    assert!(a.clipboard.is_none());
    keys(&mut a, "vll");
    press(&mut a, Esc);
    assert!(screen(&a, 80).contains("NORMAL"));
    keys(&mut a, "yi");
    ctrl(&mut a, 'j');
    ctrl(&mut a, 'k');
    keys(&mut a, "(");
    assert!(a.clipboard.is_none());
    a.data = json!({"exchanges":[{"id":"a","text":"(one","status":"done"},{"id":"b","text":"two)","status":"done"}]});
    screen(&a, 80);
    keys(&mut a, "yi(");
    assert!(a.clipboard.is_none());
}

#[test]
fn main_visual_survives_a_late_reply_and_markdown_reflow() {
    let mut a = app(
        json!({"exchanges":[{"id":"a","text":"first","status":"running"},{"id":"b","text":"second","status":"done"}],
        "entries":[{"subject":"main","run":"b","role":"Console","text":"**answer** (beta)"}]}),
    );
    ctrl(&mut a, 'k');
    screen(&a, 80);
    keys(&mut a, "ve");
    a.data["entries"]
        .as_array_mut()
        .unwrap()
        .push(json!({"subject":"main","run":"a","role":"Console","text":"late"}));
    screen(&a, 12);
    keys(&mut a, "y");
    assert_eq!(a.clipboard.take().unwrap(), "answer");
    keys(&mut a, "yy");
    assert_eq!(a.clipboard.take().unwrap(), "answer (beta)");
    keys(&mut a, "yi(");
    assert_eq!(a.clipboard.take().unwrap(), "beta");
}

#[test]
fn main_reader_handles_wrapped_multiline_yanks_and_bottom_boundary() {
    let mut a = reading("first (one\nAB) last");
    keys(&mut a, "yi(");
    assert_eq!(a.clipboard.take().unwrap(), "one\nAB");
    keys(&mut a, "Vky");
    assert_eq!(a.clipboard.take().unwrap(), "first (one\nAB) last");
    keys(&mut a, "ggyy");
    assert_eq!(a.clipboard.take().unwrap(), "You");
    keys(&mut a, "Gvjy");
    assert_eq!(a.clipboard.take().unwrap(), "A");
    keys(&mut a, "j");
    assert_eq!(a.focus, Focus::Read);
    let text =
        "A long line for checking how the viewport handles text that spans several display rows.";
    let mut a = reading(text);
    screen(&a, 16);
    keys(&mut a, "0jyy");
    assert_eq!(a.clipboard.take().unwrap(), text);
    keys(&mut a, "Gj");
    assert_eq!(a.focus, Focus::Read);
}

#[test]
fn main_copy_motions_and_cancellation_leave_the_draft_untouched() {
    let mut a = reading("foo bar baz");
    for (seq, want) in [
        ("0wy0", "foo "),
        ("y$", "bar baz"),
        ("$vhhy", "baz"),
        ("$bbviwy", "bar"),
        ("0fbyaW", "bar "),
        ("$Fbyiw", "baz"),
    ] {
        keys(&mut a, seq);
        assert_eq!(a.clipboard.take().as_deref(), Some(want), "{seq}");
    }
    for seq in ["yi", "y", "v", "V", "f", "g"] {
        keys(&mut a, seq);
        press(&mut a, Esc);
        assert!(a.draft().reader.borrow().pending().is_empty());
        assert_eq!(a.draft().reader.borrow().mode(), "NORMAL");
    }
    for seq in ["yi(", "yi[", "yi?", "yi\"", "yz"] {
        keys(&mut a, seq);
        assert!(a.clipboard.is_none());
        assert!(a.info.contains("Nothing"));
    }
    ctrl(&mut a, 'j');
    keys(&mut a, "vyy");
    assert_eq!(a.clipboard.take().as_deref(), Some("unsent"));
    assert_eq!(a.editor().lines(), ["unsent"]);
}

#[test]
fn main_copy_scrolls_cursor_into_view_and_tracks_only_the_current_message() {
    let mut a = reading("line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8");
    let mut t = Terminal::new(TestBackend::new(42, 10)).unwrap();
    for (seq, want) in [("ggj", "line1"), ("G", "line8"), ("k", "line7")] {
        keys(&mut a, seq);
        t.draw(|f| view::render(f, &a)).unwrap();
        let b = t.backend().buffer();
        assert_eq!(
            b.content
                .iter()
                .filter(|cell| cell.bg == crate::theme::CURSOR)
                .count(),
            1
        );
        let row = b
            .content
            .chunks(42)
            .find(|row| {
                row.iter()
                    .map(|c| c.symbol())
                    .collect::<String>()
                    .contains(want)
            })
            .unwrap();
        assert_eq!(row[1].symbol(), "▎");
        assert_eq!(row[1].fg, crate::theme::OK);
        assert_eq!(row[20].bg, ratatui::style::Color::Reset);
        keys(&mut a, "yy");
        assert_eq!(a.clipboard.take().as_deref(), Some(want));
    }
}

#[test]
fn startup_and_enter_open_in_normal_mode() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"Project"}]}));
    assert_eq!(a.focus, Focus::Input);
    assert!(!a.inserting());
    assert!(screen(&a, 120).contains("NORMAL"));
    keys(&mut a, " e");
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(a.preview.is_some() && !a.inserting());
    press(&mut a, Char('p'));
    keys(&mut a, "H");
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(a.preview.is_none() && !a.inserting());
}

#[test]
fn a_draft_round_trip_preserves_the_sidebar_and_selected_identity() {
    for (width, resized) in [(140, 140), (72, 72), (140, 72), (72, 140)] {
        let mut a = app(json!({
            "subjects":[{"id":"a","title":"Alpha"},{"id":"b","title":"Beta"}],
            "runs":[
                {"id":"r1","subject":"a","status":"completed","ended":10},
                {"id":"r2","subject":"b","status":"completed","ended":20}
            ]
        }));
        a.narrow = width < 100;
        keys(&mut a, " e");
        assert_eq!((a.tree()[a.selected].as_str(), a.selected), ("a", 0));
        ctrl(&mut a, 'j');
        assert_eq!(a.focus, Focus::Input);
        assert!(!a.inserting());
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Tree);
        ctrl(&mut a, 'j');
        ctrl(&mut a, 'j');
        a.paste("unsent");
        let mut next = a.data.clone();
        next["subjects"].as_array_mut().unwrap().reverse();
        a.update_snapshot(next);
        a.narrow = resized < 100;
        screen(&a, resized);
        press(&mut a, Esc);
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Tree);
        assert_eq!((a.tree()[a.selected].as_str(), a.selected), ("a", 1));
        assert!(bottom(&a, resized).contains("Subjects"));
        assert!(screen(&a, resized).contains("Alpha"));
        assert_eq!(a.editor().lines(), ["unsent"]);

        keys(&mut a, " fj");
        assert_eq!(a.feed_target.as_deref(), Some("r1"));
        ctrl(&mut a, 'j');
        press(&mut a, Char('i'));
        assert!(a.inserting());
        let mut next = a.data.clone();
        next["runs"].as_array_mut().unwrap().push(json!({
            "id":"r3","subject":"b","status":"completed","ended":30
        }));
        a.update_snapshot(next);
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Feed);
        assert_eq!(a.feed_target.as_deref(), Some("r1"));
        assert!(bottom(&a, resized).contains("Activity"));
        press(&mut a, Enter);
        assert_eq!(a.current(), "a");
        ctrl(&mut a, 'j');
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Read);
        press(&mut a, Esc);
        assert_eq!(a.focus, Focus::Feed);
        assert_eq!(a.editor().lines(), ["unsent"]);
    }
}

#[test]
fn returning_to_subjects_keeps_the_guard_for_a_removed_or_changed_row() {
    for removed in [false, true] {
        let mut a = app(stoppable());
        keys(&mut a, " e");
        select_subject(&mut a, "a");
        ctrl(&mut a, 'j');
        let mut next = a.data.clone();
        if removed {
            next["subjects"]
                .as_array_mut()
                .unwrap()
                .retain(|s| s["id"] != "a");
        } else {
            next["inbox"] = json!([{"id":"update","kind":"unread","subject":"a"}]);
        }
        a.update_snapshot(next);
        ctrl(&mut a, 'j');
        press(&mut a, Esc);
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Tree);
        press(&mut a, if removed { Enter } else { Char('x') });
        assert_eq!(a.info, "Subject changed. Select the item again.");
        assert!(a.preview.is_none() && a.pending_stop.is_none());
    }
}

#[test]
fn a_closed_sidebar_or_changed_view_cannot_reclaim_draft_focus() {
    for toggle in [" e", " f"] {
        let mut a = app(stoppable());
        keys(&mut a, toggle);
        ctrl(&mut a, 'j');
        keys(&mut a, toggle);
        assert!(!a.tree_open && !a.feed);
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Read);

        a.open("a".into());
        press(&mut a, Char('p'));
        keys(&mut a, toggle);
        ctrl(&mut a, 'j');
        ctrl(&mut a, 'k');
        assert_eq!(
            a.focus,
            if toggle == " e" {
                Focus::Tree
            } else {
                Focus::Feed
            }
        );
        ctrl(&mut a, 'j');
        press(&mut a, Char('H'));
        assert_eq!(a.current(), "main");
        ctrl(&mut a, 'j');
        ctrl(&mut a, 'k');
        assert_eq!(a.focus, Focus::Read);
    }
    let mut a = app(stoppable());
    keys(&mut a, " f");
    ctrl(&mut a, 'j');
    keys(&mut a, " e");
    ctrl(&mut a, 'j');
    ctrl(&mut a, 'l');
    assert_eq!(a.focus, Focus::Feed);
    ctrl(&mut a, 'j');
    ctrl(&mut a, 'k');
    assert_eq!(a.focus, Focus::Feed);
}

#[test]
fn horizontal_navigation_never_opens_hidden_panels() {
    use crate::shell::PaneDirection::{Left, Right};
    for (hide, narrow) in [(true, false), (false, true), (true, true)] {
        let mut a = app(json!({}));
        a.tree_open = !hide;
        a.narrow = narrow;
        keys(&mut a, "idraft");
        for (key, direction) in [('h', Left), ('l', Right)] {
            ctrl(&mut a, key);
            assert_eq!(a.pane_move.take(), Some(direction));
            assert_eq!(a.tree_open, !hide);
            assert!(!a.feed && a.inserting());
            assert_eq!(a.editor().lines(), ["draft"]);
        }
    }
}

#[test]
fn visible_panels_take_focus_before_handing_off_to_tmux() {
    use crate::shell::PaneDirection::{Left, Right};
    let mut a = app(json!({}));
    keys(&mut a, " e");
    assert_eq!(a.focus, Focus::Tree);
    keys(&mut a, " f");
    assert_eq!(a.focus, Focus::Feed);
    for (key, focus, handoff) in [
        ('h', Focus::Read, None),
        ('h', Focus::Tree, None),
        ('h', Focus::Tree, Some(Left)),
        ('l', Focus::Read, None),
        ('l', Focus::Feed, None),
        ('l', Focus::Feed, Some(Right)),
        ('h', Focus::Read, None),
    ] {
        ctrl(&mut a, key);
        assert_eq!(a.focus, focus);
        assert_eq!(a.pane_move.take(), handoff);
        assert!(a.feed && a.tree_open);
    }
    keys(&mut a, " e f");
    assert!(!a.tree_open && !a.feed);
    ctrl(&mut a, 'h');
    assert_eq!(a.pane_move.take(), Some(Left));
    ctrl(&mut a, 'l');
    assert_eq!(a.pane_move.take(), Some(Right));
    keys(&mut a, " e f");
    a.open("s".into());
    for (key, direction) in [('h', Left), ('l', Right)] {
        ctrl(&mut a, key);
        assert_eq!(a.pane_move.take(), Some(direction));
        assert_eq!(a.focus, Focus::Read);
        assert_eq!(a.current(), "s");
    }
}

#[test]
fn closing_pinned_tabs_follows_the_neighbor_and_restores_parked_state() {
    let mut a = app(json!({"subjects":[{"id":"a"},{"id":"b"},{"id":"c"}],
        "runs":[{"id":"r","subject":"b","status":"running"}],
        "entries":[{"subject":"b","role":"You","text":"before\nafter"}]}));
    let original = a.data.clone();
    for id in ["a", "b", "c"] {
        a.open(id.into());
        press(&mut a, Char('p'));
    }
    keys(&mut a, "H");
    assert_eq!(a.current(), "b");
    screen(&a, 120);
    keys(&mut a, "kiunsent");
    let request = a.request().unwrap();
    press(&mut a, Esc);
    a.feed_target = Some("r".into());
    keys(&mut a, " bd");
    assert_eq!(a.current(), "c");
    assert_eq!(a.focus, Focus::Read);
    assert!(a.feed_target.is_none() && a.shortcuts.is_none());
    assert_eq!(a.tabs.len(), 3);
    keys(&mut a, " bd");
    assert_eq!(a.current(), "a");
    keys(&mut a, " bd");
    assert_eq!(a.current(), "main");
    assert_eq!(a.tabs.len(), 1);
    assert_eq!(a.data, original);
    a.open("b".into());
    assert!(a.preview.is_some());
    screen(&a, 120);
    keys(&mut a, "yy");
    assert_eq!(a.clipboard.take().as_deref(), Some("before"));
    assert_eq!(a.request().unwrap(), request);
    press(&mut a, Char('p'));
    assert_eq!(a.tabs.len(), 2);
    assert!(!a.parked.contains_key("b"));
}

#[test]
fn tab_shortcuts_require_a_pinned_tab_and_respect_escape_and_insert() {
    let mut a = app(json!({}));
    a.open("a".into());
    keys(&mut a, "pH bd");
    assert_eq!(a.current(), "main");
    assert_eq!(a.tabs.len(), 2);
    assert!(a.shortcuts.is_some());
    assert!(!screen(&a, 120).contains("bTabs"));
    press(&mut a, Esc);
    keys(&mut a, "L");
    a.open("b".into());
    keys(&mut a, " bd");
    assert_eq!(a.current(), "b");
    assert_eq!(a.tabs.len(), 2);
    press(&mut a, Esc);
    assert!(a.preview.is_some());
    press(&mut a, Esc);
    keys(&mut a, "i bd");
    assert_eq!(a.editor().lines(), [" bd"]);
    press(&mut a, Esc);
    keys(&mut a, " ");
    assert!(screen(&a, 120).contains("bTabs"));
    keys(&mut a, "b?ef");
    ctrl(&mut a, 'h');
    assert!(screen(&a, 80).contains("Closecurrenttab"));
    assert!(a.pane_move.is_none() && !a.feed && !a.tree_open);
    press(&mut a, Esc);
    assert!(a.shortcuts.is_none());
    assert_eq!(a.current(), "a");
    assert_eq!(a.editor().lines(), [" bd"]);
    keys(&mut a, " b?d");
    assert_eq!(a.current(), "main");
    assert!(a.shortcuts.is_none());
}

#[test]
fn enter_displays_one_muted_cursor_in_preview_and_pinned_readers() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"logs","cwd":"/tmp"}],
        "runs":[{"id":"r","subject":"s","status":"completed"}],
        "entries":[{"subject":"s","role":"You","text":"Question"},
                   {"subject":"s","role":"Architect","text":"**AB** (answer)"}]
    }));
    let verify = |a: &App, expected: &str| {
        let mut t = Terminal::new(TestBackend::new(120, 30)).unwrap();
        t.draw(|f| view::render(f, a)).unwrap();
        let cells = &t.backend().buffer().content;
        let cursors: Vec<_> = cells
            .iter()
            .filter(|c| c.bg == crate::theme::CURSOR)
            .map(|c| c.symbol())
            .collect();
        assert_eq!(cursors, [expected]);
        assert!(!cells.iter().any(|c| c.bg == crate::theme::OK));
    };
    keys(&mut a, " e");
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    verify(&a, "A");
    keys(&mut a, "lv");
    verify(&a, "B");
    assert!(screen(&a, 120).contains("VISUAL"));
    press(&mut a, Esc);
    keys(&mut a, "p");
    verify(&a, "B");
    keys(&mut a, "H");
    ctrl(&mut a, 'h');
    press(&mut a, Enter);
    assert!(a.preview.is_none());
    verify(&a, "B");
    keys(&mut a, "yi(");
    assert_eq!(a.clipboard.take().as_deref(), Some("answer"));
    press(&mut a, Enter);
    verify(&a, "B");
    assert_eq!(a.draft().expanded.as_deref(), Some("r"));
}

#[test]
fn empty_preview_has_a_cursor_and_new_entries_replace_the_placeholder() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"Empty session"}]}));
    a.open("s".into());
    let mut t = Terminal::new(TestBackend::new(80, 24)).unwrap();
    t.draw(|f| view::render(f, &a)).unwrap();
    assert!(
        t.backend()
            .buffer()
            .content
            .iter()
            .any(|c| c.symbol() == "P" && c.bg == crate::theme::CURSOR)
    );
    a.data["entries"] = json!([{"subject":"s","role":"You","text":"First line\n\nThird line"}]);
    t.draw(|f| view::render(f, &a)).unwrap();
    keys(&mut a, "k");
    t.draw(|f| view::render(f, &a)).unwrap();
    assert!(
        t.backend()
            .buffer()
            .content
            .iter()
            .any(|c| c.symbol() == " " && c.bg == crate::theme::CURSOR)
    );
    keys(&mut a, "kyy");
    assert_eq!(a.clipboard.take().as_deref(), Some("First line"));
}

#[test]
fn version_yields_to_tabs_and_help_shows_the_compiled_revision() {
    let mut a = app(json!({}));
    let version = concat!("v", env!("CARGO_PKG_VERSION"));
    let header = screen(&a, 120);
    assert!(header.contains(&format!("Aeolus{version}{}", env!("AEOLUS_SUFFIX"))));
    let narrow = screen(&a, 44);
    assert!(!narrow.contains(version));
    assert!(narrow.contains("Console") && narrow.contains("Running0"));
    press(&mut a, Char(' '));
    press(&mut a, Char('h'));
    let help = screen(&a, 100);
    assert!(help.contains(concat!(
        "Commit",
        env!("AEOLUS_REVISION"),
        env!("AEOLUS_SUFFIX")
    )));
    assert!(help.contains(concat!("License", env!("CARGO_PKG_LICENSE"))));
}

#[test]
fn queued_subject_names_the_workspace_holder_in_details() {
    let mut a = app(json!({
      "subjects":[{"id":"a","cwd":"/sample","title":"Index"},{"id":"b","title":"Review"}],
      "runs":[{"id":"owner","subject":"a","status":"uncertain","cancel":true,"activityAt":123,"progress":"Read"},
              {"id":"next","subject":"b","status":"queued","blockedBy":["owner"]}]
    }));
    a.open("b".into());
    assert!(screen(&a, 120).contains("Waitingforworkspace"));
    press(&mut a, Enter);
    assert!(screen(&a, 120).contains("BlockedbyIndex·Needsreview·/sample·owner"));
    a.open("a".into());
    press(&mut a, Enter);
    let text = screen(&a, 120);
    assert!(text.contains("Lastactivity") && text.contains("Read"));
}

#[test]
fn details_show_the_next_inactivity_check_and_an_unavailable_inspection() {
    let now = crate::transcript::now_ms();
    let run = |supervision: serde_json::Value| {
        json!({"subjects":[{"id":"s","title":"Job"}],"runs":[
          {"id":"p","subject":"s","status":"delegated","child":"c"},
          {"id":"c","subject":"s","parent":"p","status":"running","attempt":"a","category":"code","executor":"pi","supervision":supervision}]})
    };
    let mut a = app(run(
        json!({"attempt":"a","checkAt":now + 8 * 3_600_000 - 1,"checkReason":"planned"}),
    ));
    a.open("s".into());
    let _ = screen(&a, 120);
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(1))
    );
    press(&mut a, Enter);
    assert!(screen(&a, 120).contains("Nextplannedcheckin8h"));
    a.data = run(
        json!({"attempt":"a","startedAt":now,"hardLimitMs":900_000,"checkAt":now+8*3_600_000,"checkReason":"planned"}),
    );
    assert!(screen(&a, 120).contains("Hardlimit15mbeforecheck"));
    a.data = run(json!({"attempt":"a","startedAt":now,"hardLimitMs":900_000,"checkAt":now+30_000}));
    assert!(!screen(&a, 120).contains("beforecheck"));
    a.data = run(
        json!({"attempt":"a","checkAt":now + 300_000,"unavailable":{"reason":"Restricted inspection is not available","retryAt":now + 300_000}}),
    );
    assert!(
        screen(&a, 120)
            .contains("Inspectionunavailable·Restrictedinspectionisnotavailable·nexttryin5m")
    );
    a.data = run(json!({"attempt":"a","paused":true}));
    assert!(screen(&a, 120).contains("Automaticcheckspaused"));
    // A record for an earlier attempt is not shown.
    a.data = run(json!({"attempt":"old","checkAt":now + 60_000}));
    assert!(!screen(&a, 120).contains("check"));
}

#[test]
fn spans_round_up_to_the_largest_readable_unit() {
    use crate::transcript::span;
    assert_eq!(span(0), "0s");
    assert_eq!(span(59_001), "1m");
    assert_eq!(span(3_600_000), "1h");
    assert_eq!(span(8 * 3_600_000 + 5 * 60_000), "8h 5m");
}

#[test]
fn recovery_requires_a_current_run_and_explicit_confirmation() {
    let mut a = app(
        json!({"runs":[{"id":"old","subject":"s","status":"uncertain","issue":"worker_lost"}]}),
    );
    a.open("s".into());
    press(&mut a, Char('i'));
    a.paste("do not lose this");
    press(&mut a, Enter);
    assert!(a.info.contains("Draft kept"));
    press(&mut a, Esc);
    let review = |a: &mut App| {
        press(a, Char(' '));
        assert!(screen(a, 110).contains("Reviewinterruptedrun"));
        press(a, Char('r'));
        assert!(screen(a, 110).contains("releasestheworkspace"));
    };
    review(&mut a);
    assert!(!screen(&a, 110).contains("Theclientisstillrunning"));
    press(&mut a, Esc);
    assert!(a.recovery.is_none());
    // The worker is lost, but its client still works.
    a.data["runs"][0]["clientAlive"] = json!(true);
    assert!(screen(&a, 110).contains("Stillrunning,connectionlost·Spacertoinspect"));
    review(&mut a);
    assert!(screen(&a, 110).contains("Theclientisstillrunning"));
    press(&mut a, Esc);
    review(&mut a);
    a.data["runs"][0]["attempt"] = json!("changed-attempt");
    assert!(screen(&a, 110).contains("Runchanged"));
    press(&mut a, Char('Y'));
    assert!(a.info.contains("Run changed"));
    review(&mut a);
    a.online = false;
    press(&mut a, Char('Y'));
    assert!(a.info.contains("Offline"));
    assert_eq!(a.draft().text.lines(), ["do not lose this"]);
}

#[test]
fn delegation_keeps_one_activity_row_and_exposes_child_recovery_and_review() {
    let mut a = app(json!({
      "subjects":[{"id":"s","title":"Build"}],
      "runs":[{"subject":"s","id":"root","status":"delegated","child":"job"},
        {"subject":"s","id":"job","parent":"root","executor":"worker","category":"code","status":"uncertain","result":"Missing receipt","progress":"Build step","question":"Stale question"}]
    }));
    a.feed = true;
    assert_eq!(crate::feed::rows(&a.data, "main").len(), 1);
    let feed = screen(&a, 140);
    assert!(feed.contains("Buildstep") && !feed.contains("Stalequestion"));
    assert!(feed.contains("Needsreview") && feed.contains("Missingreceipt"));
    a.open("s".into());
    let _ = screen(&a, 140);
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(1))
    );
    press(&mut a, Enter);
    let details = screen(&a, 140);
    assert!(details.contains("Executorworker·code·parentroot") && details.contains("Spacer"));
    a.data["runs"][1]["status"] = json!("waiting_quota");
    assert!(screen(&a, 140).contains("Waitingforexecutor"));
    assert!(a.request().unwrap_err().contains("Waiting for executor"));
    a.data["runs"][1]["executor"] = Value::Null;
    a.data["runs"][1]["executorRoute"] = json!({"route":"development","model":"compact"});
    assert!(screen(&a, 140).contains("Routedevelopment·compact·code·parentroot"));
    a.data["runs"][1]["executor"] = json!("worker");
    a.data["runs"][1]["executorTarget"] =
        json!({"platform":"primary","model":"code","modelId":"native-id"});
    a.data["runs"][1]["executorDecision"] = json!({"reason":"fallback model"});
    assert!(screen(&a, 140).contains("primary·code→native-id·fallbackmodel"));
    a.data["runs"][1]["quotaWait"] = json!({"selector":"pending"});
    assert!(screen(&a, 140).contains("Selectingexecutor"));
    a.data["runs"][1]["quotaWait"] = json!({"selector":"paused","checkAt":1});
    a.data["runs"][1]["executorDecision"] = json!({"reason":"emergency","emergency":true,"trial":true,"selected":true,"explanation":"Least busy"});
    let selected = screen(&a, 140);
    assert!(selected.contains("Nextselectionin0s"));
    assert!(selected.contains("emergencyallowance·recoverytrial"));
    assert!(selected.contains("Localselector·Leastbusy"));
    a.data["runs"][1]["status"] = json!("completed");
    a.data["runs"][0]["status"] = json!("queued");
    a.data["runs"][0]["review"] = json!("report");
    assert!(screen(&a, 140).contains("Reviewqueued"));
    a.data["runs"][0]["status"] = json!("running");
    a.data["runs"][1]["reviewStartedAt"] = json!(123);
    let reviewing = screen(&a, 140);
    assert!(reviewing.contains("Reviewing") && reviewing.contains("Architectreviewstarted"));
}

#[test]
fn wrapped_text_objects_and_visual_line_navigation() {
    use crate::reader::{Action, Reader};
    let mut reader = Reader::default();
    for (text, keys, want) in [
        ("one  two", "0eeyiw", "two"),
        ("'it\\'s'", "0yi'", "it\\'s"),
        ("`code`", "0yi`", "code"),
        ("() (second) (last)", "0yi(", "second"),
        ("(first\nnext\n)", "gg0yi(", "first\nnext"),
    ] {
        let lines: Vec<_> = text.split('\n').map(ratatui::text::Line::from).collect();
        reader.sync(&lines, &vec![], 4);
        let action = keys.chars().fold(Action::Pass, |_, c| reader.key(Char(c)));
        assert!(matches!(action,Action::Copy(ref s) if s==want), "{keys}");
    }
    reader.sync(&["".into()], &vec![], 4);
    for c in "yiwyy".chars() {
        reader.key(Char(c));
    }
    let lines = ["abcdefghijkl".into()];
    reader.sync(&lines, &vec![], 3);
    reader.key(Char('V'));
    assert_eq!(reader.mode(), "VISUAL LINE");
    reader.key(Char('V'));
    let mut terminal = Terminal::new(TestBackend::new(3, 1)).unwrap();
    for c in "Gk0fz".chars() {
        reader.key(Char(c));
        terminal
            .draw(|f| reader.paint(f, f.area(), &lines, true, crate::theme::OK))
            .unwrap();
    }
}

#[test]
fn draft_motion_and_empty_panels() {
    let mut a = app(json!({}));
    a.paste("one two\nthree\nfour");
    for c in "khjl$bwkkdddd".chars() {
        press(&mut a, Char(c));
    }
    assert_eq!(a.editor().lines(), &["four"]);
    for c in " n".chars() {
        press(&mut a, Char(c));
    }
    assert!(screen(&a, 110).contains("Nopendingitems"));
    press(&mut a, Esc);
    a.open("s".into());
    press(&mut a, Char('L'));
    assert_eq!(a.current(), "main");
    a.feed = true;
    a.focus = Focus::Feed;
    for k in [Up, Down, Enter, Char(' '), Char('f')] {
        press(&mut a, k);
    }
    assert!(!a.feed);
    a.focus = Focus::Tree;
    a.tree_open = true;
    press(&mut a, Enter);
    a.data = json!({"subjects":[{"id":"x","title":"First"},{"id":"y","title":"Second"}]});
    assert!(screen(&a, 140).contains("Second"));
}

#[test]
fn private_drafts_bind_retries_and_questions_across_restarts() {
    use std::{
        fs,
        os::unix::fs::{DirBuilderExt, MetadataExt, symlink},
    };
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let start = || {
        let mut a = App::default();
        a.enable_drafts(&state);
        a.open("main".into());
        a
    };
    let mut a = start();
    let mut stale = start();
    a.paste("line one\nsecond 🦀");
    let request = a.request().unwrap();
    a.save().unwrap();
    let path = state.join("drafts/draft-main.json");
    assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
    stale.paste("stale");
    assert!(stale.save().unwrap_err().contains("another client"));
    assert!(stale.info.contains("another client"));
    a.data = json!({"runs":[{"id":"r","subject":"s","status":"waiting","questionId":"q"}]});
    a.open("s".into());
    press(&mut a, Char('i'));
    a.paste("old answer");
    let mut b = start();
    assert_eq!(b.request().unwrap(), request);
    b.paste("!");
    assert_ne!(b.request().unwrap(), request);
    b.open("s".into());
    assert_eq!(b.editor().lines(), &["old answer"]);
    assert!(b.request().unwrap_err().contains("changed"));
    b.open("main".into());
    ctrl(&mut b, 'j');
    for c in "dddd".chars() {
        press(&mut b, Char(c));
    }
    assert!(!path.exists());
    symlink("/dev/null", &path).unwrap();
    assert!(start().info.contains("unsafe"));
    fs::remove_file(&path).unwrap();
    fs::write(&path, "invalid").unwrap();
    fs::set_permissions(&path, std::os::unix::fs::PermissionsExt::from_mode(0o600)).unwrap();
    let mut bad = start();
    assert!(bad.info.contains("Cannot restore"));
    bad.paste("retain corrupt file");
    assert_eq!(fs::read_to_string(&path).unwrap(), "invalid");
    for doc in [
        json!({"text":["answer"]}),
        json!({"text":[],"retry":["mainstage/send",{}]}),
    ] {
        fs::write(&path, doc.to_string()).unwrap();
        assert!(start().info.contains("invalid draft"));
    }
    bad.open("../escape".into());
    assert!(bad.info.contains("invalid subject"));
    fs::set_permissions(
        state.join("drafts"),
        std::os::unix::fs::PermissionsExt::from_mode(0o755),
    )
    .unwrap();
    assert!(start().info.contains("unsafe draft directory"));
    fs::set_permissions(&state, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    assert!(start().info.contains("unsafe state directory"));
    fs::remove_dir_all(&state).unwrap();
}

#[test]
fn subject_headers_identify_the_bound_architect() {
    let mut a = app(json!({"subjects":[{"id":"s","adapter":"claude","title":"Existing"}]}));
    a.open("s".into());
    assert!(screen(&a, 110).contains("Existing·claude"));
}
#[test]
fn large_yanks_missing_blockers_and_cancelled_rows() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Target"}],
        "runs":[{"id":"r","subject":"s","status":"cancelled","ended":1,"blockedBy":["gone"]}],
        "entries":[{"subject":"s","role":"Delegated task","text":"inspect"}]
    }));
    assert_eq!(
        crate::transcript::state(&json!({"status":"invalid"})),
        "Needs review"
    );
    a.feed = true;
    ctrl(&mut a, 'l');
    assert!(screen(&a, 140).contains("NORMALActivity"));
    assert_eq!(
        crate::transcript::elapsed(&json!({"started":1000,"ended":3300})),
        "2s"
    );
    a.open("s".into());
    press(&mut a, Enter);
    let rendered = screen(&a, 140);
    assert!(rendered.contains("Delegatedtask") && rendered.contains("Cancelled"));
    let lines = [ratatui::text::Line::from("🦀".repeat(262145))];
    a.draft_mut().reader.get_mut().sync(&lines, &vec![], 120);
    for c in "yy".chars() {
        press(&mut a, Char(c));
    }
    assert!(a.info.contains("1 MiB"));
    assert!(a.clipboard.is_none());
    a.open("main".into());
    ctrl(&mut a, 'j');
    a.paste("line\n");
    for c in "dd".chars() {
        press(&mut a, Char(c));
    }
    assert_eq!(a.editor().lines(), &["line"]);
}

#[test]
fn invalid_draft_directory_reports_storage_failure() {
    use std::{fs, os::unix::fs::DirBuilderExt};
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let mut a = app(json!({}));
    a.drafts = Some(state.join("a".repeat(256)));
    a.paste("check");
    assert!(a.save().unwrap_err().contains("Draft not saved"));
    fs::remove_dir_all(state).unwrap();
}

#[test]
fn interrupt_quits_from_insert_without_submitting() {
    let mut a = app(json!({}));
    press(&mut a, Char('i'));
    a.paste("unsent");
    assert!(a.key(KeyEvent::new(Char('c'), KeyModifiers::CONTROL)));
    assert_eq!(a.editor().lines(), &["unsent"]);
}

#[test]
fn quota_overlay_handles_loading_offline_and_native_windows() {
    let mut a = app(json!({}));
    press(&mut a, Char(' '));
    assert!(screen(&a, 125).contains("uUsage"));
    press(&mut a, Char('u'));
    assert!(screen(&a, 125).contains("Checkingquota"));
    a.receive_quota(Err("not found".into()), std::time::Instant::now());
    assert!(screen(&a, 125).contains("Restartthedaemon"));
    press(&mut a, Char('r'));
    assert!(a.quota.is_none());
    a.receive_quota(Err("Disconnected".into()), std::time::Instant::now());
    assert!(screen(&a, 125).contains("Disconnected"));
    let now = crate::transcript::now_ms();
    a.receive_quota(
        Ok(json!({
            "claude":{"state":"unknown","checkedAt":now,"windows":[]},
            "codex":{"state":"available","checkedAt":now,"windows":[
                {"minutes":300,"usedPercent":48,"resetsAt":now/1000+7200},
                {"minutes":10080,"usedPercent":54,"resetsAt":now/1000+200000}
            ]}
        })),
        std::time::Instant::now(),
    );
    for width in [35, 55, 125] {
        let v = screen(&a, width);
        for x in [
            "Claudenocurrentdata",
            "Codexavailable",
            "52%left",
            "46%left",
            "2h0m",
            "2d7h",
        ] {
            assert!(v.contains(x), "{x} at {width}");
        }
    }
    a.quota = Some(
        json!({"claude":{"state":"exhausted","checkedAt":now,"windows":[{"minutes":60,"usedPercent":99.5,"resetsAt":now/1000+300},{}]},"codex":{"state":"unknown","checkedAt":now}}),
    );
    let v = screen(&a, 125);
    for x in [
        "Claudeexhausted",
        "0.5%left",
        "resetsin5m",
        "Codexnocurrentdata",
    ] {
        assert!(v.contains(x), "{x}");
    }
    for (at, reset) in [(1, now / 1000 + 60), (now, 1)] {
        a.quota = Some(
            json!({"codex":{"state":"available","checkedAt":at,"windows":[{"resetsAt":reset,"usedPercent":10}]}}),
        );
        let v = screen(&a, 125);
        if at == 1 {
            assert!(v.contains("cached") && v.contains("90%left"));
        } else {
            assert!(v.contains("reset·refresh") && !v.contains("90%left"));
        }
    }
    press(&mut a, Esc);
    assert!(a.overlay.is_empty());
    press(&mut a, Char(' '));
    press(&mut a, Char('q'));
    assert!(a.overlay.is_empty());
    assert!(a.shortcuts.is_some());
}

#[test]
fn usage_prefetches_and_reopens_without_throwing_away_the_snapshot() {
    use std::time::{Duration, Instant};
    let mut a = app(json!({}));
    let now = Instant::now();
    let at = |seconds| now + Duration::from_secs(seconds);
    let snapshot = json!({"codex":{"state":"available","checkedAt":crate::transcript::now_ms(),"windows":[{"usedPercent":16}]}});
    a.online = false;
    assert!(!a.poll_quota(now));
    press(&mut a, Char(' '));
    press(&mut a, Char('u'));
    assert!(screen(&a, 80).contains("Daemonoffline"));
    press(&mut a, Esc);
    a.online = true;
    assert!(a.poll_quota(now));
    assert!(!a.poll_quota(now));
    a.receive_quota(Ok(snapshot.clone()), now);
    assert!(!a.poll_quota(at(59)));
    assert!(a.poll_quota(at(60)));
    a.receive_quota(Ok(snapshot.clone()), at(60));
    for _ in 0..2 {
        press(&mut a, Char(' '));
        press(&mut a, Char('u'));
        assert!(screen(&a, 80).contains("84%left"));
        assert!(!a.poll_quota(at(74)));
        press(&mut a, Esc);
    }
    press(&mut a, Char(' '));
    press(&mut a, Char('u'));
    assert!(a.poll_quota(at(75)));
    assert!(screen(&a, 80).contains("84%left"));
    a.receive_quota(Err("timeout".into()), at(75));
    let v = screen(&a, 80);
    assert!(v.contains("Refreshfailed") && v.contains("84%left"));
    assert!(!a.poll_quota(at(79)));
    assert!(a.poll_quota(at(80)));
    a.receive_quota(Ok(snapshot.clone()), at(80));
    press(&mut a, Char('r'));
    assert!(a.poll_quota(at(81)));
    press(&mut a, Char('r'));
    assert!(!a.poll_quota(at(81)));
    assert!(screen(&a, 80).contains("84%left"));
    a.receive_quota(Ok(snapshot), at(81));
    assert!(!a.poll_quota(at(82)));
    a.online = false;
    assert!(screen(&a, 80).contains("Offline·lastsnapshot"));
}

#[test]
fn usage_frames_follow_the_daemon_list_and_keep_shortcuts_on_their_own_row() {
    let mut a = app(json!({"architects":["other","codex"]}));
    a.overlay = "Architect quota".into();
    let now = crate::transcript::now_ms();
    a.quota = Some(
        json!({"codex":{"state":"available","checkedAt":now,"windows":[{"minutes":300,"usedPercent":21,"resetsAt":now/1000+600}]},"other":{"state":"available","checkedAt":now-22000}}),
    );
    let v = screen(&a, 100);
    assert!(
        v.find("OtheravailableUpdated22sago").unwrap()
            < v.find("CodexavailableUpdatedjustnow").unwrap()
    );
    assert!(!v.contains("Claude"));
    assert_eq!(
        v.split_once("╭Usage")
            .unwrap()
            .1
            .split_once("RallEscclose")
            .unwrap()
            .0
            .matches('╭')
            .count(),
        2
    );
    let reset = v.find("resetsin10m").unwrap();
    let footer = v.find("RallEscclose").unwrap();
    assert!(v[reset..footer].contains('╯'));
    a.quota = Some(json!({"codex":{"state":"available","checkedAt":now}}));
    let v = screen(&a, 100);
    assert_eq!(
        v.split_once("╭Usage")
            .unwrap()
            .1
            .split_once("RallEscclose")
            .unwrap()
            .0
            .matches('╭')
            .count(),
        1
    );
    assert!(!v.contains("Other"));
}

#[test]
fn usage_distinguishes_both_agy_pools_from_the_claude_subscription() {
    let mut a = app(json!({"architects":["agy","claude","codex"]}));
    a.overlay = "Architect quota".into();
    let now = crate::transcript::now_ms();
    a.quota = Some(json!({
        "codex":{"state":"available","checkedAt":now,"windows":[{"minutes":300,"usedPercent":48}]},
        "agy":{"state":"exhausted","checkedAt":now,"windows":[{"minutes":300,"usedPercent":100}],
            "groups":[
                {"name":"Gemini","state":"available","checkedAt":now,"windows":[
                    {"minutes":300,"usedPercent":7},{"minutes":10080,"usedPercent":30}]},
                {"name":"Claude / GPT","state":"exhausted","checkedAt":now,"windows":[
                    {"minutes":300,"usedPercent":100},{"minutes":10080,"usedPercent":1}]}
            ]},
        "claude":{"state":"available","checkedAt":now,"windows":[{"minutes":300,"usedPercent":38}]}
    }));
    for width in [110, 48] {
        let frame = screen(&a, width);
        let (_, groups) = frame.split_once("Agy·Gemini").expect(&frame);
        let (first, rest) = groups.split_once("Agy·Claude/GPT").expect(&frame);
        let (second, last) = rest.split_once("Claudeavailable").expect(&frame);
        assert!(
            first.contains("available") && first.contains("93%left") && first.contains("70%left")
        );
        assert!(
            second.contains("exhausted") && second.contains("0%left") && second.contains("99%left")
        );
        assert!(last.contains("62%left"));
        assert!(last.contains("Codexavailable") && last.contains("52%left"));
        assert_eq!(frame.matches("5h").count(), 4);
        assert_eq!(frame.matches("7d").count(), 2);
    }
    let mut t = Terminal::new(TestBackend::new(47, 9)).unwrap();
    let mut seen = String::new();
    for _ in 0..24 {
        t.draw(|f| view::render(f, &a)).unwrap();
        seen.extend(t.backend().buffer().content.iter().map(|c| c.symbol()));
        press(&mut a, Char('j'));
    }
    for label in [
        "Agy · Gemini",
        "Agy · Claude / GPT",
        "Claude ",
        "Codex",
        "52% left",
    ] {
        assert!(seen.contains(label), "{label}");
    }
    press(&mut a, Char('k'));
}

#[test]
fn disabling_quota_closes_usage_and_suspends_prefetch() {
    let mut a = app(json!({}));
    a.online = true;
    press(&mut a, Char(' '));
    press(&mut a, Char('u'));
    assert_eq!(a.overlay, "Architect quota");
    a.data = json!({"quotaEnabled":false});
    let now = std::time::Instant::now();
    assert!(!a.poll_quota(now));
    assert!(a.overlay.is_empty());
    press(&mut a, Char(' '));
    assert!(!screen(&a, 80).contains("Usage"));
    press(&mut a, Char('u'));
    assert!(a.overlay.is_empty());
    a.data["quotaEnabled"] = json!(true);
    assert!(a.poll_quota(now));
}

#[test]
fn quota_wait_keeps_the_run_cancellable_and_the_draft_unsent() {
    let mut a = app(json!({
      "subjects":[{"id":"s","title":"Project"}],
      "runs":[{"id":"r","subject":"s","status":"waiting_quota","quotaWait":{"checkAt":1},"started":10}]
    }));
    a.open("s".into());
    assert_eq!(a.active("s").unwrap()["id"], "r");
    assert!(screen(&a, 120).contains("Waitingforquota"));
    press(&mut a, Enter);
    assert!(screen(&a, 120).contains("Nextquotacheckin0s"));
    a.data["runs"][0]["quotaWait"]["availability"] = json!("unknown");
    for width in [60, 120] {
        let screen = screen(&a, width);
        assert!(
            screen.contains("Waitingforarchitectavailability")
                && screen.contains("Nextquotacheckin0s"),
            "{screen}"
        );
    }
    a.data["runs"][0]["quotaWait"]["availability"] = json!("setup");
    assert!(screen(&a, 120).contains("Checkarchitectsign-inandconfiguration"));
    a.data["runs"][0]["quotaWait"] = json!({});
    assert!(screen(&a, 120).contains("Waitingforfreshquotaevidence"));
    press(&mut a, Char('i'));
    a.paste("keep this");
    assert!(a.request().unwrap_err().contains("Draft kept"));
    a.data["runs"][0]["status"] = json!("completed");
    let (path, body) = a.request().unwrap();
    assert_eq!(path, "subjects/s/send");
    assert_eq!(body["text"], "keep this");
}

#[test]
fn inbox_counts_messages_and_seeks_a_specific_reply_after_reordering() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Project"}],
        "runs":[{"subject":"s","status":"running"}],
        "entries":[
            {"id":"console","subject":"main","role":"Console","text":"One thought"},
            {"id":"old","subject":"s","role":"Architect","text":"First finding"},
            {"id":"new","subject":"s","role":"Architect","text":"Later finding"}
        ],
        "inbox":[
            {"id":"console","subject":"main","kind":"unread","text":"One thought"},
            {"id":"old","subject":"s","kind":"unread","text":"First finding"},
            {"id":"new","subject":"s","kind":"unread","text":"Later finding"}
        ]
    }));
    keys(&mut a, " e");
    let t = screen(&a, 140);
    assert!(
        t.contains("Needsyou0")
            && t.contains("Unread3")
            && t.contains("Running1")
            && t.contains("Project2unread●"),
        "{t}"
    );
    keys(&mut a, " nj");
    let t = screen(&a, 44);
    assert!(t.contains("Firstfinding") && t.contains("Laterfinding"));
    assert_eq!(a.take_read(), None);
    a.data["inbox"].as_array_mut().unwrap().swap(1, 2);
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(a.preview.is_some());
    assert_eq!(a.take_read(), None);
    assert_eq!(seen(&mut a, 80).unwrap().0, "inbox/old/read");
    keys(&mut a, "jyy");
    assert_eq!(a.clipboard.take().unwrap(), "First finding");
    screen(&a, 120);
    assert_eq!(a.take_read(), None);
    keys(&mut a, "p n");
    press(&mut a, Enter);
    assert_eq!(seen(&mut a, 120).unwrap().0, "inbox/console/read");
    assert_eq!(a.current(), "main");
    keys(&mut a, " nj");
    press(&mut a, Enter);
    assert_eq!(seen(&mut a, 120).unwrap().0, "inbox/new/read");
    assert!(a.preview.is_none());
    assert_eq!(a.current(), "s");
}
#[test]
fn stale_inbox_selection_never_opens_another_item_or_acknowledges_a_question() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Pending"}],
        "inbox":[{"id":"old","subject":"s","kind":"question"},{"id":"q","subject":"s","kind":"question"}],
        "entries":[{"id":"q","subject":"s","role":"Architect","text":"Which destination?"}]
    }));
    keys(&mut a, " n");
    a.data["inbox"].as_array_mut().unwrap().remove(0);
    press(&mut a, Enter);
    assert_eq!(a.current(), "main");
    assert_eq!(a.overlay, "Inbox");
    press(&mut a, Enter);
    assert_eq!(seen(&mut a, 80), None);
    assert_eq!(a.current(), "s");
    for (kind, resolve, online) in [("review", true, true), ("unread", false, false)] {
        a.data["inbox"][0]["kind"] = json!(kind);
        a.data["inbox"][0]["requiresResolution"] = json!(resolve);
        a.online = online;
        keys(&mut a, " n");
        press(&mut a, Enter);
        assert_eq!(seen(&mut a, 80), None);
    }
}

fn prompt_app(form: Value) -> App {
    app(json!({
        "entries":[{"subject":"main","run":"one","role":"Console","text":"Select targets","id":"item"}],
        "exchanges":[{"id":"one","text":"Offer targets","status":"done"}],
        "inbox":[{"id":"item","subject":"main","kind":"question","questionId":"question","form":form}]
    }))
}

#[test]
fn choice_dialog_uses_stable_indices_and_reuses_only_an_identical_retry() {
    let mut a = prompt_app(json!({"choices":["Core","Terminal"],"multiple":true}));
    keys(&mut a, " n");
    press(&mut a, Enter);
    assert!(screen(&a, 64).contains("Spacetoggle"));
    press(&mut a, Enter);
    assert!(screen(&a, 64).contains("atleastone"));
    keys(&mut a, " j ");
    let p = a.prompt.as_mut().unwrap();
    let first = p.request(Enter).unwrap();
    assert_eq!(first.0, "inbox/item/answer");
    assert_eq!(first.1["choices"], json!([0, 1]));
    assert_eq!(first, p.request(Enter).unwrap());
    press(&mut a, Char(' '));
    let changed = a.prompt.as_mut().unwrap().request(Enter).unwrap();
    assert_ne!(first.1["requestId"], changed.1["requestId"]);
    a.online = false;
    press(&mut a, Enter);
    assert!(screen(&a, 55).contains("Offline"));
    a.data["inbox"][0]["questionId"] = json!("other");
    assert!(screen(&a, 55).contains("Questionchanged"));
    press(&mut a, Enter);
    assert!(a.prompt.is_none());
    assert!(a.info.contains("changed"));
    let mut a = prompt_app(json!({"choices":["Core","Terminal"]}));
    ctrl(&mut a, 'k');
    screen(&a, 60);
    press(&mut a, Enter);
    keys(&mut a, "ji");
    screen(&a, 64);
    assert!(!a.inserting());
    assert_eq!(
        a.prompt.as_mut().unwrap().request(Enter).unwrap().1["choices"],
        json!([1])
    );
    press(&mut a, Esc);
    assert!(a.prompt.is_none());
    assert_eq!(a.inbox().len(), 1);
}

#[test]
fn custom_console_answer_cannot_be_sent_to_a_later_question_or_overwrite_a_draft() {
    let mut a = prompt_app(json!({"choices":["Core","Terminal"],"custom":true}));
    keys(&mut a, " n");
    press(&mut a, Enter);
    press(&mut a, Char('i'));
    assert!(a.inserting());
    a.paste("Other");
    let (path, b) = a.request().unwrap();
    assert_eq!(path, "inbox/item/answer");
    assert_eq!(b["questionId"], "question");
    assert_eq!(b["text"], "Other");
    a.data["inbox"][0]["questionId"] = json!("other");
    assert!(a.request().is_err());
    press(&mut a, Esc);
    keys(&mut a, " n");
    press(&mut a, Enter);
    press(&mut a, Char('i'));
    assert!(screen(&a, 64).contains("existingdraft"));
    assert_eq!(a.editor().lines(), ["Other"]);
    press(&mut a, Esc);
    ctrl(&mut a, 'j');
    keys(&mut a, "dd");
    assert!(!a.addressing());
}

#[test]
fn approval_requires_the_displayed_confirmation_and_is_never_the_enter_default() {
    let mut a = prompt_app(Value::Null);
    a.data["inbox"][0]["kind"] = json!("confirmation");
    a.data["entries"][0]["text"] = json!("A line of context\n".repeat(45) + "Last detail");
    keys(&mut a, " n");
    press(&mut a, Enter);
    let s = screen(&a, 50);
    assert!(s.contains("Yapprove") && s.contains("Ndecline"));
    press(&mut a, Char('Y'));
    assert!(screen(&a, 50).contains("fullprompt"));
    for _ in 0..50 {
        press(&mut a, PageDown);
    }
    assert!(screen(&a, 50).contains("Lastdetail"));
    a.online = false;
    for modifier in [
        KeyModifiers::ALT,
        KeyModifiers::CONTROL,
        KeyModifiers::SUPER,
    ] {
        a.key(KeyEvent::new(Char('Y'), modifier));
    }
    let mut repeated = KeyEvent::new(Char('Y'), KeyModifiers::SHIFT);
    repeated.kind = ratatui::crossterm::event::KeyEventKind::Repeat;
    a.key(repeated);
    assert!(a.prompt.as_ref().unwrap().error.is_empty());
    let p = a.prompt.as_mut().unwrap();
    assert!(p.request(Enter).is_none());
    assert!(p.request(Char('y')).is_none());
    assert_eq!(p.request(Char('Y')).unwrap().1["decision"], "approve");
    assert_eq!(p.request(Char('N')).unwrap().1["decision"], "decline");
    a.data["entries"] = json!([]);
    assert!(screen(&a, 50).contains("Fullconfirmationunavailable"));
    assert!(a.prompt.as_mut().unwrap().request(Char('Y')).is_none());
    press(&mut a, Esc);
    assert!(a.prompt.is_none());
}

#[test]
fn usage_separates_executor_accounts_and_keeps_cached_items_visible() {
    let mut a = app(json!({"architects":["native"]}));
    let now = crate::transcript::now_ms();
    let accounts = json!([
        {"id":"team","checkedAt":now-23000,"stale":false,"budgets":[{"id":"daily","remaining":4.5,"emergencyRemaining":12.5,"reserved":2,"eligible":true},{"id":"other","reason":"unavailable"}],"items":[
            {"name":"Allowance","remaining":60,"total":80,"unit":"credits","resetsAt":now/1000+3600},
            {"name":"Balance","remaining":14.75,"unit":"USD"},
            {"name":"Expired","remaining":340,"unit":"tokens","resetsAt":1}]},
        {"id":"spare","failed":true,"stale":true,"items":[]},
        {"id":"checking","checking":true,"items":[]},
        {"id":"backup","checkedAt":now-90000,"stale":true,"failed":true,"items":[{"name":"Last","remaining":0,"unit":"calls"}]}
    ]);
    a.quota =
        Some(json!({"native":{"state":"available","checkedAt":now},"executorAccounts":accounts}));
    press(&mut a, Char(' '));
    press(&mut a, Char('u'));
    for w in [35, 125] {
        let text = screen(&a, w);
        for label in [
            "Executoraccounts",
            "team",
            "Budgetdaily4.5left",
            "Emergencyupto12.5",
            "2held",
            "Budgetotherunavailable",
            "60/80credits",
            "1h0m",
            "Balance",
            "14.75USD",
            "Expiredreset·refresh",
            "spareunavailable",
            "checkingchecking",
            "backupfailed",
            "Last0calls",
            "RallEscclose",
        ] {
            assert!(text.contains(label), "{label} at {w}: {text}");
        }
        assert!(text.find("Nativeavailable").unwrap() < text.find("Executoraccounts").unwrap());
        assert!(!text.contains("340tokens") && !text.contains("current"));
    }
    let wide = screen(&a, 110);
    assert!(wide.contains("teamUpdated23sago") && wide.contains("backupfailedUpdated1mago"));
    let at = std::time::Instant::now();
    a.quota_checked = Some(at);
    assert!(a.poll_quota(at + std::time::Duration::from_secs(1)));
    assert!(screen(&a, 100).contains("14.75USD"));
}

#[test]
fn usage_keeps_subscription_deadlines_and_payer_choices_distinct() {
    let mut a = app(json!({}));
    let now = crate::transcript::now_ms();
    a.quota = Some(json!({"executorAccounts":[
        {"id":"primary","checkedAt":now-8000,"items":[
            {"name":"Premium","remaining":380,"total":500,"used":120,"unit":"AI credits"},
            {"name":"Chat","unlimited":true,"used":0,"unit":"requests"},
            {"name":"Unused","unlimited":true,"unit":"requests"},
            {"name":"Builds","unlimited":true,"used":4,"unit":"requests"},
            {"name":"Uncertain","unit":"calls"}
        ],"budgets":[{"id":"day","remaining":4,"eligible":true,"spent":6,"allowance":10}]},
        {"id":"secondary","checkedAt":now-180000,"stale":true,"billing":"Subscriptions only","items":[
            {"name":"Subscription #5","remaining":2.75,"total":10,"unit":"pts","used":7.25,
             "resetsAt":now/1000+3600, "expiresAt":now/1000+172800},
            {"name":"Ended","remaining":949,"unit":"USD","expiresAt":1,"resetsAt":now/1000+3600},
            {"name":"Wallet","remaining":0.0000005,"unit":"USD","displayOnly":true}
        ]}
    ]}));
    press(&mut a, Char(' '));
    press(&mut a, Char('u'));
    for width in [35, 55, 110] {
        let rendered = screen(&a, width);
        for text in [
            "380/500AIcredits",
            "76.0%",
            "120used",
            "BuildsUnlimited",
            "4used",
            "Uncertainunavailable",
            "4/10",
            "40.0%",
            "6used",
            "secondarystale",
            "Subscriptionsonly",
            "Subscription#5",
            "2.75/10pts",
            "27.5%",
            "7.25used",
            "↻1h0m",
            "expiresin2d0h",
            "Endedexpired",
            "<0.01USD",
            "displayonly",
            "RallEscclose",
        ] {
            assert!(rendered.contains(text), "{text} at {width}: {rendered}");
        }
        assert!(!rendered.contains("949") && !rendered.contains("0requests"));
        assert!(!rendered.contains("Chat") && !rendered.contains("Unused"));
    }
}

#[test]
fn usage_groups_accounts_and_rounds_amounts_even_when_the_panel_scrolls() {
    fn rows(app: &App, width: u16, height: u16) -> Vec<String> {
        let mut t = Terminal::new(TestBackend::new(width, height)).unwrap();
        t.draw(|f| view::render(f, app)).unwrap();
        t.backend()
            .buffer()
            .content
            .chunks(width.into())
            .map(|row| row.iter().map(|c| c.symbol()).collect())
            .collect()
    }
    let mut a = app(json!({"architects":["first"]}));
    let now = crate::transcript::now_ms();
    let mut items: Vec<_> = (0..18)
        .map(|i| {
            json!({"type":"subscription","name":format!("Plan #{i}"),
            "used":199.999984,"remaining":0.000014,"total":199.999998,"unit":"USD",
            "expiresAt":now/1000+86400})
        })
        .collect();
    items.push(json!({"name":"Wallet","type":"balance","remaining":1234.567892,"unit":"USD"}));
    let data = json!({
        "first":{"state":"available","checkedAt":now},
        "executorAccounts":[
            {"id":"primary","checkedAt":now,"items":[{"name":"Requests","unlimited":true,"used":1}],
             "budgets":[{"id":"day","remaining":249.6666667,"allowance":250.6666667,"spent":1,"eligible":true}]},
            {"id":"backup","checkedAt":now-120000,"items":items}
        ],
        "executorPlatforms":[{"id":"worker","phase":"healthy"}]
    });
    a.quota = Some(data.clone());
    keys(&mut a, " u");
    for w in [35, 47, 90] {
        press(&mut a, Home);
        let top = rows(&a, w, 24);
        let position = |label: &str| {
            top.iter()
                .position(|line| line.contains(label))
                .unwrap_or_else(|| panic!("missing {label} at {w}: {top:#?}"))
        };
        assert!(position("Architects") < position("Executor accounts"));
        for id in ["First", "primary", "backup"] {
            assert!(top[position(id)].contains('╭'), "{id} has no frame at {w}");
        }
        assert!(position("249.67/250.67") < position("Requests"));
        assert!(position("1234.57 USD") < position("Plan #0"));
        position("1 used");
        position("0/200 USD");
        position("0.0%");
        position("j/k select");
        press(&mut a, End);
        let tail = rows(&a, w, 18);
        let text = tail.join("\n");
        for label in [
            "backup",
            "Plan #17",
            "Executor platforms",
            "Healthy  worker",
            "Esc close",
        ] {
            assert!(text.contains(label), "{label} at {w}: {text}");
        }
        assert!(!text.contains("primary") && !text.contains("0.000014"));
    }
    // A repeated header must leave every row reachable in a short viewport.
    press(&mut a, End);
    rows(&a, 47, 7);
    let last = a.quota_scroll.get();
    press(&mut a, Home);
    let mut seen = String::new();
    for _ in 0..=last {
        seen.push_str(&rows(&a, 47, 7).join("\n"));
        press(&mut a, PageDown);
    }
    for i in 0..18 {
        assert!(seen.contains(&format!("Plan #{i} ")), "missing plan {i}");
    }
    assert_eq!(a.quota.as_ref(), Some(&data));
}

#[test]
fn usage_remaining_styles_and_cells_follow_the_display_amount() {
    use crate::theme::{ACCENT, DANGER, FG, SELECT, WARN};
    let mut a = app(json!({}));
    keys(&mut a, " u");
    let mut t = Terminal::new(TestBackend::new(110, 25)).unwrap();
    for (left, total, amount, pct, fill) in [
        (0., 80., "0/80", "0.0%", 0),
        (0.00002, 0.00004, "0/<0.01", "0.0%", 0),
        (0.004999, 83., "0/83", "0.0%", 0),
        (0.005, 83., "<0.01/83", "<0.1%", 0),
        (0.00501, 83., "<0.01/83", "<0.1%", 0),
        (0.01, 3000., "0.01/3000", "<0.1%", 0),
        (5., 80., "5/80", "6.2%", 1),
        (60., 80., "60/80", "75.0%", 12),
    ] {
        let data = json!({"executorAccounts":[{"id":"a","items":[{"type":"subscription","name":"Tier","unit":"CNY","remaining":left,"total":total,"used":total-left}],
"budgets":[{"id":"cap","remaining":25,"allowance":100,"spent":2,"reserved":3,"eligible":true,"unit":"USD"},{"id":"out","remaining":0,"allowance":17,"eligible":false}]}]});
        a.quota = Some(data.clone());
        t.draw(|f| view::render(f, &a)).unwrap();
        for (label, value, pct, n, color) in [
            (
                "Tier",
                amount,
                pct,
                fill,
                if left < 0.005 { DANGER } else { FG },
            ),
            ("Budget cap", "25/100 USD", "25.0%", 4, FG),
            ("Budget out", "0/17", "0.0%", 0, WARN),
        ] {
            let (row, text) = t
                .backend()
                .buffer()
                .content
                .chunks(110)
                .map(|row| (row, row.iter().map(|c| c.symbol()).collect::<String>()))
                .find(|(_, line)| line.contains(label))
                .unwrap();
            assert!(text.contains(pct), "{text}");
            assert_eq!(
                row[text[..text.find(value).expect(&text)].chars().count()].fg,
                color
            );
            assert_eq!(
                row.iter()
                    .filter(|c| c.symbol() == "━" && c.fg == if n <= 1 { WARN } else { ACCENT })
                    .count(),
                n
            );
            assert_eq!(
                row.iter()
                    .filter(|c| c.symbol() == "─" && c.fg == SELECT)
                    .count(),
                16 - n
            );
        }
        assert_eq!(a.quota.as_ref(), Some(&data));
    }
}

#[test]
fn usage_unknown_limits_and_non_currency_counters_keep_their_units() {
    let mut a = app(json!({}));
    keys(&mut a, " u");
    a.quota = Some(json!({"executorAccounts":[{"id":"demo","items":[
{"name":"Small","type":"subscription","remaining":0.0001,"unit":"tokens","total":20},
{"name":"Other","type":"subscription","remaining":0.001,"unit":"pts","total":3},
{"name":"Calls","type":"counter","remaining":0.003,"unit":"USD","total":8}],
"budgets":[{"id":"large","remaining":123456789.12,"allowance":999999999.98,"unit":"credits","eligible":true},{"id":"zero","remaining":0,"allowance":0},{"id":"free","reason":"unlimited"},{"id":"hold","remaining":8,"reserved":3,"spent":1,"unit":"USD","allowance":32,"eligible":true,"emergencyRemaining":9}]}]}));
    for width in [35, 110] {
        let text = screen(&a, width);
        for label in [
            "<0.01/20tokens",
            "<0.01/3pts",
            "<0.01/8USD",
            "123456789.12/",
            "999999999.98credits",
            "Budgetzero0/0",
            "BudgetfreeUnlimited",
            "8/32USD",
            "25.0%",
            "3held",
            "1used",
            "Emergencyupto9",
        ] {
            assert!(text.contains(label), "{label} at {width} {text}");
        }
        assert!(!text.contains("NaN") && !text.contains("0.0%"));
    }
}

#[test]
fn usage_scroll_survives_resize_and_clamps_on_a_shorter_snapshot() {
    let mut a = app(json!({}));
    a.overlay = "Architect quota".into();
    let items: Vec<_> = (0..75)
        .map(|i| json!({"name":format!("Counter-{i}"),"unit":"points","remaining":10}))
        .collect();
    a.quota = Some(
        json!({"executorAccounts":[{"id":"a-very-long-account-identifier-that-will-be-clipped","items":items}]}),
    );
    assert!(screen(&a, 37).contains("j/kselect"));
    press(&mut a, Char('j'));
    assert!(screen(&a, 37).contains("Counter-0"));
    press(&mut a, PageDown);
    assert!(!screen(&a, 37).contains("Counter-0"));
    press(&mut a, PageUp);
    assert!(screen(&a, 37).contains("Counter-0"));
    press(&mut a, Char('G'));
    assert!(screen(&a, 37).contains("Counter-74"));
    press(&mut a, Char('k'));
    assert!(screen(&a, 37).contains("Counter-74"));
    press(&mut a, Home);
    assert!(screen(&a, 80).contains("Counter-0"));
    press(&mut a, End);
    assert!(screen(&a, 80).contains("Counter-74"));
    a.quota = Some(json!({"executorAccounts":[{"id":"short","items":[]}]}));
    assert!(screen(&a, 55).contains("short"));
    assert_eq!(a.quota_scroll.get(), 0);
    press(&mut a, Esc);
    assert!(a.overlay.is_empty());
}

#[test]
fn usage_reports_running_children_per_platform_from_the_live_snapshot() {
    let child = |platform: &str, status: &str| json!({"parent":"owner","status":status,"executorTarget":{"platform":platform}});
    let mut a = app(json!({"runs":[
        child("north","running"),child("north","running"),child("east","running"),
        child("south","queued"),child("south","delegated"),child("south","uncertain"),
        child("south","waiting_quota"),child("south","completed"),child("south","cancelled"),
        {"status":"running","executorTarget":{"platform":"south"}},
        {"parent":"owner","status":"running","executor":"south"}
    ]}));
    a.quota = Some(json!({"executorPlatforms":[
        {"id":"north","phase":"healthy","models":[{"id":"one","phase":"healthy"}]},
        {"id":"south","phase":"healthy"},
        {"id":"east","phase":"healthy"}
    ]}));
    keys(&mut a, " u");
    for width in [35, 90] {
        let text = screen(&a, width);
        assert_eq!(text.matches("●Active").count(), 2, "{text}");
        let (_, platforms) = text.split_once("northhealthy").unwrap();
        let (north, rest) = platforms.split_once("southhealthy").unwrap();
        let (south, east) = rest.split_once("easthealthy").unwrap();
        assert!(north.contains("●Active×2"));
        assert!(!south.contains("●Active"));
        assert!(east.contains("●Active") && !east.contains("●Active×"));
    }
    a.quota.as_mut().unwrap()["executorPlatforms"][0]["blocked"] = json!("throttled");
    let text = screen(&a, 90);
    assert!(text.contains("norththrottled●Active×2"));
    a.online = false;
    assert!(!screen(&a, 90).contains("●Active"));
    a.online = true;
    a.data["runs"] = json!([]);
    assert!(!screen(&a, 90).contains("●Active"));
}

#[test]
fn usage_exposes_unhealthy_models_without_listing_every_healthy_model() {
    let mut a = app(json!({}));
    a.overlay = "Architect quota".into();
    let now = crate::transcript::now_ms();
    a.quota = Some(json!({"executorPlatforms":[
        {"id":"a","phase":"healthy","mode":"task","models":[
            {"id":"normal","phase":"healthy"},{"id":"paused","phase":"recovering"}]},
        {"id":"b","phase":"unhealthy","next":now+310000},
        {"id":"c","phase":"healthy","blocked":"throttled","next":now+36000},
        {"id":"d","phase":"recovering","trial":true}]}));
    for width in [38, 110] {
        let view = screen(&a, width);
        for label in [
            "Executorplatforms",
            "ahealthy",
            "pausedrecovering",
            "awaitingtask",
            "bunhealthy",
            "retryin6m",
            "cthrottled",
            "drecovering",
            "checking",
        ] {
            assert!(view.contains(label), "{label} at {width}: {view}");
        }
        assert!(!view.contains("normalhealthy"));
    }
    a.quota = Some(json!({"executorPlatforms":[
        {"id":"worker","phase":"healthy","models":[
            {"id":"probe","phase":"healthy","trial":true},
            {"id":"busy","phase":"healthy","blocked":"throttled"},
            {"id":"waiting","phase":"healthy","next":now+310000}]}]}));
    let view = screen(&a, 90);
    for label in [
        "probehealthychecking",
        "busythrottled",
        "waitinghealthyretryin6m",
    ] {
        assert!(view.contains(label), "{label}: {view}");
    }
}

#[test]
fn inspection_requests_are_answered_beside_a_running_job() {
    let data = |kind: &str, form: Value| {
        json!({
            "subjects":[{"id":"s","title":"Benchmark"}],
            "runs":[{"id":"p","subject":"s","status":"delegated"},{"id":"c","subject":"s","parent":"p","status":"running"}],
            "entries":[{"subject":"s","run":"c","role":"Supervision","text":"Stop the job?\nApprove to stop it.","id":"ask"}],
            "inbox":[{"id":"ask","subject":"s","kind":kind,"questionId":"q","source":"inspection:a","form":form}]
        })
    };
    // A normal custom answer belongs to the waiting run.
    let mut regular = data("question", json!({"choices":["A","B"],"custom":true}));
    regular["inbox"][0]["source"] = json!("p");
    regular["runs"][0]["status"] = json!("waiting");
    regular["runs"][0]["questionId"] = json!("q");
    let mut ordinary = app(regular);
    keys(&mut ordinary, " n");
    press(&mut ordinary, Enter);
    let question = ordinary.prompt.as_mut().unwrap();
    assert!(!question.inbox_answer());
    assert!(question.request(Char('N')).is_none());
    // A stop proposal opens as a confirmation in its subject.
    let mut a = app(data("confirmation", Value::Null));
    press(&mut a, Esc);
    keys(&mut a, " n");
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    let s = screen(&a, 60);
    assert!(s.contains("Yapprove") && s.contains("Ndecline"), "{s}");
    let p = a.prompt.as_mut().unwrap();
    assert!(p.request(Enter).is_none());
    let (path, body) = p.request(Char('Y')).unwrap();
    assert_eq!(path, "inbox/ask/answer");
    assert_eq!(body["decision"], "approve");
    assert_eq!(p.request(Char('N')).unwrap().1["decision"], "decline");
    // A question takes typed text through the inbox, never the running job.
    let mut a = app(data("question", json!({"choices":[],"custom":true})));
    press(&mut a, Esc);
    keys(&mut a, " n");
    press(&mut a, Enter);
    assert!(a.prompt.is_some());
    press(&mut a, Char('i'));
    assert!(a.inserting());
    a.paste("Use two GPUs");
    let (path, body) = a.request().unwrap();
    assert_eq!(path, "inbox/ask/answer");
    assert_eq!(body["questionId"], "q");
    assert_eq!(body["text"], "Use two GPUs");
    // Once the request is retired the draft cannot reach the job.
    a.data["inbox"] = json!([]);
    assert!(a.request().is_err());
    assert_eq!(a.editor().lines(), ["Use two GPUs"]);
}

#[test]
fn delegated_cards_collapse_assignments_and_reports_and_expose_full_details_on_enter() {
    let now = crate::transcript::now_ms();
    let check_at = 1_893_484_800_000u64; // 2030-01-01 08:00 UTC
    let long_task = format!(
        "Implement feature\n{}ASSIGNMENT_TAIL_MARKER",
        "step\n".repeat(12)
    );
    let long_report = format!(
        "**Checks** [log](file:///build.log)\n{}REPORT_TAIL_MARKER",
        "detail\n".repeat(12)
    );
    let mut a = app(json!({
        "throughSeq": 5,
        "subjects":[{"id":"s","title":"Validation","adapter":"claude"}],
        "runs":[
            {"id":"p","subject":"s","status":"delegated","child":"c","started":now - 60_000},
            {"id":"c","subject":"s","parent":"p","status":"running","attempt":"a1",
             "executor":"pi","category":"verification","started":now - 45_000,
             "executorTarget":{"platform":"primary","model":"code","modelId":"code-v1"},
             "activity":{"current":{"tool":"bash","label":"Running command","at":now - 15_000},
                         "operations":2,"lastProgressAt":now - 20_000,"completed":3,"failed":1,
                         "retry":"recovered","gap":true},
             "supervision":{"attempt":"a1","startedAt":now - 45_000,"checkAt":check_at,
                            "checkReason":"deferred","deferredAt":now - 10_000,
                            "reason":"Scheduled sample due at 08:00 UTC",
                            "last":{"at":1_893_459_600_000u64,"decision":"defer","reason":"Waiting for sample"}}}
        ],
        "entries":[
            {"id":"e1","subject":"s","role":"You","text":"Run validation","run":"p"},
            {"id":"e2","subject":"s","role":"Delegated task","kind":"assignment","text":long_task,"run":"c"}
        ]
    }));
    a.open("s".into());
    // Normal conversation shows compact card and hides the long assignment marker.
    let compact = screen(&a, 120);
    assert!(
        compact.contains("pi·primary/code·verification"),
        "{compact}"
    );
    assert!(compact.contains("Runningcommand(+1open)"), "{compact}");
    assert!(
        compact.contains("Earlierrequestfailed·Recovered"),
        "{compact}"
    );
    assert!(
        compact.contains("Activityincomplete·gaprecorded"),
        "{compact}"
    );
    assert!(compact.contains("Architectchecked"), "{compact}");
    assert!(
        compact.contains("Elapsed") && compact.contains("Lastprogress"),
        "{compact}"
    );
    assert!(!compact.contains("ASSIGNMENT_TAIL_MARKER"), "{compact}");
    // When the child finishes, the same card transitions to terminal state without duplicating.
    a.data["runs"][1]["status"] = json!("failed");
    a.data["runs"][1]["interruption"] = json!({"cause":"output_limit",
        "operations":{"completed":3,"failed":1,"interrupted":2}});
    let stopped = screen(&a, 120);
    assert!(stopped.contains("Interrupted(Outputlimit)"), "{stopped}");
    assert!(stopped.contains("2open"), "{stopped}");
    a.data["runs"][1]["interruption"] = Value::Null;
    a.data["runs"][0]["status"] = json!("completed");
    a.data["runs"][1]["status"] = json!("completed");
    a.data["runs"][1]["ended"] = json!(now);
    a.data["entries"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"e3","subject":"s","role":"Execution result","kind":"job_result","text":long_report,"run":"c"}));
    a.data["entries"].as_array_mut().unwrap().push(
        json!({"id":"e4","subject":"s","role":"Architect","text":"All checks passed.","run":"p"}),
    );
    let settled = screen(&a, 120);
    assert_eq!(
        settled.matches("pi·primary/code·verification").count(),
        1,
        "{settled}"
    );
    assert!(
        settled.contains("Completed") && settled.contains("3tools·1failed"),
        "{settled}"
    );
    assert!(settled.contains("Allcheckspassed."), "{settled}");
    assert!(!settled.contains("ASSIGNMENT_TAIL_MARKER"), "{settled}");
    assert!(!settled.contains("REPORT_TAIL_MARKER"), "{settled}");
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(1))
    );
    // Enter reveals full assignment, full report, UTC timestamps, inspection decision and tool tail.
    press(&mut a, Enter);
    assert_eq!(a.poll_activity(), vec![("c".into(), 5)]);
    a.receive_activity(
        "c".into(),
        5,
        Ok(json!({
            "run":"c","attempt":"a1","summary":{"gap":true},
            "tail":[
                {"seq":1,"at":now,"kind":"tool.ended","label":"Editing file","outcome":"succeeded"},
                {"seq":2,"at":now,"kind":"tool.ended","label":"Running command","outcome":"failed"}
            ]
        })),
    );
    assert_eq!(a.draft().expanded.as_deref(), Some("c"));
    let (detail_lines, _) = crate::transcript::transcript(&a, "s", Some(1), 100);
    let detail_text: String = detail_lines
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(detail_text.contains("ASSIGNMENT_TAIL_MARKER"));
    assert!(detail_text.contains("REPORT_TAIL_MARKER"));
    assert!(detail_text.contains("**Checks** [log](file:///build.log)"));
    assert!(detail_text.contains("Last inspection: defer (2030-01-01 01:00 UTC)"));
    assert!(detail_text.contains("✓ Editing file"));
    assert!(detail_text.contains("✗ Running command (failed)"));
    assert!(detail_text.contains("Activity history truncated or incomplete"));
    // Running supervision details include the exact absolute UTC deadline.
    a.data["runs"][1]["status"] = json!("running");
    let (running_details, _) = crate::transcript::transcript(&a, "s", Some(1), 100);
    let running_text: String = running_details
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(
        running_text.contains("2030-01-01 08:00 UTC"),
        "{running_text}"
    );
    // Unavailable activity errors degrade gracefully.
    a.activity.clear();
    a.data["throughSeq"] = json!(6);
    assert_eq!(a.poll_activity(), vec![("c".into(), 6)]);
    a.receive_activity("c".into(), 6, Err("not found".into()));
    let (missing_details, _) = crate::transcript::transcript(&a, "s", Some(1), 100);
    let missing_text: String = missing_details
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    assert!(missing_text.contains("Activity details unavailable · not found"));
}

#[test]
fn typed_provenance_never_hides_messages_matching_internal_labels() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Delegated task"}],
        "runs":[{"id":"p","subject":"s","status":"completed"}],
        "entries":[
            {"id":"u1","subject":"s","role":"You","text":"Execution result","run":"p"},
            {"id":"a1","subject":"s","role":"Architect","text":"Delegated task","run":"p"},
            {"id":"m1","subject":"main","role":"Delegated task","text":"Delegated task","run":"p"}
        ]
    }));
    let main = screen(&a, 100);
    assert!(main.contains("Delegatedtask"));
    a.open("s".into());
    let view = screen(&a, 100);
    assert!(
        view.contains("Executionresult") && view.contains("Delegatedtask"),
        "{view}"
    );
}

#[test]
fn reader_stays_anchored_and_preserves_selection_while_cards_update() {
    let now = crate::transcript::now_ms();
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Anchor"}],
        "runs":[
            {"id":"p","subject":"s","status":"delegated","child":"c"},
            {"id":"c","subject":"s","parent":"p","status":"running","attempt":"a1",
             "executor":"pi","category":"code","started":now - 5_000,
             "supervision":{"attempt":"a1","reason":"\x1b[31mSafe\x1b[0m\t日本語\nnext"}}
        ],
        "entries":[
            {"id":"e1","subject":"s","role":"Delegated task","kind":"assignment","text":"task","run":"c"},
            {"id":"e2","subject":"s","role":"Architect","text":"Select target phrase here","run":"p"}
        ]
    }));
    a.open("s".into());
    // Render narrow preview and pinned tab; escape sequences must be stripped.
    let narrow = screen(&a, 42);
    assert!(
        narrow.contains("Safe日本語next") && !narrow.contains("[31m"),
        "{narrow}"
    );
    press(&mut a, Char('p'));
    ctrl(&mut a, 'k');
    let _ = screen(&a, 80);
    // Start a visual selection on the architect line below the card.
    keys(&mut a, "G0v$");
    assert_eq!(a.draft().reader.borrow().mode(), "VISUAL");
    // Card grows by adding retry + gap + supervision check lines while selection is active.
    a.data["runs"][1]["activity"] = json!({"retry":"retrying","gap":true});
    a.data["runs"][1]["supervision"]["checkAt"] = json!(now + 3_600_000);
    let _ = screen(&a, 80);
    assert_eq!(a.draft().reader.borrow().mode(), "VISUAL");
    press(&mut a, Char('y'));
    assert_eq!(a.clipboard.as_deref(), Some("Select target phrase here"));
}

#[test]
fn activity_panel_shows_tool_history_truncation_and_offline_stale_state() {
    let now = crate::transcript::now_ms();
    let long_report = "line of output\n".repeat(40);
    let mut a = app(json!({
        "throughSeq": 9,
        "subjects":[{"id":"s","title":"Build"}],
        "runs":[
            {"id":"p","subject":"s","status":"delegated","child":"c","text":"Run suite"},
            {"id":"c","subject":"s","parent":"p","status":"running","attempt":"a1",
             "executor":"pi","category":"test","started":now - 10_000,
             "result":long_report,
             "activity":{"current":{"tool":"bash","label":"Running command","at":now - 3_000},"retry":"retrying"},
             "supervision":{"attempt":"a1","checkAt":now + 600_000}}
        ]
    }));
    a.feed = true;
    // Online polling requests the child's activity once per snapshot sequence.
    assert_eq!(a.poll_activity(), vec![("c".into(), 9)]);
    assert!(a.poll_activity().is_empty());
    a.receive_activity(
        "c".into(),
        9,
        Ok(json!({
            "run":"c","attempt":"a1","summary":{},
            "tail":[{"seq":1,"at":now,"kind":"tool.ended","label":"Running command","outcome":"failed"}]
        })),
    );
    assert!(a.poll_activity().is_empty());
    let online = screen(&a, 120);
    assert!(online.contains("Runningcommand"), "{online}");
    assert!(online.contains("✗Runningcommand(failed)"), "{online}");
    assert!(online.contains("Truncated·Enterfordetails"), "{online}");
    // Offline preserves cached view and marks it stale without polling.
    a.online = false;
    assert!(a.poll_activity().is_empty());
    let offline = screen(&a, 120);
    assert!(offline.contains("Offline·activitymaybestale"), "{offline}");
}

fn activity_app() -> App {
    let mut a = app(json!({
        "subjects":[{"id":"s"}],
        "runs":[{"id":"c","subject":"s","parent":"p","status":"running","attempt":"a1"}]
    }));
    a.open("s".into());
    a.draft_mut().expanded = Some("c".into());
    a
}

#[test]
fn activity_refetches_on_completion_and_rejects_retired_attempts() {
    let mut a = activity_app();
    a.data["throughSeq"] = json!(1);
    assert_eq!(a.poll_activity(), vec![("c".into(), 1)]);
    a.receive_activity(
        "c".into(),
        1,
        Ok(json!({"run":"c","attempt":"a1","tail":[]})),
    );
    let mut snapshot = a.data.clone();
    snapshot["throughSeq"] = json!(2);
    snapshot["runs"][0]["status"] = json!("completed");
    a.update_snapshot(snapshot.clone());
    assert_eq!(a.poll_activity(), vec![("c".into(), 2)]);
    a.receive_activity(
        "c".into(),
        2,
        Ok(json!({"run":"c","attempt":"a1","tail":[{"kind":"tool.ended"}]})),
    );
    snapshot["throughSeq"] = json!(3);
    a.update_snapshot(snapshot.clone());
    assert!(a.poll_activity().is_empty());
    assert_eq!(a.activity["c"]["tail"][0]["kind"], "tool.ended");
    snapshot["runs"][0]["status"] = json!("running");
    snapshot["runs"][0]["attempt"] = json!("a2");
    a.update_snapshot(snapshot.clone());
    assert!(!a.activity.contains_key("c"));
    assert_eq!(a.poll_activity(), vec![("c".into(), 3)]);
    snapshot["throughSeq"] = json!(4);
    snapshot["runs"][0]["attempt"] = json!("a3");
    a.update_snapshot(snapshot);
    a.receive_activity(
        "c".into(),
        3,
        Ok(json!({"run":"c","attempt":"a2","tail":[]})),
    );
    assert!(!a.activity.contains_key("c"));
    assert_eq!(a.poll_activity(), vec![("c".into(), 4)]);
    a.update_snapshot(json!({"subjects":[],"runs":[]}));
    a.receive_activity(
        "c".into(),
        4,
        Ok(json!({"run":"c","attempt":"a3","tail":[]})),
    );
    assert!(a.activity.is_empty() && a.activity_error.is_empty());
}

#[test]
fn activity_is_bounded_without_an_event_cursor_and_retries_on_reconnect() {
    let mut a = activity_app();
    assert_eq!(a.poll_activity(), vec![("c".into(), 0)]);
    a.receive_activity("c".into(), 0, Err("unavailable".into()));
    assert!(a.poll_activity().is_empty());
    a.online = false;
    assert!(a.poll_activity().is_empty());
    a.online = true;
    assert_eq!(a.poll_activity(), vec![("c".into(), 0)]);
    a.receive_activity(
        "c".into(),
        0,
        Ok(json!({"run":"c","attempt":"unrelated","tail":[]})),
    );
    assert!(!a.activity.contains_key("c"));
    assert!(a.poll_activity().is_empty());
}

#[test]
fn activity_panel_follows_the_linked_child_even_with_a_later_history_row() {
    let mut a = app(json!({
        "throughSeq": 2, "subjects":[{"id":"s","title":"Build"}],
        "runs":[
            {"id":"p","subject":"s","status":"delegated","child":"current"},
            {"id":"current","parent":"p","subject":"s","status":"running","executor":"pi"},
            {"id":"older","parent":"p","subject":"s","status":"failed","executor":"old"}
        ]
    }));
    a.feed = true;
    assert_eq!(a.poll_activity(), vec![("current".into(), 2)]);
    assert!(screen(&a, 120).contains("pi"));
}

#[test]
fn activity_completion_during_fetch_discards_the_partial_history() {
    let mut a = activity_app();
    assert_eq!(a.poll_activity(), vec![("c".into(), 0)]);
    let mut done = a.data.clone();
    done["runs"][0]["status"] = json!("completed");
    a.update_snapshot(done);
    a.receive_activity(
        "c".into(),
        0,
        Ok(json!({"run":"c","attempt":"a1","tail":[]})),
    );
    assert!(!a.activity.contains_key("c"));
    assert_eq!(a.poll_activity(), vec![("c".into(), 0)]);
}

#[test]
fn history_is_available_when_visiting_earlier_child_details() {
    let runs = (0..8)
        .map(|n| json!({"id":format!("c{n}"),"parent":"p","subject":"s","status":"completed"}))
        .collect::<Vec<_>>();
    let mut a = app(json!({"runs": runs,"subjects":[{"id":"s","title":"Build"}]}));
    a.open("s".into());
    assert!(a.poll_activity().is_empty());
    let _ = screen(&a, 96);
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(0))
    );
    press(&mut a, Enter);
    assert_eq!(a.poll_activity(), vec![("c0".into(), 0)]);
}

fn attention_app() -> App {
    app(json!({
        "features":{"inbox":["ignore","restore"]},
        "subjects":[{"id":"s","title":"Library"},{"id":"r","title":"Worker"}],
        "runs":[{"id":"job","subject":"s","status":"waiting","question":"Choose","questionId":"rev"},
                {"id":"build","subject":"r","status":"running"}],
        "inbox":[
          {"id":"u1","subject":"s","kind":"unread","text":"First result"},
          {"id":"u2","subject":"s","kind":"review","text":"Failed once"},
          {"id":"u3","subject":"main","kind":"unread","text":"Background reply"},
          {"id":"q","subject":"s","kind":"question","questionId":"rev","source":"job","text":"Choose"},
          {"id":"c","subject":"main","kind":"confirmation","source":"x","questionId":"x","text":"Confirm this","muted":true}
        ],
        "entries":[
          {"id":"q","subject":"s","role":"Architect","run":"job","text":"Choose"},
          {"id":"c","subject":"main","role":"Console","run":"x","text":"Confirm this"}
        ]
    }))
}

#[test]
fn visible_reader_region_follows_the_foreground_and_ignores_covered_content() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Project","cwd":"/project"}],
        "exchanges":[{"id":"x","status":"done","kind":"dispatch","subject":"s"}],
        "runs":[{"id":"r","subject":"s","status":"completed"}],
        "entries":[
            {"id":"m","subject":"main","role":"Architect","run":"r","text":"a long line ".repeat(500)},
            {"id":"p","subject":"s","role":"Architect","run":"r","text":"另一行 wide ".repeat(500)}
        ]
    }));
    let mut t = Terminal::new(TestBackend::new(142, 30)).unwrap();
    let mut draw = |a: &App| {
        let mut result = None;
        t.draw(|f| result = view::render_frame(f, a).reader)
            .unwrap();
        result
    };
    assert!(draw(&a).is_none());
    ctrl(&mut a, 'k');
    let console = draw(&a).unwrap();
    assert_eq!(console.subject, "main");
    assert_eq!((console.area.left(), console.area.right()), (0, 142));
    for _ in 0..console.area.height {
        press(&mut a, Up);
    }
    assert_eq!(draw(&a).unwrap().top + 1, console.top);
    keys(&mut a, " h");
    assert!(draw(&a).is_none());
    press(&mut a, Esc);
    press(&mut a, Enter);
    let preview = draw(&a).unwrap();
    assert_eq!(preview.subject, "s");
    assert!(preview.area.left() > 0 && preview.area.right() < console.area.right());
    for _ in 0..preview.area.height {
        press(&mut a, Up);
    }
    let scrolled = draw(&a).unwrap();
    assert!(scrolled.top < preview.top);
    press(&mut a, Char('k'));
    assert_eq!(draw(&a).unwrap().top + 1, scrolled.top);
    assert_eq!(a.tabs[a.tab].reader.borrow().painted_top + 1, console.top);
    press(&mut a, Char('p'));
    let pinned = draw(&a).unwrap();
    assert_eq!(pinned.subject, "s");
    assert_eq!(pinned.area.width, console.area.width);
    assert!(pinned.area.height < console.area.height);
    keys(&mut a, " e");
    ctrl(&mut a, 'l');
    let beside_tree = draw(&a).unwrap().area;
    assert!(beside_tree.left() > 0 && beside_tree.right() == console.area.right());
    keys(&mut a, " e f");
    ctrl(&mut a, 'h');
    let beside_feed = draw(&a).unwrap().area;
    assert!(beside_feed.left() == 0 && beside_feed.right() < console.area.right());
    ctrl(&mut a, 'j');
    assert!(draw(&a).is_none());
}

#[test]
fn reader_borders_alone_do_not_form_a_scroll_region() {
    let mut a = app(json!({}));
    ctrl(&mut a, 'k');
    let mut t = Terminal::new(TestBackend::new(2, 20)).unwrap();
    t.draw(|f| assert!(view::render_frame(f, &a).reader.is_none()))
        .unwrap();
}

#[test]
fn reading_keeps_subject_order_and_independent_counts_with_the_tree_closed() {
    let mut a = attention_app();
    a.data["inbox"].as_array_mut().unwrap().push(
        json!({"id":"open","subject":"r","kind":"question","questionId":"confirm","text":"Confirm?"}),
    );
    for open in [false, true, false] {
        a.tree_open = open;
        assert_eq!(a.tree(), ["main", "s", "r"]);
        let frame = screen(&a, 145);
        assert!(
            frame.contains("Needsyou2") && frame.contains("Unread3") && frame.contains("Running1")
        );
        assert_eq!(frame.contains("Subjects"), open);
        if open {
            assert!(frame.find("Library").unwrap() < frame.find("Worker").unwrap());
        }
    }
}

#[test]
fn attention_groups_decisions_first_and_keeps_muted_waits_out_of_running() {
    let mut a = attention_app();
    keys(&mut a, " e");
    let tree = screen(&a, 145);
    for text in ["Needsyou1", "Unread3", "Running1", "Library", "2unread"] {
        assert!(tree.contains(text), "{tree}");
    }
    // The one that waits for the user stands before the running one.
    assert_eq!(a.tree(), ["main", "s", "r"]);
    keys(&mut a, " n");
    let list = screen(&a, 128);
    assert!(list.find("Question").unwrap() < list.find("Firstresult").unwrap());
    // Its transcript entry remains behind the overlay, only the reminder is hidden.
    assert!(a.inbox_rows().iter().all(|i| i["id"] != "c"));
    press(&mut a, Char('g'));
    let ignored = screen(&a, 120);
    assert!(ignored.contains("Ignored") && ignored.contains("Confirmthis"));
    press(&mut a, Esc);
    a.data["inbox"][3]["muted"] = json!(true);
    assert_eq!(a.tree(), ["main", "s", "r"]);
    let waiting = screen(&a, 145);
    assert!(
        waiting.contains("Needsyou0")
            && waiting.contains("Waiting")
            && waiting.contains("Running1"),
        "{waiting}"
    );
}

fn console_receipts() -> App {
    app(json!({
        "subjects":[{"id":"s","title":"Client"}],
        "exchanges":[{"id":"x","kind":"direct","text":"First","status":"done","answer":"First answer"},
                     {"id":"y","kind":"direct","text":"Next","status":"done","answer":"Second answer"}],
        "entries":[
          {"id":"u","subject":"main","run":"x","role":"Console","text":"First answer"},
          {"id":"v","subject":"main","run":"y","role":"Console","text":"Second answer"},
          {"id":"mirror","subject":"main","run":"r","role":"Console","text":"Report"},
          {"id":"mirror","subject":"s","run":"r","role":"Architect","text":"Report"}
        ],
        "inbox":[
          {"id":"u","source":"x","subject":"main","kind":"unread"},
          {"id":"v","source":"y","subject":"main","kind":"unread"},
          {"id":"mirror","source":"r","subject":"s","kind":"unread"}
        ]
    }))
}

/// Draw and let a visible, unobscured pane confirm that frame.
fn seen(app: &mut App, width: u16) -> Option<(String, Value)> {
    screen(app, width);
    app.drawn(1);
    app.pane_seen(std::time::Instant::now(), 1, 1, true);
    app.take_read()
}

fn dwell(app: &mut App) {
    let now = std::time::Instant::now();
    app.observe_frame(now, true);
    app.observe_frame(now + std::time::Duration::from_millis(300), true);
}

#[test]
fn foreground_acknowledges_each_visible_console_reply_and_verified_mirror_once() {
    let mut a = console_receipts();
    screen(&a, 120);
    let now = std::time::Instant::now();
    a.observe_frame(now, true);
    a.observe_frame(now + std::time::Duration::from_millis(299), true);
    assert!(a.take_read().is_none());
    a.observe_frame(now + std::time::Duration::from_millis(300), true);
    for id in ["mirror", "u", "v"] {
        assert_eq!(a.take_read().unwrap().0, format!("inbox/{id}/read"));
    }
    screen(&a, 120);
    dwell(&mut a);
    assert!(a.take_read().is_none());
    keys(&mut a, " njj");
    press(&mut a, Enter);
    screen(&a, 100);
    assert!(a.take_read().is_none());
}

#[test]
fn project_reads_require_the_foreground_and_the_original_mirror_identity() {
    for pinned in [false, true] {
        let mut a = console_receipts();
        a.data["entries"][2]["text"] = json!("Other report");
        screen(&a, 100);
        dwell(&mut a);
        assert_eq!(a.take_read().unwrap().0, "inbox/u/read");
        assert_eq!(a.take_read().unwrap().0, "inbox/v/read");
        assert!(a.take_read().is_none());
        a.open("s".into());
        if pinned {
            keys(&mut a, "p");
        }
        screen(&a, 100);
        a.observe_frame(std::time::Instant::now(), false);
        assert!(a.take_read().is_none());
        dwell(&mut a);
        assert_eq!(a.take_read().unwrap().0, "inbox/mirror/read");
    }
}

#[test]
fn focusing_a_scrolled_draft_never_reads_the_hidden_tail() {
    let mut a = console_receipts();
    let long = json!("visible row  \n".repeat(90));
    a.data["entries"][0]["text"] = long.clone();
    a.data["exchanges"][0]["answer"] = long;
    ctrl(&mut a, 'k');
    screen(&a, 80);
    keys(&mut a, "gg");
    screen(&a, 80);
    ctrl(&mut a, 'j');
    let text = screen(&a, 80);
    assert!(text.contains("Report") && !text.contains("Secondanswer"));
    dwell(&mut a);
    // The project mirror at the top remains readable while typing.
    assert_eq!(a.take_read().unwrap().0, "inbox/mirror/read");
    assert!(a.take_read().is_none());
    ctrl(&mut a, 'k');
    keys(&mut a, "G");
    assert!(screen(&a, 80).contains("Secondanswer"));
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap().0, "inbox/v/read");
    assert!(a.take_read().is_none());
}

#[test]
fn read_a_long_reply_across_overlapping_viewports_but_never_by_jumping_to_the_end() {
    let mut a = console_receipts();
    a.data["inbox"].as_array_mut().unwrap().truncate(1);
    a.data["entries"].as_array_mut().unwrap().truncate(1);
    let text = json!("line  \n".repeat(112));
    a.data["entries"][0]["text"] = text.clone();
    a.data["exchanges"][0]["answer"] = text;
    ctrl(&mut a, 'k');
    screen(&a, 80);
    dwell(&mut a);
    assert!(a.take_read().is_none());
    keys(&mut a, "gg");
    screen(&a, 80);
    dwell(&mut a);
    keys(&mut a, "G");
    screen(&a, 80);
    dwell(&mut a);
    assert!(a.take_read().is_none());
    keys(&mut a, "gg");
    for _ in 0..7 {
        screen(&a, 80);
        dwell(&mut a);
        keys(&mut a, &"j".repeat(20));
    }
    assert_eq!(a.take_read().unwrap().0, "inbox/u/read");
    assert!(a.take_read().is_none());
}

#[test]
fn tree_ignore_opens_a_filtered_list_and_never_changes_the_draft() {
    let mut a = attention_app();
    a.paste("unsent");
    press(&mut a, Esc);
    keys(&mut a, " e");
    ctrl(&mut a, 'h');
    assert_eq!(a.focus, Focus::Tree);
    select_subject(&mut a, "s");
    press(&mut a, Char('i'));
    assert_eq!(a.overlay, "Inbox");
    let t = screen(&a, 120);
    assert!(
        t.contains("Library") && t.contains("Firstresult") && !t.contains("Backgroundreply"),
        "{t}"
    );
    assert_eq!(a.editor().lines(), ["unsent"]);
    assert_eq!(a.focus, Focus::Tree);
}

#[test]
fn a_long_inbox_shows_the_selected_message_after_reordering_and_removes_escape_sequences() {
    let mut a = attention_app();
    a.data["inbox"] = json!([{
        "id":"last", "subject":"s", "kind":"unread",
        "text":"Actual\u{1b}]0;fake title\u{7} result"
    }]);
    keys(&mut a, " n");
    let small = screen(&a, 120);
    assert!(small.contains("Actualresult") && !small.contains("faketitle"));
    // A text widget with a 16-bit scroll offset cannot reach this address
    // if every preceding row is formatted as part of one paragraph.
    let mut next = a.data.clone();
    let rows = next["inbox"].as_array_mut().unwrap();
    rows.extend((0..32780).map(|i| json!({"id":i.to_string(),"kind":"unread"})));
    rows.reverse();
    a.update_snapshot(next);
    assert!(screen(&a, 120).contains("Actualresult"));
    press(&mut a, Char('i'));
    assert_eq!(a.take_disposition().unwrap().0, "inbox/last/ignore");
}

#[test]
fn ignore_and_restore_keep_the_original_address_across_reorder_failure_and_retry() {
    let mut a = attention_app();
    keys(&mut a, " n");
    let mut next = a.data.clone();
    next["inbox"].as_array_mut().unwrap().reverse();
    a.update_snapshot(next.clone());
    press(&mut a, Char('i'));
    let change = a.take_disposition().unwrap();
    assert_eq!(change.0, "inbox/q/ignore");
    assert_eq!(change.1["questionId"], "rev");
    assert_eq!(change.1.as_object().unwrap().len(), 2);
    assert!(a.take_disposition().is_none());
    a.receive_disposition(Err("Response lost".into()));
    press(&mut a, Char('i'));
    assert_eq!(a.take_disposition().unwrap(), change);
    // The SSE update can arrive before the command response.
    next["inbox"][1]["muted"] = json!(true);
    a.update_snapshot(next.clone());
    assert!(a.inbox_index(&a.inbox_rows()).is_none());
    a.receive_disposition(Ok(json!({"itemId":"q"})));
    assert_eq!(
        a.inbox_rows()[a.inbox_index(&a.inbox_rows()).unwrap()]["id"],
        "u3"
    );
    keys(&mut a, "gji");
    let restore = a.take_disposition().unwrap();
    assert_eq!(restore.0, "inbox/q/restore");
    assert_eq!(restore.1["questionId"], "rev");
    assert_ne!(restore.1["requestId"], change.1["requestId"]);
    a.receive_disposition(Ok(json!({"itemId":"q"})));
    next["inbox"][1].as_object_mut().unwrap().remove("muted");
    a.update_snapshot(next);
    assert_eq!(a.counts(None), (1, 3));
    assert_eq!(a.inbox_rows().len(), 1);
    assert_eq!(a.inbox_rows()[0]["id"], "c");
    assert_eq!(a.data["runs"][0]["status"], "waiting");
}

#[test]
fn another_client_can_restore_a_reminder_before_the_ignore_receipt_arrives() {
    for receipt_first in [false, true] {
        let mut a = attention_app();
        a.data["throughSeq"] = json!(40);
        keys(&mut a, " ni");
        let original = a.take_disposition().unwrap();
        let receipt = json!({"itemId":"q","throughSeq":42});
        let mut next = a.data.clone();
        next["throughSeq"] = json!(41);
        a.update_snapshot(next.clone());
        if receipt_first {
            a.receive_disposition(Ok(receipt.clone()));
            press(&mut a, Char('i'));
            assert!(a.take_disposition().is_none());
        }
        // A coalesced snapshot already contains the restore from client B.
        next["throughSeq"] = json!(43);
        a.update_snapshot(next);
        if !receipt_first {
            a.receive_disposition(Ok(receipt));
        }
        assert_eq!(
            a.inbox_rows()[a.inbox_index(&a.inbox_rows()).unwrap()]["id"],
            "q"
        );
        assert!(!a.info.contains("Reminder ignored"));
        press(&mut a, Char('i'));
        let retry = a.take_disposition().unwrap();
        assert_eq!(retry.0, original.0);
        assert_ne!(retry.1["requestId"], original.1["requestId"]);
    }
}

#[test]
fn a_reminder_change_preserves_an_open_dialog_but_a_new_revision_expires_it() {
    let mut a = attention_app();
    keys(&mut a, " ng");
    press(&mut a, Enter);
    let mut next = a.data.clone();
    next["inbox"][4].as_object_mut().unwrap().remove("muted");
    a.update_snapshot(next.clone());
    assert!(a.prompt.as_ref().unwrap().current(&a));
    press(&mut a, Char('i'));
    assert!(a.prompt.is_some());
    assert!(a.take_disposition().is_none());
    next["inbox"][4]["questionId"] = json!("replacement");
    a.update_snapshot(next);
    assert!(!a.prompt.as_ref().unwrap().current(&a));
    press(&mut a, Char('Y'));
    assert!(a.prompt.is_none());
    assert!(a.info.contains("Question changed"));
}

#[test]
fn ignoring_in_a_tree_targets_one_notice_or_leaves_focus_and_work_untouched() {
    let mut a = attention_app();
    a.data["inbox"] = json!([{"id":"only","kind":"unread","subject":"s"}]);
    keys(&mut a, " e");
    ctrl(&mut a, 'h');
    press(&mut a, Down);
    assert_eq!(a.tree()[a.selected], "r");
    press(&mut a, Char('i'));
    assert_eq!(a.focus, Focus::Tree);
    assert!(a.take_disposition().is_none());
    press(&mut a, Up);
    let mut next = a.data.clone();
    next["inbox"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","kind":"question","subject":"main","questionId":"v2"}));
    a.update_snapshot(next.clone());
    assert_eq!(a.tree()[a.selected], "s");
    press(&mut a, Char('i'));
    let (path, body) = a.take_disposition().unwrap();
    assert_eq!(path, "inbox/only/ignore");
    assert_eq!(body.as_object().unwrap().len(), 1);
    a.receive_disposition(Ok(json!({"itemId":"only"})));
    next["inbox"][0]["id"] = json!("replacement");
    a.update_snapshot(next);
    press(&mut a, Char('i'));
    assert!(a.take_disposition().is_none());
    assert_eq!(a.focus, Focus::Tree);
    assert_eq!(a.data["runs"][1]["status"], "running");
}

#[test]
fn stale_list_revision_offline_and_old_daemons_never_send_ignore() {
    let mut a = attention_app();
    keys(&mut a, " n");
    let mut next = a.data.clone();
    next["inbox"][3]["questionId"] = json!("v2");
    a.update_snapshot(next);
    press(&mut a, Char('i'));
    assert!(a.take_disposition().is_none());
    a.online = false;
    press(&mut a, Char('i'));
    assert!(a.take_disposition().is_none());
    a.online = true;
    ctrl(&mut a, 'i');
    assert!(a.take_disposition().is_none());
    a.data["features"] = Value::Null;
    press(&mut a, Char('i'));
    assert!(a.take_disposition().is_none());
    assert!(a.info.contains("Update the daemon"));
    assert!(!screen(&a, 120).contains("iignore"));
}

#[test]
fn ignored_confirmation_still_requires_full_review_and_i_never_approves() {
    let mut a = attention_app();
    keys(&mut a, " ng");
    press(&mut a, Enter);
    assert_eq!(a.overlay, "Question");
    press(&mut a, Char('i'));
    assert!(a.take_disposition().is_none());
    assert!(a.prompt.as_mut().unwrap().request(Char('Y')).is_none());
    let _ = screen(&a, 110);
    assert!(a.prompt.as_ref().unwrap().seen.get());
    press(&mut a, Esc);
    assert_eq!(a.inbox().len(), 5);
    assert_eq!(a.inbox()[4]["muted"], true);
    assert!(a.take_read().is_none());
}

#[test]
fn foreground_requires_a_complete_unobscured_frame_for_the_right_exchange() {
    for mode in [
        "offline",
        "blurred",
        "preview",
        "pinned",
        "menu",
        "list",
        "activity",
        "wrong source",
        "question",
        "different text",
        "wrapped",
        "selection",
    ] {
        let mut a = console_receipts();
        a.data["inbox"].as_array_mut().unwrap().truncate(1);
        match mode {
            "offline" => a.online = false,
            "blurred" => a.blurred = true,
            "preview" => a.open("s".into()),
            "pinned" => {
                a.open("s".into());
                press(&mut a, Char('p'));
            }
            "menu" => press(&mut a, Char(' ')),
            "list" => keys(&mut a, " n"),
            "activity" => {
                keys(&mut a, " f");
                ctrl(&mut a, 'l');
            }
            "wrong source" => a.data["inbox"][0]["source"] = json!("y"),
            "question" => a.data["inbox"][0]["kind"] = json!("question"),
            "different text" => a.data["entries"][0]["text"] = json!("Other report"),
            "wrapped" => {
                let text = json!("long line ".repeat(500));
                a.data["entries"][0]["text"] = text.clone();
                a.data["exchanges"][0]["answer"] = text;
            }
            "selection" => {
                a.data["entries"][1]["text"] = json!("another line ".repeat(500));
                ctrl(&mut a, 'k');
                let _ = screen(&a, 60);
                keys(&mut a, "ggv");
            }
            _ => unreachable!(),
        }
        let _ = screen(&a, 60);
        dwell(&mut a);
        assert!(a.take_read().is_none(), "{mode}");
    }
    let mut a = console_receipts();
    // Discard the candidates from a frame that never reached the terminal.
    let _ = screen(&a, 120);
    a.overlay = "Inbox".into();
    let _ = screen(&a, 120);
    assert!(a.take_read().is_none());
    a.overlay.clear();
    let _ = screen(&a, 120);
    dwell(&mut a);
    let first = a.take_read().unwrap();
    a.read_failed(&first.0, false, std::time::Instant::now());
    let _ = screen(&a, 120);
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap(), first);
    a.disconnected();
    assert!(a.take_read().is_none());
    a.online = true;
    let _ = screen(&a, 120);
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap(), first);
}

#[test]
fn a_partially_clipped_reply_does_not_suppress_a_complete_following_one() {
    let mut a = console_receipts();
    let long = json!("first answer ".repeat(500));
    a.data["entries"][0]["text"] = long.clone();
    a.data["exchanges"][0]["answer"] = long;
    let _ = screen(&a, 50);
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap().0, "inbox/v/read");
    assert!(a.take_read().is_none());
}

#[test]
fn architect_step_has_a_name_a_clock_and_a_safe_summary() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Sample","adapter":"claude"}],
        "runs":[{"id":"12345678","subject":"s","status":"running","activity":{
            "current":{"tool":"bash","label":"git fetch …","at":crate::transcript::now_ms()-432_000},
            "operations":1
        }}]
    }));
    a.open("s".into());
    let text = screen(&a, 120);
    assert!(text.contains("Architect-Claude12345678"), "{text}");
    assert!(
        text.contains("running7m") && text.contains("gitfetch"),
        "{text}"
    );
    // The longest summary wraps in a narrow pane and keeps its end.
    let label = format!("dmesg | grep pcie && ls *.ts <{}>…", "x".repeat(88));
    a.data["runs"][0]["activity"]["current"]["label"] = json!(label);
    a.data["runs"][0]["activity"]["operations"] = json!(2);
    for width in [56, 120] {
        let text = screen(&a, width);
        for part in ["7m12s·dmesg|greppcie&&ls", "*.ts<xxx", "x>…", "(+1open)"] {
            assert!(text.contains(part), "{part} {text}");
        }
    }
}

#[test]
fn older_child_stays_above_the_next_request() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Sample","adapter":"codex"}],
        "runs":[
            {"id":"first","subject":"s","status":"completed"},
            {"id":"child","subject":"s","parent":"first","executor":"builder","status":"failed",
                "earlierVersion":true,"issue":"timeout"},
            {"id":"second","subject":"s","status":"running"}
        ],
        "entries":[
            {"subject":"s","run":"first","role":"You","text":"before"},
            {"subject":"s","run":"second","role":"You","text":"after"}
        ]
    }));
    a.open("s".into());
    for width in [56, 120] {
        let frame = screen(&a, width);
        let (old, new) = frame.split_once("after").unwrap();
        assert!(
            old.contains("builder")
                && old.contains("Failed")
                && old.contains("Recordedbyanearlierversion"),
            "{frame}"
        );
        assert!(
            !new.contains("builder")
                && !new.contains("Failed")
                && new.contains("Architect-Codexsecond"),
            "{frame}"
        );
    }
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Card(1))
    );
    press(&mut a, Enter);
    let text = screen(&a, 120);
    let (first, second) = text.split_once("after").unwrap();
    assert!(
        first.contains("Executorbuilder") && !second.contains("Executorbuilder"),
        "{text}"
    );
    assert!(first.contains("Recordedbyanearlierversion"), "{text}");
    assert!(
        first.contains("The15-minutelimitnolongerapplies."),
        "{text}"
    );
    assert!(second.contains("Architect-Codexsecond"), "{text}");
}

#[test]
fn subject_and_console_keep_the_client_that_produced_a_reply() {
    for (id, name) in [("codex", "Codex"), ("claude", "Claude"), ("agy", "Agy")] {
        let mut a = app(json!({
         "subjects":[{"id":"s","title":"Library","adapter":"new-client"}],
         "runs":[{"id":"abcdef01234","subject":"s","architect":id,"status":"completed"}],
         "entries":[
             {"subject":"s","run":"abcdef01234","role":"Architect","architect":id,"text":"First result"},
             {"subject":"main","run":"abcdef01234","role":"Library","architect":id,"text":"First result"},
             {"subject":"s","role":"Architect","kind":"status","text":"Legacy label"}
         ]
        }));
        let client = format!("Architect-{name}");
        for width in [58, 120] {
            let main = screen(&a, width);
            assert!(main.contains(&format!("Library·{client}")), "{main}");
        }
        a.open("s".into());
        let text = screen(&a, 120);
        assert_eq!(text.matches(&client).count(), 3, "{text}");
        assert!(
            text.contains(&format!("{client}abcdef01")) && !text.contains("Architect-New"),
            "{text}"
        );
        assert!(text.contains("Legacylabel"), "{text}");
    }
}

#[test]
fn step_time_uses_the_open_tool_and_is_cleared_when_it_finishes() {
    use crate::transcript::current_step;
    for parent in [json!(null), json!("job")] {
        let mut r = json!({"parent":parent,"status":"running","started":1,"activityAt":900_000,
       "activity":{"current":{"tool":"bash","at":500_000,"label":"git fetch …"},"operations":2}});
        assert_eq!(
            current_step(&r, 932_000).unwrap(),
            "Bash · running 7m 12s · git fetch … (+1 open)"
        );
        assert!(current_step(&r, 933_000).unwrap().contains("7m 13s"));
        assert!(current_step(&r, 490_000).unwrap().contains("0s"));
        r["status"] = json!("completed");
        assert!(current_step(&r, 934_000).is_none());
        r["status"] = json!("running");
        r["activity"]["current"] = Value::Null;
        assert!(current_step(&r, 935_000).is_none());
    }
}

#[test]
fn architect_details_follow_the_attempt_at_narrow_and_wide_sizes() {
    let mut a = app(json!({
        "throughSeq":21,
        "subjects":[{"id":"s","title":"Sample","adapter":"codex"}],
        "runs":[{"id":"job","subject":"s","status":"running","attempt":"first","activity":{
            "current":{"tool":"bash","label":"git fetch …","at":crate::transcript::now_ms()-432_000},
            "operations":1
        }}]
    }));
    a.open("s".into());
    for width in [54, 128] {
        let text = screen(&a, width);
        assert!(
            text.contains("running7m") && text.contains("gitfetch"),
            "{text}"
        );
    }
    a.feed = true;
    assert_eq!(a.poll_activity(), vec![("job".into(), 21)]);
    a.receive_activity("job".into(),21,Ok(json!({"run":"job","attempt":"first","tail":[{"kind":"tool.ended","label":"cargo test","outcome":"succeeded"}]})));
    a.draft_mut().expanded = Some("job".into());
    for width in [64, 148] {
        let text = screen(&a, width);
        assert!(text.contains("cargotest"), "{text}");
    }
    let mut next = a.data.clone();
    next["runs"][0]["attempt"] = json!("second");
    next["throughSeq"] = json!(22);
    a.update_snapshot(next);
    assert!(a.activity.is_empty());
    assert_eq!(a.poll_activity(), vec![("job".into(), 22)]);
}

fn running_project() -> App {
    let mut a = app(json!({
      "features":{"send":["queue","interrupt"]},
      "subjects":[{"id":"s","title":"Service","adapter":"claude"}],
      "runs":[{"id":"current","subject":"s","status":"running","attempt":"worker","canInterrupt":true}]
    }));
    a.open("s".into());
    press(&mut a, Char('i'));
    a
}

#[test]
fn send_keys_never_edit_an_ineligible_draft() {
    use crate::shell::SendMode::*;
    use ratatui::crossterm::event::KeyEventKind;
    use ratatui_textarea::CursorMove;
    fn ignored(a: &mut App) {
        let cursor = a.editor().cursor();
        let lines = a.editor().lines().to_vec();
        let selection = a.editor().selection_range();
        let overlay = a.overlay.clone();
        a.draft_mut().text.set_yank_text("clipboard");
        for c in ['x', 'e'] {
            ctrl(a, c);
            assert_eq!(a.editor().cursor(), cursor);
            assert_eq!(a.editor().lines(), lines);
            assert_eq!(a.editor().selection_range(), selection);
            assert_eq!(a.editor().yank_text(), "clipboard");
            assert_eq!(a.overlay, overlay);
            assert!(a.info.is_empty(), "{}", a.info);
        }
    }
    let mut a = running_project();
    a.online = false;
    // A completely empty draft stops the run instead. Offline, nothing is sent.
    ctrl(&mut a, 'x');
    assert!(a.info.contains("Offline"), "{}", a.info);
    assert_eq!(a.editor().lines(), [""]);
    a.info.clear();
    ctrl(&mut a, 'e');
    assert!(a.info.is_empty());
    a.paste("   ");
    press(&mut a, Home);
    ignored(&mut a);
    a.paste("abc");
    assert!(a.send_keys());
    assert!(a.supports_send(Interrupt) && a.supports_send(Queue));
    let t = &mut a.draft_mut().text;
    t.start_selection();
    t.move_cursor(CursorMove::Forward);
    assert!(!a.send_keys());
    assert!(a.request_mode(Some(Interrupt)).is_err());
    ignored(&mut a);
    a.draft_mut().text.cancel_selection();
    for panel in ["Help", "Inbox", "Architect quota"] {
        a.overlay = panel.into();
        ignored(&mut a);
    }
    a.overlay.clear();
    for kind in [KeyEventKind::Release, KeyEventKind::Repeat] {
        for key in ['x', 'e'] {
            a.key(KeyEvent::new_with_kind(
                Char(key),
                KeyModifiers::CONTROL,
                kind,
            ));
            assert!(a.info.is_empty());
        }
    }
    for c in ['x', 'e'] {
        ctrl(&mut a, c);
        assert!(a.info.contains("Offline"));
        a.info.clear();
    }
    for state in [
        "waiting",
        "delegated",
        "queued",
        "completed",
        "cancelled",
        "waiting_quota",
        "uncertain",
    ] {
        a.data["runs"][0]["status"] = json!(state);
        assert!(a.running_draft().is_none());
        ignored(&mut a);
    }
    a.data["runs"][0]["status"] = json!("running");
    for (field, value) in [
        ("cancel", json!(true)),
        ("parent", json!("root")),
        ("attempt", Value::Null),
    ] {
        let old = a.data["runs"][0][field].take();
        a.data["runs"][0][field] = value;
        assert!(a.running_draft().is_none());
        ignored(&mut a);
        a.data["runs"][0][field] = old;
    }
    press(&mut a, Esc);
    assert!(!a.send_keys());
    assert!(a.request_mode(Some(Queue)).is_err());
    ignored(&mut a);
    press(&mut a, Char('p'));
    assert!(a.preview.is_none());
    press(&mut a, Char('i'));
    a.data["features"] = Value::Null;
    ignored(&mut a);
    press(&mut a, End);
    assert_eq!(a.editor().cursor(), (0, 6));
    press(&mut a, Home);
    press(&mut a, Esc);
    press(&mut a, Char('x'));
    assert_eq!(a.editor().lines(), ["bc   "]);
    press(&mut a, Char('$'));
    assert_eq!(a.editor().cursor(), (0, 4));
    a.open("main".into());
    ctrl(&mut a, 'j');
    ctrl(&mut a, 'j');
    a.paste("console");
    press(&mut a, Home);
    press(&mut a, Right);
    assert_eq!(a.editor().cursor(), (0, 1));
    ignored(&mut a);
    assert!(a.request_mode(Some(Queue)).is_err());
}

#[test]
fn draft_text_is_never_underlined() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}]}));
    for subject in ["main", "s"] {
        a.open(subject.into());
        press(&mut a, Char('i'));
        a.paste("letters 汉字\nsecond line");
        for _ in 0..2 {
            let mut t = Terminal::new(TestBackend::new(100, 40)).unwrap();
            t.draw(|f| view::render(f, &a)).unwrap();
            let cells = &t.backend().buffer().content;
            assert!(cells.iter().any(|c| c.symbol() == "汉"));
            assert!(
                cells
                    .iter()
                    .all(|c| !c.modifier.contains(Modifier::UNDERLINED))
            );
            press(&mut a, Esc);
        }
    }
}

#[test]
fn append_and_insert_reach_the_draft_from_every_reader() {
    for (subject, pinned) in [(false, false), (true, false), (true, true)] {
        let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}],
            "exchanges":[{"id":"m","status":"done","text":"first last"}],
            "entries":[{"subject":"s","role":"You","text":"first last"}]}));
        if subject {
            a.open("s".into());
            if pinned {
                press(&mut a, Char('p'));
            }
        }
        press(&mut a, Char('i'));
        a.paste("  one two");
        for (key, cursor) in [('A', (0, 9)), ('I', (0, 2))] {
            press(&mut a, Esc);
            keys(&mut a, "0w");
            ctrl(&mut a, 'k');
            screen(&a, 120);
            // A selection owns its keys until it ends.
            keys(&mut a, "v");
            press(&mut a, Char(key));
            assert!(!a.inserting() && a.selecting());
            press(&mut a, Esc);
            press(&mut a, Char(key));
            assert!(a.inserting(), "{key} {subject} {pinned}");
            assert_eq!(a.editor().cursor(), cursor);
        }
        assert_eq!(a.preview.is_some(), subject && !pinned);
        assert_eq!(a.editor().lines(), ["  one two"]);
    }
}

#[test]
fn an_unfinished_draft_command_owns_the_next_key() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"logs"}]}));
    a.open("s".into());
    ctrl(&mut a, 'j');
    a.paste("one two");
    press(&mut a, Char('d'));
    assert!(bottom(&a, 120).starts_with(" NORMAL d Draft"));
    // Without a command `p` pins the preview.
    press(&mut a, Char('p'));
    assert!(a.preview.is_some());
    assert!(bottom(&a, 120).starts_with(" NORMAL  Draft"));
    for key in [Char('q'), Esc, Tab, Char('X'), Char('R'), Char(' ')] {
        press(&mut a, Char('d'));
        press(&mut a, key);
        assert!(a.preview.is_some() && a.shortcuts.is_none(), "{key:?}");
        assert_eq!(a.focus, Focus::Input, "{key:?}");
        assert!(a.info.is_empty(), "{key:?} {}", a.info);
    }
    // Pasted text breaks it off as well.
    press(&mut a, Char('d'));
    a.paste("!");
    press(&mut a, Char('d'));
    assert_eq!(a.editor().lines(), ["one two!"]);
    press(&mut a, Esc);
    press(&mut a, Char('p'));
    assert!(a.preview.is_none());
}

#[test]
fn undo_updates_the_stored_draft_with_its_recipient() {
    use std::{fs, os::unix::fs::DirBuilderExt};
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let file = state.join("drafts/draft-main.json");
    let mut a = App {
        online: true,
        ..Default::default()
    };
    a.enable_drafts(&state);
    a.open("main".into());
    a.paste("first\nsecond");
    let stored = fs::read(&file).unwrap();
    keys(&mut a, "ddx");
    assert_ne!(fs::read(&file).unwrap(), stored);
    keys(&mut a, "dd");
    assert!(!file.exists());
    keys(&mut a, "uuu");
    assert_eq!(fs::read(&file).unwrap(), stored);
    // A restored draft starts without history.
    let mut restored = App {
        online: true,
        ..Default::default()
    };
    restored.enable_drafts(&state);
    restored.open("main".into());
    keys(&mut restored, "u");
    assert_eq!(restored.editor().lines(), ["first", "second"]);
    assert_eq!(fs::read(&file).unwrap(), stored);
    fs::remove_dir_all(state).unwrap();
}

#[test]
fn send_hints_follow_the_daemon_and_specific_worker() {
    use crate::shell::SendMode::*;
    let mut a = running_project();
    let empty = screen(&a, 120);
    assert!(!empty.contains("Ctrl+Xinterrupt") && empty.contains("Ctrl+Xstop"));
    a.paste("revise");
    assert!(!screen(&a, 120).contains("Ctrl+Xstop"));
    for width in [58, 120] {
        let s = screen(&a, width);
        assert!(s.contains("Ctrl+X") && s.contains("Ctrl+E"), "{s}");
    }
    a.overlay = "Help".into();
    assert!(screen(&a, 120).contains("Ctrl+Xinterruptandsend"));
    a.data["features"]["send"] = json!(["interrupt"]);
    let only_x = screen(&a, 120);
    assert!(only_x.contains("Ctrl+X") && !only_x.contains("Ctrl+E"));
    a.data["features"]["send"] = json!(["queue", "interrupt"]);
    a.data["runs"][0]["canInterrupt"] = Value::Null;
    assert!(a.supports_send(Queue));
    assert!(!a.supports_send(Interrupt));
    let unsupported = screen(&a, 120);
    assert!(
        unsupported.contains("lacksnativeinterrupt") && !unsupported.contains("Ctrl+Xinterrupt")
    );
    a.overlay.clear();
    a.data["subjects"][0]["adapter"] = json!("agy");
    a.online = false;
    press(&mut a, Home);
    press(&mut a, Right);
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().cursor(), (0, 1));
    assert_eq!(a.editor().lines(), ["revise"]);
    assert!(a.info.is_empty());
    ctrl(&mut a, 'e');
    assert!(a.info.contains("Offline"));
    a.info.clear();
    assert!(a.request_mode(Some(Interrupt)).is_err());
    a.data["features"] = Value::Null;
    let legacy = screen(&a, 120);
    assert!(!legacy.contains("Ctrl+X") && !legacy.contains("Ctrl+E"));
    assert!(a.request_mode(Some(Queue)).is_err());
    press(&mut a, Home);
    ctrl(&mut a, 'e');
    assert_eq!(a.editor().cursor(), (0, 0));
    let ordinary = a.request().unwrap();
    assert_eq!(ordinary.0, "subjects/s/send");
    assert!(ordinary.1.get("mode").is_none());
}

#[test]
fn restored_send_modes_cannot_silently_target_the_next_attempt() {
    use crate::shell::SendMode::*;
    use std::os::unix::fs::DirBuilderExt;
    for (mode, name) in [(Interrupt, "interrupt"), (Queue, "queue")] {
        let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&state)
            .unwrap();
        let mut a = running_project();
        a.enable_drafts(&state);
        a.paste("one correction");
        let original = a.request_mode(Some(mode)).unwrap();
        assert_eq!(original.0, "subjects/s/send");
        assert_eq!(
            original.1,
            json!({"text":"one correction","mode":name,"expectedRun":"current","expectedAttempt":"worker","requestId":original.1["requestId"]})
        );
        a.save().unwrap();
        let file = state.join("drafts/draft-s.json");
        let doc: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(doc["recipient"][1]["mode"], name);
        let mut restored = app(a.data.clone());
        restored.enable_drafts(&state);
        restored.open("s".into());
        press(&mut restored, Char('i'));
        assert_eq!(restored.request_mode(Some(mode)).unwrap(), original);
        assert!(restored.request().unwrap_err().contains("unconfirmed"));
        restored.data["runs"][0]["attempt"] = json!("another");
        assert!(
            restored
                .request_mode(Some(mode))
                .unwrap_err()
                .contains("unconfirmed")
        );
        assert_eq!(restored.editor().lines(), ["one correction"]);
        restored.paste("!");
        let edited = restored.request_mode(Some(mode)).unwrap();
        assert_ne!(edited.1["requestId"], original.1["requestId"]);
        assert_eq!(edited.1["expectedAttempt"], "another");
        std::fs::remove_dir_all(state).unwrap();
    }
}

#[test]
fn send_receipts_and_queued_answers_change_in_place_at_two_widths() {
    let mut a = running_project();
    a.data["entries"] = json!([{"role":"You","id":"message","subject":"s","run":"current","text":"first text","inputId":"n"}]);
    for (mode, status, want) in [
        ("step", "sending", "Queued·readafterthecurrentstep"),
        ("step", "queued", "Queued·readafterthecurrentstep"),
        ("interrupt", "sending", "Interrupting…"),
        ("interrupt", "queued", "Interrupting…"),
        ("interrupt", "interrupted", "Interrupted"),
        ("interrupt", "completed", "Processed"),
        ("queue", "held", "Waitingforthisturntofinish"),
        ("queue", "released", "Nextturn"),
        ("queue", "rejected", "Notdelivered"),
    ] {
        a.data["inputs"] = json!([{"id":"n","subject":"s","run":"current","text":"first text","mode":mode,"status":status}]);
        for w in [44, 132] {
            // Ignore vertical frame cells between the wrapped header rows.
            let s = screen(&a, w).replace('│', "");
            assert!(s.contains(want), "{w} {s}");
            assert_eq!(s.matches("firsttext").count(), 1);
        }
    }
    a.data["entries"][0]["role"] = json!("Not delivered");
    a.data["entries"][0]["kind"] = json!("status");
    assert_eq!(screen(&a, 120).matches("firsttext").count(), 1);
    a.data["inputs"] = json!([]);
    for w in [40, 132] {
        a.data["entries"] = json!([{"id":"answer","inputId":"answer","role":"You","subject":"s","run":"current","text":"answer text","pendingAnswer":true}]);
        let waiting = screen(&a, w);
        assert!(waiting.contains("You·working·receiptpending"));
        assert_eq!(waiting.matches("answertext").count(), 1);
        a.data["entries"][0]["pendingAnswer"] = Value::Null;
        assert!(!screen(&a, w).contains("receiptpending"));
        a.data["entries"][0]["role"] = json!("Not delivered");
        let refused = screen(&a, w);
        assert!(refused.contains("Notdelivered"));
        assert_eq!(refused.matches("answertext").count(), 1);
    }
}

#[test]
fn console_enter_follows_the_selected_dispatch_or_mirrored_entry() {
    use crate::transcript::Message;
    for (from, to) in [
        (Message::Prompt(0), 0),
        (Message::Entry(2), 1),
        (Message::Entry(3), 0),
    ] {
        let mut a = app(json!({
            "subjects":[{"id":"s","title":"Shared"},{"id":"other","title":"Shared"}],
            "runs":[{"id":"first","subject":"s","status":"completed"},{"id":"second","subject":"other","status":"running"}],
            "exchanges":[{"id":"x1","subject":"s","run":"first","text":"Start","status":"done"},
                         {"id":"x2","subject":"other","run":"second","text":"Start","status":"done"}],
            "entries":[
                {"id":"u","subject":"s","run":"first","role":"You","text":"Start"},
                {"id":"a","subject":"s","run":"first","role":"Architect","text":"Answer"},
                {"id":"a","subject":"main","run":"first","role":"Shared","text":"Answer"},
                {"id":"c","subject":"main","run":"x1","role":"Console","text":"Dispatched"}
            ]
        }));
        ctrl(&mut a, 'k');
        screen(&a, 130);
        assert!(a.draft().reader.borrow_mut().locate(from));
        press(&mut a, Enter);
        assert_eq!(a.current(), "s");
        screen(&a, 130);
        assert_eq!(
            a.draft().reader.borrow().message(),
            Some(Message::Entry(to))
        );
    }
}

#[test]
fn parallel_starts_have_distinct_completion_receipts() {
    let mut a = app(json!({}));
    a.activity.insert(
        "r".into(),
        json!({"tail":[
            {"kind":"tool.started","seq":1,"label":"Bash"},
            {"kind":"tool.started","seq":2,"label":"Bash"},
            {"kind":"tool.ended","seq":3,"label":"Bash","startedSeq":2,"outcome":"succeeded"}
        ]}),
    );
    for status in ["running", "completed"] {
        let mut lines = vec![];
        let r = json!({"id":"r","status":status});
        crate::transcript::activity_detail_lines(&mut lines, &a, &r, 6, "");
        let txt = lines.iter().map(ToString::to_string).collect::<String>();
        assert_eq!(
            txt.matches("… Bash").count(),
            usize::from(status == "running")
        );
        assert_eq!(txt.matches("✓ Bash").count(), 1);
    }
}

#[test]
fn client_retry_follows_only_the_active_architect_in_console_and_project() {
    use crate::transcript::{current_step, now_ms, state, wait_status};
    let now = now_ms();
    for linked in [true, false] {
        let mut a = app(json!({
            "subjects":[{"id":"s","title":"Build","adapter":"local"}],
            "entries":[{"id":"e","run":"run","subject":"s","role":"You","text":"Prepare"}],
            "runs":[{"id":"run","subject":"s","status":"running","attempt":"active",
                "nativeQuotaRetryAt":now+90000,"activity":{"requestStartedAt":now}}]
        }));
        if linked {
            a.data["exchanges"] = json!([
                {"id":"first","run":"run","subject":"s","text":"Prepare","status":"done"},
                {"id":"second","run":"run","subject":"s","text":"Follow up","status":"done"}
            ]);
        }
        let stage = screen(&a, 90);
        assert_eq!(stage.matches("Clientretryin").count(), 1, "{stage}");
        assert!(stage.contains("Clientquotawait"));
        a.open("s".into());
        for width in [48, 120] {
            let text = screen(&a, width);
            assert!(text.contains("Clientretryin"), "{text}");
            assert!(!text.contains("Waitingformodel"));
        }
        let r = &mut a.data["runs"][0];
        assert_eq!(state(r), "Client quota wait");
        assert_eq!(wait_status(r, now).unwrap(), "Client retry in 1m 30s");
        r["nativeQuotaWindowMinutes"] = json!(300);
        assert_eq!(wait_status(r, now).unwrap(), "Client retry in 1m 30s · 5h");
        r["nativeQuotaWindowMinutes"] = json!(10080);
        assert!(wait_status(r, now).unwrap().ends_with(" · 7d"));
        assert!(wait_status(r, now + 90000).is_none());
        assert!(
            current_step(r, now + 90000)
                .unwrap()
                .contains("Waiting for model")
        );
        for (field, value) in [
            ("cancel", json!(true)),
            ("ended", json!(now)),
            ("parent", json!("owner")),
            ("status", json!("waiting_quota")),
            ("attempt", Value::Null),
            ("nativeQuotaRetryAt", json!("private")),
        ] {
            let mut changed = r.clone();
            changed[field] = value;
            assert!(wait_status(&changed, now).is_none());
            assert_ne!(state(&changed), "Client quota wait");
        }
    }
}

#[test]
fn native_subagents_follow_their_architect_in_console_preview_tab_and_activity() {
    for pinned in [false, true] {
        let mut a = app(json!({
            "subjects":[{"id":"s","title":"Build","adapter":"local","delegation":"off"}],
            "exchanges":[
                {"id":"first","run":"run","subject":"s","text":"Prepare","status":"done"},
                {"id":"second","run":"run","subject":"s","text":"Follow up","status":"done"}
            ],
            "entries":[{"id":"e","run":"run","subject":"s","role":"You","text":"Prepare"}],
            "runs":[{"id":"run","subject":"s","status":"running","attempt":"active",
                "activity":{"subagents":{"items":[
                    {"slot":1,"role":"explore","step":"read","status":"running","tokens":11085,"tools":3},
                    {"slot":2,"role":"review","status":"completed","tokens":0},
                    {"slot":3,"status":"unknown"}
                ]}}}]
        }));
        let stage = screen(&a, 120);
        assert_eq!(stage.matches("Subagents3").count(), 1, "{stage}");
        assert!(stage.find("Followup") < stage.find("Subagents3"));
        assert!(stage.contains("Running1") && stage.contains("11085tokens"));
        a.open("s".into());
        if pinned {
            press(&mut a, Char('p'));
        }
        for width in [48, 150] {
            let text = screen(&a, width);
            for value in [
                "#1●",
                "Reading",
                "11085tokens",
                "#2✓",
                "0tokens",
                "#3?",
                "—tokens",
            ] {
                assert!(text.contains(value), "missing {value}: {text}");
            }
            assert!(!text.contains("Delegated") && !text.contains("Workers"));
        }
        press(&mut a, Enter);
        let details = screen(&a, 150);
        assert!(
            details.contains("Explore·Reading·Tools3·11085tokens"),
            "{details}"
        );
        assert!(details.contains("Review·Completed·0tokens"));
        a.data["runs"][0]["activity"]["subagents"]["items"][0]["tokens"] = json!(11092);
        let changed = screen(&a, 150);
        assert!(changed.contains("11092tokens") && !changed.contains("11085tokens"));
        if pinned {
            press(&mut a, Char(' '));
            press(&mut a, Char('f'));
            let both = screen(&a, 170);
            assert_eq!(both.matches("Subagents3").count(), 2, "{both}");
            assert_eq!(both.matches("11092tokens").count(), 2, "{both}");
        }
    }
}

#[test]
fn native_subagents_separate_unfinished_history_and_move_revived_slots_once() {
    use crate::transcript::subagent_lines;
    let previous = json!({"slot":1,"status":"unknown","previousSession":true,
        "title":"Check earlier changes"});
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Build","adapter":"local"}],
        "exchanges":[{"id":"x","run":"r","subject":"s","text":"Continue","status":"done"}],
        "entries":[{"id":"e","run":"r","subject":"s","role":"You","text":"Continue"}],
        "runs":[{"id":"r","subject":"s","status":"running","attempt":"a",
            "activity":{"subagents":{"items":[previous,
                {"slot":2,"status":"running","resumed":true,"tokens":31},
                {"slot":3,"status":"running","resumed":true,"tokens":72}
            ]}}}]
    }));
    let check = |text: &str| {
        assert!(text.contains("Subagents2·Running2"), "{text}");
        assert!(text.contains("Previoussession·1unfinished"), "{text}");
        assert!(text.contains("#1○Notresumed·Checkearlierchanges"), "{text}");
        assert!(!text.contains("Unconfirmed") && !text.contains("—tokens"));
        assert!(text.find("#3●") < text.find("#1○"));
    };
    check(&screen(&a, 180));
    a.open("s".into());
    check(&screen(&a, 180));
    a.data["runs"][0]["activity"]["subagents"]["items"][0] =
        json!({"slot":1,"status":"running","resumed":true,"tokens":99});
    let current = screen(&a, 180);
    assert!(
        current.contains("Subagents3·Running3") && current.contains("99tokens"),
        "{current}"
    );
    assert!(!current.contains("Previoussession") && !current.contains("Notresumed"));
    // The popup can leave part of the underlying console visible.
    for lines in [
        crate::transcript::stage(&a, 120).0,
        crate::transcript::transcript(&a, "s", None, 120).0,
    ] {
        let text = lines.iter().map(ToString::to_string).collect::<String>();
        assert_eq!(text.matches("#1 ●").count(), 1, "{text}");
        assert_eq!(text.matches("Subagents 3").count(), 1, "{text}");
        assert!(!text.contains("Not resumed"));
    }

    let mut r = json!({"status":"running","activity":{"subagents":{"items":[previous]}}});
    for locale in [None, Some("zh-CN")] {
        crate::i18n::select(locale);
        for width in [0, 1, 7, 14, 28, 50, 120] {
            let mut lines = vec![];
            subagent_lines(&mut lines, &r, width, false);
            assert_eq!(lines.len(), 2);
            assert!(lines.iter().all(|line| line.width() <= width));
            if width > 40 {
                assert!(
                    lines[0]
                        .to_string()
                        .contains(crate::i18n::tr("Previous session"))
                );
                assert!(
                    lines[1]
                        .to_string()
                        .contains(crate::i18n::tr("Not resumed"))
                );
            }
        }
    }
    crate::i18n::select(None);
    r["status"] = json!("completed");
    r["activity"]["subagents"]["items"][0]["title"] = json!("private\ntext");
    r["activity"]["subagents"]["truncated"] = json!(true);
    let mut lines = vec![];
    subagent_lines(&mut lines, &r, 100, true);
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[1].to_string().trim(), "#1 ○ Not resumed");
    assert!(lines[2].to_string().contains("More subagents not shown"));
    r["activity"]["subagents"]["items"][0]["previousSession"] = Value::Null;
    lines.clear();
    subagent_lines(&mut lines, &r, 100, true);
    assert!(lines[0].to_string().contains("Subagents 1+"));
    assert!(lines[1].to_string().contains("? Unconfirmed"));
}

#[test]
fn native_subagents_do_not_leak_across_runs_or_require_a_console_dispatch() {
    use crate::transcript::{Message, stage, transcript};
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Build"}],
        "runs":[
            {"id":"old","subject":"s","status":"completed","ended":500,
             "activity":{"subagents":{"items":[{"slot":1,"status":"completed","tokens":300}]}}},
            {"id":"job","parent":"old","subject":"s","status":"completed","ended":400,
             "activity":{"subagents":{"items":[{"slot":1,"status":"completed","tokens":900}]}}},
            {"id":"new","subject":"s","status":"running","activity":{"subagents":{"items":[
                {"slot":1,"status":"running","tokens":700}
            ]}}}
        ],
        "entries":[{"id":"e","subject":"s","role":"You","run":"old","text":"Earlier"}]
    }));
    let (_, starts, _) = stage(&a, 120);
    assert!(starts.iter().any(|(_, m)| *m == Message::Card(2)));
    let console = screen(&a, 120);
    assert!(console.contains("700tokens") && !console.contains("300tokens"));
    let rows = |expanded| {
        transcript(&a, "s", expanded, 110)
            .0
            .iter()
            .map(ToString::to_string)
            .collect::<String>()
    };
    assert!(!rows(None).contains("300 tokens"));
    assert!(rows(Some(0)).contains("300 tokens"));
    assert!(!rows(Some(1)).contains("900 tokens"));
    a.data["runs"][2]["activity"] = Value::Null;
    assert!(!screen(&a, 120).contains("Subagents"));
}

#[test]
fn native_subagent_captions_follow_evidence_age_and_physical_cell_limits() {
    use crate::transcript::{now_ms, subagent_lines};
    let now = now_ms();
    let mut r = json!({"status":"running","activity":{"subagents":{"items":[{
        "slot":1,"status":"running","step":"command","tokens":0,"tools":4,
        "title":"Check races","action":"cargo test …","summary":{"text":"Comparing traces","at":now},
        "progress":{"text":"Checking a snapshot","at":now}
    }]}}});
    let row = |r: &Value, width| {
        let mut lines = vec![];
        subagent_lines(&mut lines, r, width, true);
        assert_eq!(lines.len(), 2);
        assert!(
            lines.iter().all(|l| l.width() <= width),
            "{width} {lines:?}"
        );
        lines[1].to_string()
    };
    let text = row(&r, 110);
    assert!(
        text.contains("Comparing traces")
            && !text.contains("Checking a snapshot")
            && !text.contains("cargo test")
    );
    r["activity"]["subagents"]["items"][0]["summary"]["at"] = json!(now - 120_000);
    r["activity"]["subagents"]["items"][0]["at"] = json!(now);
    assert!(row(&r, 110).contains("Checking a snapshot"));
    for names in [
        "修改 src/core/db.ts:12、observe() 和 --json …",
        "看 <linux/gpio.h> 的 irq[0](dev)，status = {1}",
        "dmesg | grep pcie && API_TOKEN=***",
    ] {
        r["activity"]["subagents"]["items"][0]["progress"]["text"] = json!(names);
        assert!(row(&r, 110).contains(names), "{names}");
    }
    let escaped = json!(r"int (\*probe)(struct pci_dev \*dev)");
    r["activity"]["subagents"]["items"][0]["progress"]["text"] = escaped;
    assert!(row(&r, 110).contains("int (*probe)(struct pci_dev *dev)"));
    for value in [
        json!("line\nhidden"),
        json!("bad\u{202e}txt"),
        json!(false),
        json!("p".repeat(121)),
        json!("raw\u{1b}[31m"),
    ] {
        r["activity"]["subagents"]["items"][0]["progress"]["text"] = value;
        assert!(row(&r, 110).contains("Check races · cargo test …"));
    }
    r["activity"]["subagents"]["items"][0]["action"] = Value::Null;
    assert!(row(&r, 110).contains("Check races · Running command"));
    r["activity"]["subagents"]["items"][0]["title"] = Value::Null;
    r["activity"]["subagents"]["items"][0]["step"] = json!("search");
    assert!(row(&r, 110).contains("Searching"));
    r["activity"]["subagents"]["items"][0]["step"] = Value::Null;
    assert!(row(&r, 110).contains("Running"));
    r["activity"]["subagents"]["items"][0]["summary"] =
        json!({"at":now,"text":"复核🦀e\u{301}".repeat(18)});
    for width in 1..=148 {
        let text = row(&r, width);
        if width >= 24 {
            assert!(
                text.contains("复核") && text.contains('0'),
                "{width} {text}"
            );
        }
    }
    r["activity"]["subagents"]["items"][0]["status"] = json!("completed");
    r["activity"]["subagents"]["items"][0]["title"] = json!("Check races");
    let text = row(&r, 100);
    assert!(text.contains("Completed · Check races") && !text.contains("复核"));
}

#[test]
fn native_subagent_rows_fit_cells_and_ignore_untrusted_labels_in_both_languages() {
    use crate::transcript::subagent_lines;
    let mut r = json!({"status":"running","activity":{"subagents":{"truncated":true,"items":[
        {"slot":1,"status":"running","step":"command","tokens":12345,"tools":200,"resumed":true},
        {"slot":2,"status":"stopped"},
        {"slot":3,"status":"failed","tokens":1},
        {"slot":4,"status":"running","role":"secret","step":"secret","tokens":"secret"}
    ]}}});
    for locale in [None, Some("zh-CN")] {
        crate::i18n::select(locale);
        let running = json!({"status":"running","activity":{"current":{"tool":"subagent","label":"Subagent","at":100}}});
        let step = crate::transcript::current_step(&running, 1100).unwrap();
        assert_eq!(step.matches(crate::i18n::tr("Subagent")).count(), 1);
        for width in 1..=104 {
            let mut lines = vec![];
            subagent_lines(&mut lines, &r, width, true);
            assert_eq!(lines.len(), 5);
            assert!(
                lines.iter().all(|l| l.width() <= width),
                "{width}: {lines:?}"
            );
            assert!(lines.iter().all(|l| !l.to_string().contains("secret")));
            if width > 30 {
                assert!(lines[0].to_string().contains("4+"));
                assert!(lines[1].to_string().contains("12345"));
                assert!(lines[2].to_string().contains('■'));
                assert!(lines[3].to_string().contains('✗'));
                assert!(lines[4].to_string().contains('—'));
            }
            if locale.is_some() && width >= 55 {
                assert!(lines[0].to_string().contains("子代理"));
                assert!(lines[1].to_string().contains("运行命令"));
            }
            if width >= 55 {
                assert!(lines[1].to_string().contains(crate::i18n::tr("Resumed")));
            }
        }
    }
    crate::i18n::select(None);
    r["status"] = json!("completed");
    let mut lines = vec![];
    subagent_lines(&mut lines, &r, 100, true);
    assert!(lines[1].to_string().contains("Unconfirmed"));
}

#[test]
fn enter_expands_only_the_selected_run_and_requests_only_its_activity() {
    use crate::transcript::Message;
    for pinned in [false, true] {
        let mut a = app(json!({
            "throughSeq":7,
            "subjects":[{"id":"s","title":"Review","adapter":"claude"}],
            "runs":[
                {"id":"old","subject":"s","status":"completed","started":500,"ended":1000,
                    "attempt":"a","activity":{"completed":2},"usage":{"tokens":42}},
                {"id":"new","subject":"s","status":"running","started":1500,
                    "attempt":"b","activity":{"completed":1},"usage":{"tokens":77}}
            ],
            "entries":[
                {"id":"e1","subject":"s","role":"You","run":"old","text":"First request"},
                {"id":"e2","subject":"s","role":"Architect","run":"old","text":"First answer"},
                {"id":"e3","subject":"s","role":"You","run":"new","text":"Second request"}
            ]
        }));
        a.open("s".into());
        if pinned {
            press(&mut a, Char('p'));
        }
        let _ = screen(&a, 140);
        assert!(a.draft().reader.borrow_mut().locate(Message::Entry(2)));
        press(&mut a, Enter);
        let text = screen(&a, 140);
        assert_eq!(text.matches("Usage").count(), 1, "{text}");
        assert!(text.contains(r#"Usage{"tokens":77}"#), "{text}");
        assert!(text.find("Secondrequest") < text.find("Usage"), "{text}");
        assert_eq!(a.poll_activity(), vec![("new".into(), 7)]);
        assert!(a.draft().reader.borrow_mut().locate(Message::Entry(1)));
        press(&mut a, Enter);
        let earlier = screen(&a, 140);
        assert_eq!(earlier.matches("Usage").count(), 1, "{earlier}");
        assert!(earlier.contains(r#"Usage{"tokens":42}"#), "{earlier}");
        assert!(
            earlier.find("Usage") < earlier.find("Secondrequest"),
            "{earlier}"
        );
        assert_eq!(a.poll_activity(), vec![("old".into(), 7)]);
        a.receive_activity(
            "new".into(),
            7,
            Ok(json!({"run":"new","attempt":"b",
            "tail":[{"kind":"tool.ended","label":"Other timeline"}]})),
        );
        assert!(!screen(&a, 140).contains("Othertimeline"));
        press(&mut a, Enter);
        assert!(!screen(&a, 140).contains("Usage"));
    }
}

#[test]
fn held_turn_follows_live_work_in_short_previews_and_pinned_tabs() {
    use crate::transcript::{Message, transcript};
    for pinned in [false, true] {
        let mut a = running_project();
        press(&mut a, Esc);
        if pinned {
            press(&mut a, Char('p'));
        }
        let children: Vec<_> = (1..=12)
            .map(|slot| json!({"slot":slot,"status":"completed","title":"Build"}))
            .collect();
        a.data["runs"][0]["activity"] = json!({"subagents":{"items":children}});
        a.data["runs"][0]["inputClosed"] = json!(true);
        a.data["runs"][0]["interimReply"] =
            json!({"id":"report","attempt":"worker","at":1,"text":"Interim review"});
        a.data["entries"] = json!([
            {"id":"old","role":"You","subject":"s","run":"current","text":"start"},
            {"id":"note","role":"You","subject":"s","run":"current","inputId":"note","text":"check startup"}
        ]);
        a.data["inputs"] = json!([
            {"id":"note","subject":"s","run":"current","text":"check startup","status":"held","mode":"queue"}
        ]);
        let mut t = Terminal::new(TestBackend::new(100, 24)).unwrap();
        t.draw(|f| view::render(f, &a)).unwrap();
        let visible = t
            .backend()
            .buffer()
            .content
            .iter()
            .map(|c| c.symbol())
            .collect::<String>()
            .replace(' ', "");
        assert!(visible.contains("Waitingforthisturntofinish"), "{visible}");
        assert_eq!(visible.matches("checkstartup").count(), 1, "{visible}");
        for expanded in [None, Some(0)] {
            let (lines, starts) = transcript(&a, "s", expanded, 78);
            assert_eq!(starts.last().unwrap().1, Message::Entry(1));
            let text = lines.iter().map(ToString::to_string).collect::<String>();
            assert_eq!(text.matches("check startup").count(), 1);
            assert!(text.find("Interim review") < text.find("check startup"));
        }
        // Delivery promotes the same identity to the next turn. A cancellation
        // instead replaces the held row with its single terminal receipt.
        for released in [true, false] {
            let mut data = a.data.clone();
            data["runs"][0]["status"] = json!(if released { "completed" } else { "cancelled" });
            if released {
                data["runs"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"id":"next","subject":"s","status":"running","attempt":"other"}));
                data["inputs"][0]["status"] = json!("released");
                data["inputs"][0]["run"] = json!("next");
                data["entries"][1]["run"] = json!("next");
            } else {
                data["inputs"][0]["status"] = json!("rejected");
                data["entries"][1]["kind"] = json!("status");
                data["entries"][1]["role"] = json!("Not delivered");
            }
            let (lines, _) = transcript(&app(data), "s", None, 78);
            let text = lines.iter().map(ToString::to_string).collect::<String>();
            assert_eq!(text.matches("check startup").count(), 1);
            assert!(!text.contains("Waiting for this turn"));
            assert!(text.contains(if released {
                "Next turn"
            } else {
                "Not delivered"
            }));
            if released {
                assert!(text.find("check startup") < text.find("Architect-Claude next"));
            }
        }
    }
}

#[test]
fn grouped_turns_keep_late_reports_receipts_and_reader_addresses() {
    use crate::transcript::{Message, transcript};
    let a = app(json!({
        "subjects":[{"id":"s","title":"Build","adapter":"codex"},{"id":"x","title":"Other"}],
        "runs":[
            {"subject":"x","id":"extra","status":"completed"},
            {"subject":"s","id":"one","status":"completed","architect":"claude"},
            {"subject":"s","id":"two","status":"running","architect":"codex"},
            {"subject":"s","id":"child1","parent":"one","executor":"builder","status":"failed","earlierVersion":true,"issue":"timeout","result":"Old failure"},
            {"subject":"s","id":"child2","parent":"one","executor":"tester","status":"completed"},
            {"subject":"x","id":"foreign","parent":"one","executor":"foreign","status":"failed"}
        ],
        "inputs":[
            {"subject":"x","id":"outside","text":"foreign"},
            {"subject":"s","id":"orphan","run":"one","status":"unknown","text":"orphaned input"},
            {"subject":"s","id":"deferred","run":"one","status":"held","mode":"queue","text":"held draft"},
            {"subject":"s","id":"extra","run":"one","status":"completed","text":"correction"}
        ],
        "entries":[
            {"subject":"s","role":"Aeolus","text":"Imported conversation"},
            {"subject":"x","role":"You","text":"foreign"},
            {"subject":"s","role":"You","text":"Start build","run":"one"},
            {"subject":"s","run":"child1","kind":"assignment","role":"Delegated task","text":"Full assignment"},
            {"subject":"s","run":"two","role":"You","text":"Next request"},
            {"subject":"s","run":"child1","kind":"job_result","role":"Execution result","text":"Late report"},
            {"subject":"s","run":"child2","kind":"job_result","role":"Execution result","text":"Late check"},
            {"subject":"s","role":"You","inputId":"extra","text":"correction"},
            {"subject":"s","run":"two","role":"You","inputId":"deferred","text":"held draft"},
            {"subject":"s","run":"missing","role":"Aeolus","text":"Unlinked note"}
        ]
    }));
    for width in [28, 120] {
        for expanded in [None, Some(1), Some(2), Some(3), Some(4)] {
            let (lines, starts) = transcript(&a, "s", expanded, width);
            let text = lines
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\n");
            let (first, second) = text.split_once("Next request").unwrap();
            for fragment in [
                "Imported conversation",
                "Start build",
                "correction",
                "orphaned input",
                "Architect-Claude one",
                "builder",
                "tester",
                "Recorded by an earlier version",
                "15-minute limit no longer applies",
            ] {
                assert_eq!(first.matches(fragment).count(), 1, "{text}");
                assert!(!second.contains(fragment), "{text}");
            }
            for fragment in [
                "Architect-Codex two",
                "Unlinked note",
                "held draft",
                "Waiting for this turn to finish",
            ] {
                assert_eq!(second.matches(fragment).count(), 1, "{text}");
                assert!(!first.contains(fragment), "{text}");
            }
            assert!(!text.contains("foreign"), "{text}");
            for fragment in ["Full assignment", "Late report", "Old failure"] {
                assert_eq!(first.contains(fragment), expanded == Some(3), "{text}");
            }
            assert_eq!(first.contains("Late check"), expanded == Some(4), "{text}");
            assert_eq!(
                text.matches("Usage unknown").count(),
                usize::from(expanded.is_some()),
                "{text}"
            );
            let addresses = starts.iter().map(|(_, m)| *m).collect::<Vec<_>>();
            assert!(addresses.contains(&Message::Input(0)));
            assert!(addresses.contains(&Message::Entry(4)));
            assert!(addresses.contains(&Message::Entry(8)));
            assert!(!addresses.contains(&Message::Input(1)));
            assert_eq!(
                addresses
                    .iter()
                    .filter(|&&m| matches!(m, Message::Card(_)))
                    .count(),
                if matches!(expanded, Some(3 | 4)) {
                    1
                } else {
                    2
                }
            );
            for index in [3, 4] {
                let job = if expanded == Some(index) {
                    Message::Run(index)
                } else {
                    Message::Card(index)
                };
                let at = |message| addresses.iter().position(|m| *m == message).unwrap();
                assert!(at(Message::Input(0)) < at(job) && at(job) < at(Message::Entry(4)));
            }
            assert!(addresses.ends_with(&[
                if expanded == Some(2) {
                    Message::Run(2)
                } else {
                    Message::Summary
                },
                Message::Entry(8),
            ]));
        }
    }
}

#[test]
fn grouped_turns_keep_selection_when_a_previous_turn_gains_a_report() {
    use crate::transcript::Message;
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Build"}],
        "runs":[
            {"subject":"s","id":"one","status":"completed"},
            {"subject":"s","id":"old","parent":"one","executor":"builder","status":"failed"},
            {"subject":"s","id":"two","status":"running"}
        ],
        "entries":[
            {"subject":"s","run":"one","role":"You","text":"First"},
            {"subject":"s","run":"two","role":"You","text":"Copy this sentence"}
        ]
    }));
    a.open("s".into());
    press(&mut a, Char('p'));
    ctrl(&mut a, 'k');
    press(&mut a, Enter);
    let _ = screen(&a, 110);
    assert!(a.draft().reader.borrow_mut().locate(Message::Entry(1)));
    keys(&mut a, "j0v$");
    let mut next = a.data.clone();
    next["entries"].as_array_mut().unwrap().push(json!({"subject":"s","run":"old","role":"Execution result","kind":"job_result","text":"Late report"}));
    a.update_snapshot(next);
    let _ = screen(&a, 55);
    assert_eq!(a.draft().reader.borrow().mode(), "VISUAL");
    assert!(a.draft().reader.borrow().message() == Some(Message::Entry(1)));
    press(&mut a, Char('y'));
    assert_eq!(a.clipboard.as_deref(), Some("Copy this sentence"));
}

#[test]
fn earlier_version_timeout_explanation_requires_explicit_history_evidence() {
    for (fields, history, timeout) in [
        (json!({"earlierVersion":true,"issue":"timeout"}), true, true),
        (
            json!({"earlierVersion":true,"issue":"timeout","timeoutMs":900_000}),
            true,
            false,
        ),
        (
            json!({"earlierVersion":true,"issue":"timeout","supervision":{"hardLimitMs":1_000}}),
            true,
            false,
        ),
        (
            json!({"earlierVersion":true,"issue":"worker_lost","result":"timeout"}),
            true,
            false,
        ),
        (
            json!({"issue":"timeout","result":"Earlier version"}),
            false,
            false,
        ),
        (
            json!({"earlierVersion":"true","issue":"timeout"}),
            false,
            false,
        ),
    ] {
        let mut r = fields.clone();
        r["subject"] = json!("s");
        r["id"] = json!("old");
        r["status"] = json!("failed");
        r["text"] = json!("timeout");
        let mut a = app(json!({
           "subjects":[{"id":"s","title":"History","adapter":"claude"}],
           "runs":[r]
        }));
        a.open("s".into());
        for details in [false, true] {
            a.draft_mut().expanded = details.then(|| "old".into());
            for width in [58, 125] {
                let text = screen(&a, width);
                assert_eq!(
                    text.contains("Recordedbyanearlierversion"),
                    history,
                    "{fields} {text}"
                );
                assert_eq!(
                    text.contains("The15-minutelimitnolongerapplies."),
                    timeout,
                    "{fields} {text}"
                );
            }
        }
    }
}

#[test]
fn grouped_turns_keep_the_architect_on_the_parent_during_a_child_quota_wait() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Build","adapter":"claude"}],
        "runs":[
            {"subject":"s","id":"root","status":"delegated","child":"job"},
            {"subject":"s","id":"job","parent":"root","executor":"worker","status":"waiting_quota"}
        ]
    }));
    a.open("s".into());
    let frame = screen(&a, 100);
    assert!(
        frame.contains("Waitingforexecutor") && frame.contains("Architect-Clauderoot"),
        "{frame}"
    );
    assert!(!frame.contains("Architect-Claudejob"), "{frame}");
}

#[test]
fn activity_shows_captions_even_when_a_timestamp_would_consume_the_pane() {
    let mut a = app(json!({"subjects":[{"id":"s","title":"Run"}],
    "runs":[{"id":"r","attempt":"one","subject":"s","status":"running","takeover":"resumed",
        "activity":{"latest":{"at":1000,"seq":2,"kind":"progress","text":"Checking the pending receipts"}}}]}));
    a.feed = true;
    a.activity.insert(
        "r".into(),
        json!({"run":"r","attempt":"one","tail":[],
       "notes":[{"seq":1,"at":1000,"kind":"summary","text":"Client summary"}]}),
    );
    let text = screen(&a, 164).replace('│', "");
    assert!(
        text.contains("Clientsummary") && text.contains("Architectresumed"),
        "{text}"
    );
    assert!(!text.contains("00:00:01UTC"), "{text}");
}

#[test]
fn public_updates_show_emphasis_in_cards_history_and_the_wrapped_panel() {
    let bold = |lines: &[Line]| {
        lines
            .iter()
            .flat_map(|line| &line.spans)
            .filter(|span| span.style.add_modifier.contains(Modifier::BOLD))
            .map(|span| span.content.to_string())
            .collect::<String>()
    };
    let update = json!({"at":1000,"seq":2,"kind":"progress",
        "text":"先看。 **“整段”是什么**：see __init__.py"});
    let run = json!({"id":"r","attempt":"one","subject":"s","status":"running",
        "activity":{"latest":update,"subagents":{"items":[
            {"slot":1,"status":"running","title":"**Check** it"}]}}});
    let shown = "Progress · 先看。 “整段”是什么：see __init__.py";

    let mut lines = Vec::new();
    crate::transcript::architect_progress(&mut lines, &run, 2000, usize::MAX);
    assert_eq!(lines[0].to_string(), format!("   {shown}"));
    assert_eq!(bold(&lines), "“整段”是什么");
    // A narrow card cuts inside the bold part and keeps its style.
    lines.clear();
    crate::transcript::architect_progress(&mut lines, &run, 2000, 26);
    assert_eq!(lines[0].to_string(), "   Progress · 先看。 “整…");
    assert_eq!(bold(&lines), "“整…");
    lines.clear();
    crate::transcript::subagent_lines(&mut lines, &run, 80, true);
    let children: String = lines.iter().map(Line::to_string).collect();
    assert!(children.contains("Check it") && !children.contains('*'));

    let mut a = app(json!({"subjects":[{"id":"s","title":"Run"}],"runs":[run]}));
    a.feed = true;
    a.activity.insert(
        "r".into(),
        json!({"run":"r","attempt":"one","tail":[],"notes":[update]}),
    );
    lines.clear();
    crate::transcript::activity_detail_lines(&mut lines, &a, &a.data["runs"][0], 12, "");
    let history = lines.last().unwrap();
    assert_eq!(history.to_string(), format!("00:00:01 UTC · {shown}"));
    assert_eq!(bold(&lines), "“整段”是什么");
    // The time stays muted beside it.
    assert_eq!(history.spans[1].style.fg, Some(crate::theme::MUTED));

    // The side panel wraps the same line. Only the emphasis is bold there.
    let mut terminal = Terminal::new(TestBackend::new(164, 40)).unwrap();
    terminal.draw(|f| view::render(f, &a)).unwrap();
    let cells = &terminal.backend().buffer().content;
    for (symbol, expected) in [("整", true), ("什", true), ("先", false)] {
        let mut found = cells.iter().filter(|c| c.symbol() == symbol).peekable();
        assert!(found.peek().is_some(), "{symbol}");
        assert!(
            found.all(|c| c.modifier.contains(Modifier::BOLD) == expected),
            "{symbol}"
        );
    }
    assert!(!screen(&a, 164).contains("**"));
}

#[test]
fn activity_history_wraps_both_notes_inside_the_panel() {
    for parent in [true, false] {
        let mut a = app(json!({
            "subjects":[{"id":"s","title":"Project"}],
            "runs":[
                {"id":"old","subject":"s","status":"completed"},
                {"id":"work","subject":"s","parent":"old","status":"failed","executor":"builder"}
            ]
        }));
        let r = &mut a.data["runs"][if parent { 0 } else { 1 }];
        r["earlierVersion"] = json!(true);
        r["issue"] = json!("timeout");
        a.feed = true;
        for width in [60, 140] {
            let text = screen(&a, width);
            assert!(
                text.contains("Recorded")
                    && text.contains("version")
                    && text.contains("15-minute")
                    && text.contains("applies."),
                "{text}"
            );
        }
    }
}

#[test]
fn answered_project_question_follows_its_mirror_without_duplicate_or_hidden_replies() {
    let mut a = app(
        json!({"subjects":[{"id":"s","title":"Library"},{"id":"t","title":"Other"}],
        "runs":[{"id":"r","subject":"s","status":"queued"}],
        "entries":[
        {"id":"q","role":"Architect","subject":"s","run":"r","text":"Trace?"},
        {"id":"q","role":"Library","subject":"main","run":"r","text":"Trace?"},
        {"id":"a","role":"You","subject":"s","run":"r","answerTo":"q","text":"Clarify first","pendingAnswer":true},
        {"id":"b","role":"You","subject":"t","run":"r","answerTo":"q","text":"Foreign"},
        {"id":"c","role":"You","subject":"s","run":"r","answerTo":"other","text":"Hidden"}
        ]}),
    );
    // Snapshot order puts the project answer before the console question.
    a.data["entries"].as_array_mut().unwrap().swap(1, 2);
    let frame = screen(&a, 100);
    assert!(frame.find("Trace?").unwrap() < frame.find("Clarifyfirst").unwrap());
    a.data["entries"].as_array_mut().unwrap().swap(1, 2);
    for (status, label) in [
        ("queued", "queued"),
        ("running", "working·receiptpending"),
        ("waiting_quota", "waitingforquota"),
        ("uncertain", "receiptpending"),
    ] {
        a.data["runs"][0]["status"] = json!(status);
        let frame = screen(&a, 100);
        assert!(frame.contains(&format!("You·{label}→Library")), "{frame}");
        assert_eq!(frame.matches("Clarifyfirst").count(), 1);
        assert!(!frame.contains("Foreign") && !frame.contains("Hidden"));
    }
    a.online = false;
    assert!(screen(&a, 100).contains("offline·receiptpending"));
    a.online = true;
    a.data["entries"][2]["pendingAnswer"] = Value::Null;
    let done = screen(&a, 100);
    assert!(done.contains("You→Library") && !done.contains("pending"));
    a.data["entries"][2]["role"] = json!("Not delivered");
    assert!(screen(&a, 100).contains("Notdelivered→Library"));
    a.data["entries"][1]["subject"] = json!("s");
    assert!(!screen(&a, 100).contains("Clarifyfirst"));
}

#[test]
fn single_choice_requires_intent_and_page_review_before_submission() {
    let mut a = prompt_app(json!({"choices":["Accept","Defer"]}));
    a.data["entries"][0]["text"] = json!("Long context\n".repeat(68) + "Final decision");
    keys(&mut a, " n");
    press(&mut a, Enter);
    let initial = screen(&a, 58);
    assert!(!initial.contains(">Accept"));
    press(&mut a, Enter);
    assert!(screen(&a, 58).contains("fullprompt"));
    press(&mut a, PageDown);
    assert!(a.prompt.as_ref().unwrap().scroll > 1);
    for _ in 0..6 {
        press(&mut a, PageDown);
    }
    assert!(screen(&a, 58).contains("Finaldecision"));
    press(&mut a, Enter);
    assert!(screen(&a, 58).contains("Choosewith"));
    ctrl(&mut a, ' ');
    assert!(!a.prompt.as_ref().unwrap().chosen);
    press(&mut a, Char(' '));
    assert!(screen(&a, 58).contains(">Accept"));
    press(&mut a, PageUp);
    screen(&a, 58);
    assert!(a.prompt.as_mut().unwrap().request(Enter).is_none());
    for _ in 0..6 {
        press(&mut a, PageDown);
    }
    screen(&a, 58);
    assert_eq!(
        a.prompt.as_mut().unwrap().request(Enter).unwrap().1["choices"],
        json!([0])
    );
}

#[test]
fn discussion_pins_the_project_question_and_intent() {
    for (key, mode, label) in [
        ('?', "clarify", "Clarify"),
        ('+', "supplement", "Supplement"),
    ] {
        let mut a = app(json!({
        "subjects":[{"id":"s","title":"Test"}],
        "runs":[{"id":"p","subject":"s","status":"waiting","questionId":"q"}],
        "entries":[{"subject":"s","run":"p","role":"Architect","text":"Proceed?","id":"ask"}],
        "inbox":[{"id":"ask","subject":"s","kind":"question","questionId":"q","source":"p","replyOptions":true}]
        }));
        keys(&mut a, " n");
        press(&mut a, Enter);
        assert!(screen(&a, 70).contains("?clarify"));
        press(&mut a, Char(key));
        assert!(a.inserting());
        a.paste("x");
        press(&mut a, Backspace);
        a.paste("more");
        assert!(screen(&a, 70).contains(label));
        let (path, body) = a.request().unwrap();
        assert_eq!(path, "inbox/ask/answer");
        assert_eq!(body["mode"], mode);
        assert_eq!(body["text"], "more");
        a.data["inbox"][0]["questionId"] = json!("other");
        assert!(a.request().is_err());
    }
}
#[test]
fn discussion_in_a_console_confirmation_requires_explicit_send() {
    let mut a = prompt_app(Value::Null);
    a.data["inbox"][0]["kind"] = json!("confirmation");
    a.data["inbox"][0]["replyOptions"] = json!(true);
    keys(&mut a, " n");
    press(&mut a, Enter);
    press(&mut a, Char('?'));
    assert!(screen(&a, 72).contains("decisionstaysopen"));
    let p = a.prompt.as_mut().unwrap();
    assert!(p.request(Enter).is_none());
    let first = p.request(Char('Y')).unwrap().1;
    assert_eq!(first["mode"], "clarify");
    assert!(p.request(Char('N')).unwrap().1["mode"].is_null());
    press(&mut a, Char('+'));
    let next = a.prompt.as_mut().unwrap().request(Char('Y')).unwrap().1;
    assert_eq!(next["mode"], "supplement");
    assert_ne!(first["requestId"], next["requestId"]);
    press(&mut a, Char('+'));
    assert!(a.prompt.as_mut().unwrap().request(Char('Y')).unwrap().1["mode"].is_null());
}

#[test]
fn delegated_send_requires_the_parent_and_keeps_one_request_across_keys() {
    use crate::shell::SendMode::*;
    let mut a = running_project();
    a.data["runs"][0]["status"] = json!("delegated");
    a.paste("later");
    assert!(a.request().is_err());
    a.data["runs"][0]["queueAfterReview"] = json!(true);
    assert!(a.supports_send(Queue));
    assert!(!a.supports_send(Interrupt));
    assert!(screen(&a, 110).contains("queueafterreview"));
    assert!(a.request_mode(Some(Interrupt)).is_err());
    a.data["runs"].as_array_mut().unwrap().push(json!({"id":"child","subject":"s","status":"waiting_quota","parent":"current","attempt":"executor"}));
    let first = a.request().unwrap();
    assert_eq!(first.1["expectedRun"], "current");
    a.data["runs"].as_array_mut().unwrap().pop();
    assert_eq!(first.1["expectedAttempt"], "worker");
    assert_eq!(first.1["mode"], "queue");
    assert_eq!(first, a.request_mode(Some(Queue)).unwrap());
    a.data["runs"][0]["status"] = json!("queued");
    assert_eq!(first, a.request().unwrap());
    a.data["runs"][0]["status"] = json!("running");
    a.data["runs"][0]["queueAfterReview"] = Value::Null;
    a.data["runs"][0]["attempt"] = json!("review");
    assert!(a.request().is_err());
    assert!(a.request_mode(Some(Queue)).is_err());
    assert_eq!(a.editor().lines(), &["later"]);
}

#[test]
fn model_wait_distinguishes_timeout_retry_recovery_and_old_snapshots() {
    use crate::transcript::{current_step, retry_line};
    let mut r = json!({"status":"running","parent":"p","activity":{"requestStartedAt":1000}});
    assert_eq!(
        current_step(&r, 301000).unwrap(),
        "Waiting for model · 5m 0s"
    );
    assert_eq!(
        current_step(&r, 302000).unwrap(),
        "Waiting for model · 5m 1s"
    );
    r["activity"] = json!({"requestTimedOut":true});
    assert!(current_step(&r, 302000).is_none());
    assert_eq!(retry_line(&r).unwrap().0, "Request timed out");
    r["activity"] = json!({"requestTimedOut":true,"retry":"retrying","requestStartedAt":302000});
    assert_eq!(retry_line(&r).unwrap().0, "Request timed out · Retrying");
    assert_eq!(current_step(&r, 303000).unwrap(), "Waiting for model · 1s");
    r["status"] = json!("failed");
    assert!(current_step(&r, 304000).is_none());
    assert_eq!(retry_line(&r).unwrap().0, "Request timed out");
    r["activity"] = json!({"requestTimedOut":true,"retry":"recovered"});
    assert!(retry_line(&r).unwrap().0.contains("Recovered"));
    r["activity"] = json!({"retry":"recovered"});
    assert_eq!(
        retry_line(&r).unwrap().0,
        "Earlier request failed · Recovered"
    );
}

#[test]
fn delegated_interrupt_pins_the_child_and_never_retargets_a_retry() {
    use crate::shell::SendMode::*;
    let mut a = running_project();
    a.data["runs"][0]["status"] = json!("delegated");
    a.data["runs"][0]["queueAfterReview"] = json!(true);
    a.data["runs"][0]["directionTarget"] = json!({"job":"child","attempt":"one"});
    a.paste("new goal");
    assert!(a.supports_send(Interrupt));
    assert!(screen(&a, 120).contains("maystopjob"));
    let request = a.request_mode(Some(Interrupt)).unwrap();
    assert_eq!(request.1["mode"], "redirect");
    assert_eq!(request.1["expectedJob"], "child");
    assert_eq!(request.1["expectedJobAttempt"], "one");
    assert_eq!(a.request_mode(Some(Interrupt)).unwrap(), request);
    a.data["runs"][0]["directionTarget"]["attempt"] = json!("two");
    assert!(a.request_mode(Some(Interrupt)).is_err());
    assert!(a.request().is_err());
    a.data["runs"][0]["directionTarget"] = Value::Null;
    assert!(!a.supports_send(Interrupt));
    assert_eq!(a.editor().lines(), &["new goal"]);
}

#[test]
fn cached_reader_keeps_motion_local_and_invalidates_for_content_and_resize() {
    let mut a = app(json!({}));
    let mut snapshot =
        json!({"entries":[{"id":"e","role":"Architect","subject":"main","text":"**Before**"}]});
    a.update_snapshot(snapshot.clone());
    assert!(screen(&a, 120).contains("Before"));
    let revision = a.revision;
    a.update_snapshot(snapshot.clone());
    assert_eq!(a.revision, revision);
    ctrl(&mut a, 'k');
    keys(&mut a, "kj");
    assert!(screen(&a, 120).contains("Before"));
    snapshot["entries"][0]["text"] = json!("**After**");
    a.update_snapshot(snapshot);
    assert!(screen(&a, 120).contains("After"));
    assert!(screen(&a, 75).contains("After"));
}

#[test]
fn quiet_architect_review_stays_with_running_and_opens_the_addressed_entry() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Service","adapter":"claude"}],
        "runs":[{"id":"r","subject":"s","status":"running","attempt":"a","inputClosed":true,
            "quietReview":{"id":"w","subject":"s","attempt":"a","text":"Check background work"}}],
        "entries":[{"id":"w","subject":"s","run":"r","kind":"status","role":"Supervision","text":"Check background work"}]
    }));
    assert_eq!(a.counts(None), (0, 0));
    keys(&mut a, " n");
    assert_eq!(a.inbox_group(), 2);
    let view = screen(&a, 150);
    assert!(view.contains("Quiet·Running·Service"), "{view}");
    assert!(a.take_read().is_none());
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(a.take_read().is_none());
    assert!(screen(&a, 150).contains("Checkbackgroundwork"));
    assert_eq!(seen(&mut a, 150).unwrap().0, "inbox/w/read");
    assert!(a.take_read().is_none());
    press(&mut a, Esc);
    a.data["runs"][0]["attempt"] = json!("b");
    a.data["runs"][0]["inputClosed"] = json!(false);
    keys(&mut a, " n");
    assert!(!screen(&a, 150).contains("Quiet"));
    press(&mut a, Enter);
    assert!(seen(&mut a, 150).is_none());
}

#[test]
fn inbox_group_navigation_keeps_running_separate_and_rechecks_identity() {
    let mut a = attention_app();
    keys(&mut a, " nj");
    assert_eq!(a.inbox_group(), 0);
    let rendered = screen(&a, 115);
    for label in ["Needsyou1", "Unread3", "Running1", "Ctrl+J/K", "Worker"] {
        assert!(rendered.contains(label), "{rendered}");
    }
    ctrl(&mut a, 'j');
    assert_eq!(a.inbox_group(), 1);
    keys(&mut a, "jjjj");
    assert_eq!(a.inbox_group(), 1);
    ctrl(&mut a, 'j');
    assert_eq!(a.inbox_group(), 2);
    keys(&mut a, "i");
    assert!(a.take_disposition().is_none());
    ctrl(&mut a, 'j');
    assert_eq!(a.inbox_group(), 0);
    ctrl(&mut a, 'k');
    press(&mut a, Enter);
    assert_eq!(a.current(), "r");
    assert!(a.take_read().is_none());
    press(&mut a, Esc);
    keys(&mut a, " n");
    ctrl(&mut a, 'k');
    a.data["runs"][1]["status"] = json!("completed");
    press(&mut a, Enter);
    assert_eq!(a.overlay, "Inbox");
    assert_eq!(a.current(), "main");
    assert!(a.take_disposition().is_none());
}

#[test]
fn batch_reads_capture_only_current_replies_and_exclude_all_decisions() {
    let mut a = attention_app();
    keys(&mut a, " nR");
    let mut next = a.data.clone();
    next["inbox"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"late","subject":"s","kind":"unread"}));
    a.update_snapshot(next);
    assert_eq!(a.take_batch_read().unwrap().0, "inbox/u1/read");
    assert!(a.take_batch_read().is_none());
    keys(&mut a, "A");
    assert_eq!(a.take_batch_read().unwrap().0, "inbox/u3/read");
    assert_eq!(a.take_batch_read().unwrap().0, "inbox/late/read");
    assert!(a.take_batch_read().is_none());
    keys(&mut a, "A");
    assert!(a.take_batch_read().is_none());
    assert!(a.take_disposition().is_none());
    assert_eq!(a.data["runs"][0]["status"], "waiting");
}
#[test]
fn batch_reads_are_disabled_on_stale_selection_offline_and_ignored_lists() {
    let mut a = attention_app();
    keys(&mut a, " n");
    a.data["inbox"][3]["questionId"] = json!("other");
    keys(&mut a, "R");
    assert!(a.take_batch_read().is_none());
    keys(&mut a, "gA");
    assert!(a.take_batch_read().is_none());
    keys(&mut a, "g");
    a.online = false;
    keys(&mut a, "A");
    assert!(a.take_batch_read().is_none());
    a.online = true;
    a.data["features"] = Value::Null;
    keys(&mut a, "A");
    assert!(a.take_batch_read().is_none());
}

#[test]
fn activity_times_distinguish_requests_tools_and_waits() {
    let mut lines = Vec::new();
    let a = App::default();
    let r = json!({"activity":{"timing":{"requests":4,"modelMs":62000,"toolMs":9000,"betweenMs":4000},"gap":true}});
    crate::transcript::activity_detail_lines(&mut lines, &a, &r, 6, "");
    assert_eq!(lines[0].to_string(), "Requests 4 · model 1m 2s (partial)");
    assert_eq!(lines[1].to_string(), "Tools 9s · between 4s");
    let r = json!({"activity":{"completed":5,"failed":2,"timing":{"tokens":{"context":120,"peak":450,"cacheRead":1400}}}});
    lines.clear();
    crate::transcript::activity_detail_lines(&mut lines, &a, &r, 6, "");
    assert_eq!(lines[0].to_string(), "Context 120 · peak 450");
    assert_eq!(lines[1].to_string(), "Cache read 1400 tokens");
    assert_eq!(lines[2].to_string(), "Tool calls 7 · failed 2");
}

#[test]
fn interrupted_cards_show_the_selected_effort_and_observed_recovery_evidence() {
    let a = App::default();
    let mut r = json!({
        "executor":"worker","category":"checks","complexity":"routine","recoveryOf":"12345678-rest",
        "executorTarget":{"platform":"pool","model":"fallback","effort":"high"},
        "status":"failed","interruption":{"cause":"output_limit","established":"receipt","recovery":{"action":"take_over","change":"unchanged"}},
        "activity":{"timing":{"tokens":{"context":55,"peak":80,"output":30,"reasoning":21},"lastUsage":{"output":20,"reasoning":20}}}
    });
    let details = |r: &Value| {
        let mut lines = Vec::new();
        crate::transcript::activity_detail_lines(&mut lines, &a, r, 6, "");
        lines
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert!(crate::transcript::executor_label(&r).ends_with("checks · high"));
    let log = details(&r);
    for label in [
        "Effort high · Routine",
        "Follows job 12345678",
        "Architect takeover · No workspace change",
        "Reasoning used 21 tokens",
        "Last response output 20 tokens",
        "Last response reasoning 20 tokens",
    ] {
        assert!(log.contains(label), "{log}");
    }
    assert!(!log.contains("rest"));
    r["interruption"]["recovery"]["action"] = json!("narrow");
    r["activity"]["gap"] = json!(true);
    assert!(!details(&r).contains("Last response"));
    crate::i18n::select(Some("zh-CN"));
    let log = details(&r);
    crate::i18n::select(None);
    assert!(
        log.contains("思考强度 high · 常规") && log.contains("缩小任务范围"),
        "{log}"
    );
    let old = details(&json!({"interruption":{"cause":"output_limit"}}));
    assert!(old.contains("Output limit"));
    assert!(!old.contains("Effort") && !old.contains("takeover") && !old.contains("tokens"));
}

#[test]
fn activity_repetitions_are_counts_only() {
    let mut lines = Vec::new();
    let a = App::default();
    let r = json!({"activity":{"repeatedFailures":2,"repeatedWrites":1}});
    crate::transcript::activity_detail_lines(&mut lines, &a, &r, 6, "");
    assert_eq!(lines[0].to_string(), "Repeated failures 2");
    assert_eq!(lines[1].to_string(), "Large rewrites 1");
    lines.clear();
    crate::transcript::activity_detail_lines(&mut lines, &a, &json!({"activity":{}}), 6, "");
    assert!(lines.is_empty());
}

fn selected_usage_title(a: &App) -> String {
    let mut t = Terminal::new(TestBackend::new(80, 40)).unwrap();
    t.draw(|f| view::render(f, a)).unwrap();
    let row = t
        .backend()
        .buffer()
        .content
        .chunks(80)
        .find(|cells| cells[7].symbol() == "╭" && cells[7].fg == crate::theme::ACCENT)
        .unwrap();
    assert!(
        row[8..72]
            .iter()
            .all(|c| c.symbol() != "▸" && c.bg != crate::theme::SELECT)
    );
    row.iter()
        .map(|c| c.symbol())
        .collect::<String>()
        .replace(' ', "")
}

#[test]
fn usage_locks_refresh_without_locking_navigation() {
    use std::time::Instant;
    let mut a = app(json!({"architects":["claude","agy"]}));
    let now = Instant::now();
    let mut data = json!({"claude":{"windows":[]},"agy":{"groups":[
        {"id":"gemini","name":"Gemini"},{"id":"3p","name":"Claude / GPT"}]},
        "executorAccounts":[{"id":"team"},{"id":"other"}],
        "executorPlatforms":[{"id":"worker","phase":"healthy"}]});
    a.receive_quota(Ok(data.clone()), now);
    keys(&mut a, " u");
    assert!(selected_usage_title(&a).contains("Claude"));
    keys(&mut a, "jjr");
    assert!(selected_usage_title(&a).contains("Agy·Claude/GPT"));
    assert!(a.poll_quota(now));
    assert_eq!(a.quota_path(), "quota?architect=agy");
    keys(&mut a, "rjrr");
    assert!(!a.poll_quota(now));
    assert_eq!(screen(&a, 80).matches("Refreshing").count(), 2);
    a.receive_quota(Ok(data.clone()), now);
    assert!(selected_usage_title(&a).contains("team"));
    assert!(!a.poll_quota(now));
    keys(&mut a, "rrR");
    assert!(a.poll_quota(now));
    assert_eq!(a.quota_path(), "quota?account=team");
    assert!(selected_usage_title(&a).contains("Refreshing"));
    keys(&mut a, "krrR");
    a.receive_quota(Err("timeout".into()), now);
    assert!(!a.poll_quota(now));
    keys(&mut a, "j");
    assert!(selected_usage_title(&a).contains("Refreshfailed"));
    keys(&mut a, "r");
    assert!(a.poll_quota(now));
    a.receive_quota(Ok(data.clone()), now);
    assert!(!screen(&a, 80).contains("Refreshfailed"));
    data["executorAccounts"].as_array_mut().unwrap().reverse();
    a.receive_quota(Ok(data.clone()), now);
    assert!(selected_usage_title(&a).contains("team"));
    keys(&mut a, "Gr");
    assert!(a.poll_quota(now));
    assert_eq!(a.quota_path(), "quota?platforms=1");
    data["executorPlatforms"] = json!([]);
    a.receive_quota(Ok(data), now);
    assert!(selected_usage_title(&a).contains("Claude"));
}

#[test]
fn usage_ignores_refresh_during_poll_and_reveals_next_card() {
    use std::time::Instant;
    let mut a = app(json!({"architects":["one","two","three","four"]}));
    let data = json!({"one":{"windows":[{}]},"two":{"windows":[{}]},"three":{"windows":[{}]},"four":{"windows":[{}]}});
    a.quota = Some(data.clone());
    let now = Instant::now();
    assert!(a.poll_quota(now));
    assert_eq!(a.quota_path(), "quota?poll=1");
    keys(&mut a, " ujrrj");
    let mut terminal = Terminal::new(TestBackend::new(48, 8)).unwrap();
    terminal.draw(|f| view::render(f, &a)).unwrap();
    let buffer = terminal.backend().buffer();
    let text = buffer
        .content
        .iter()
        .map(|c| c.symbol())
        .collect::<String>();
    assert!(
        text.contains("Three") && text.contains("Four") && !text.contains("▸"),
        "{text}"
    );
    let row = buffer
        .content
        .chunks(48)
        .find(|row| {
            row.iter()
                .map(|c| c.symbol())
                .collect::<String>()
                .contains("Three")
        })
        .unwrap();
    assert_eq!(
        row.iter().find(|c| c.symbol() == "╭").unwrap().fg,
        crate::theme::ACCENT
    );
    a.receive_quota(Ok(data.clone()), now);

    assert!(!a.poll_quota(now));
    assert!(selected_usage_title(&a).contains("Three"));
}

#[test]
fn usage_all_is_bounded_progressive_and_merges_only_the_requested_source() {
    let mut a = app(json!({"architects":["one","agy","three"]}));
    let now = std::time::Instant::now();
    let data = json!({"one":{"checkedAt":12,"windows":[{}]},"agy":{"groups":[{"id":"g","name":"Gemini"},{"id":"c","name":"Claude"}]},"three":{},"executorAccounts":[{"id":"x"},{"id":"y"}],"executorPlatforms":[{"id":"worker"}]});
    a.receive_quota(Ok(data.clone()), now);
    keys(&mut a, " uRrrR");
    assert_eq!(a.quota_queue.len(), 6);
    while a.poll_quota(now) {}
    assert_eq!(a.quota_pending.len(), 4);
    assert_eq!(a.quota_queue.len(), 2);
    assert_eq!(screen(&a, 90).matches("Refreshing").count(), 7);
    press(&mut a, Esc);
    let mut reply = data.clone();
    reply["executorAccounts"] = json!([{"id":"y","billing":"old"},{"id":"x","billing":"new"}]);
    a.receive_quota_for("quota?account=x", Ok(reply), now);
    assert!(a.poll_quota(now));
    keys(&mut a, " uR");
    assert_eq!(a.quota_queue.len(), 1);
    a.receive_quota_for("quota?architect=one", Err("timeout".into()), now);
    assert!(a.poll_quota(now));
    let v = screen(&a, 90);
    assert!(v.contains("Refreshfailed") && v.contains("Lastupdated"));
    assert_eq!(v.matches("Refreshing").count(), 5);
    for path in a.quota_pending.clone() {
        a.receive_quota_for(&path, Ok(data.clone()), now);
    }
    assert!(!a.poll_quota(now));
    assert!(!screen(&a, 90).contains("Refreshing"));
    let q = a.quota.as_ref().unwrap();
    assert_eq!(q["one"]["checkedAt"], 12);
    assert_eq!(q["executorAccounts"][0]["billing"], "new");
    assert_eq!(a.quota_failed.len(), 1);
    keys(&mut a, "r");
    assert!(a.poll_quota(now));
    a.receive_quota(Ok(data), now);
    assert!(a.quota_failed.is_empty());
    assert!(a.poll_quota(now + std::time::Duration::from_secs(15)));
    assert_eq!(a.quota_path(), "quota?poll=1");
}

#[test]
fn usage_refresh_survives_narrow_frames_and_rejects_offline_keys() {
    let mut a = app(json!({"architects":["longsource","second"]}));
    let now = std::time::Instant::now();
    let data = json!({"longsource":{"windows":[{}]},"second":{}});
    a.receive_quota(Ok(data.clone()), now);
    keys(&mut a, " u");
    a.online = false;
    keys(&mut a, "Rr");
    assert!(!a.quota_busy());
    a.online = true;
    a.receive_quota(Err("timeout".into()), now);
    keys(&mut a, "r");
    assert!(a.poll_quota(now));
    assert!(screen(&a, 33).contains("Refreshing"));
    a.receive_quota(Ok(data), now);
    assert_eq!(screen(&a, 80).matches("Refreshfailed").count(), 1);
    keys(&mut a, "R");
    assert!(a.poll_quota(now));
    a.data["quotaEnabled"] = json!(false);
    assert!(!a.poll_quota(now));
    a.receive_quota(Ok(json!({"old":{}})), now);
    assert!(a.quota.is_none() && !a.quota_busy());
}

#[test]
fn usage_focus_changes_only_the_panel_border() {
    use crate::theme::{ACCENT, MUTED, SELECT};
    let mut a = app(json!({"architects":["one","two"]}));
    a.quota = Some(json!({"one":{"windows":[{}]},"two":{"windows":[{}]}}));
    keys(&mut a, " u");
    for width in [42, 96] {
        let mut terminal = Terminal::new(TestBackend::new(width, 20)).unwrap();
        for (motion, selected) in [("", 0), ("j", 1), ("k", 0)] {
            keys(&mut a, motion);
            terminal.draw(|f| view::render(f, &a)).unwrap();
            let buffer = terminal.backend().buffer();
            let left = ((width - (width - 2).min(70)) / 2) as usize;
            let frames: Vec<_> = buffer
                .content
                .iter()
                .enumerate()
                .filter(|(pos, c)| {
                    c.symbol() == "╭" && [left, left + 2].contains(&(pos % width as usize))
                })
                .collect();
            assert_eq!(frames.len(), 3);
            assert_eq!(frames[0].1.fg, MUTED);
            for (i, &(pos, corner)) in frames[1..].iter().enumerate() {
                let active = i == selected;
                let color = if active { ACCENT } else { MUTED };
                assert_eq!(corner.fg, color);
                assert_eq!(buffer.content[pos + width as usize].fg, color);
                assert_ne!(buffer.content[pos + 4].bg, SELECT);
            }
        }
    }
}

#[test]
fn closed_input_alone_never_implies_client_exit() {
    use crate::transcript::{architect_progress, state};
    let mut run = json!({
        "id":"work","subject":"s","attempt":"worker","status":"running","inputClosed":true,
        "activity":{"current":{"tool":"bash","label":"Build","at":1000},"lastProgressAt":1000}
    });
    assert_eq!(state(&run), "Running");
    for width in [42, 120] {
        let mut lines = Vec::new();
        architect_progress(&mut lines, &run, 31000, width);
        let text = lines
            .into_iter()
            .map(|line| line.to_string())
            .collect::<String>();
        assert!(text.contains("Input closed") && text.contains("Ctrl+E"));
        assert!(!text.contains("Ctrl+X") && !text.contains("Waiting for client exit"));
    }
    run["activity"] = json!({});
    run["reviewing"] = json!(true);
    assert_eq!(state(&run), "Reviewing");
    run["canStopAndSend"] = json!(true);
    assert_eq!(state(&run), "Waiting for client exit");
    run["canStopAndSend"] = json!(false);
    run["canEndAndSend"] = json!(true);
    assert_eq!(state(&run), "Reviewing");
    for (key, hint) in [
        ("canEndAndSend", "Ctrl+X end turn & send"),
        ("endingForInput", "message held until exit"),
    ] {
        run[key] = json!(true);
        let mut lines = Vec::new();
        architect_progress(&mut lines, &run, 31000, 120);
        assert!(lines.iter().any(|line| line.to_string().contains(hint)));
    }
    assert_eq!(state(&run), "Waiting for client exit");
    run["endingForInput"] = json!(false);
    run["stoppingForInput"] = json!(true);
    assert_eq!(state(&run), "Waiting for client exit");
    for (key, value) in [
        ("parent", json!("other")),
        ("attempt", Value::Null),
        ("cancel", json!(true)),
        ("ended", json!(10000)),
        ("status", json!("completed")),
        ("inputClosed", json!(false)),
    ] {
        let mut stale = run.clone();
        stale[key] = value;
        assert_ne!(state(&stale), "Waiting for client exit");
    }
}

#[test]
fn complete_preview_reads_follow_only_the_visible_attempt_and_retry_once() {
    for pinned in [false, true] {
        let mut a = running_project();
        press(&mut a, Esc);
        if pinned {
            keys(&mut a, "p");
        }
        a.data["entries"] = json!([{"subject":"s","role":"You","run":"current","text":"Inspect"}]);
        a.data["runs"][0]["interimReply"] = json!({
            "attempt":"worker","id":"worker:0","readId":"public","text":"Live result","truncated":false
        });
        assert!(screen(&a, 108).contains("Liveresult"));
        let now = std::time::Instant::now();
        a.observe_frame(now, true);
        a.observe_frame(now + std::time::Duration::from_millis(299), true);
        assert!(a.take_read().is_none());
        a.observe_frame(now + std::time::Duration::from_millis(301), false);
        assert!(a.take_read().is_none());
        dwell(&mut a);
        let command = a.take_read().unwrap();
        assert_eq!(command.0, "inbox/public/read");
        a.update_snapshot(a.data.clone());
        screen(&a, 108);
        dwell(&mut a);
        assert!(a.take_read().is_none());
        a.read_failed(&command.0, false, std::time::Instant::now());
        screen(&a, 108);
        dwell(&mut a);
        assert_eq!(a.take_read(), Some(command));
        let mut acknowledged = a.data.clone();
        acknowledged["runs"][0]["interimReply"]["read"] = json!(true);
        a.update_snapshot(acknowledged);
        assert!(screen(&a, 108).contains("Liveresult"));
        dwell(&mut a);
        assert!(a.take_read().is_none());
    }
}

#[test]
fn truncated_legacy_stale_and_hidden_previews_never_acknowledge_a_reply() {
    for (field, value) in [
        ("attempt", json!("stale")),
        ("truncated", json!(true)),
        ("truncated", Value::Null),
        ("read", json!(true)),
        ("readId", Value::Null),
        ("text", json!("unseen row  \n".repeat(114))),
    ] {
        let mut a = running_project();
        let mut reply = json!({
            "attempt":"worker","id":"worker:0","readId":"public",
            "text":"Live result","truncated":false
        });
        reply[field] = value;
        a.data["runs"][0]["interimReply"] = reply;
        screen(&a, 90);
        dwell(&mut a);
        assert!(a.take_read().is_none(), "{field}");
    }
}

#[test]
fn correction_preview_displaces_prior_progress_and_has_its_own_dwell() {
    let mut a = running_project();
    a.data["runs"][0]["interimReply"] = json!({
        "attempt":"worker","id":"worker:0","readId":"first","text":"Old reply","truncated":false
    });
    assert!(screen(&a, 102).contains("Oldreply"));
    let now = std::time::Instant::now();
    a.observe_frame(now, true);
    let mut next = a.data.clone();
    next["runs"][0]["interruptTimeline"] = json!({
        "attempt":"worker","segments":[{"id":"correction","started":5}],
        "preview":{"id":"correction","at":6,"text":"New reply","readId":"updated","truncated":false}
    });
    a.update_snapshot(next);
    let text = screen(&a, 102);
    assert!(text.contains("Newreply") && !text.contains("Oldreply"));
    a.observe_frame(now + std::time::Duration::from_millis(301), true);
    assert!(a.take_read().is_none());
    a.observe_frame(now + std::time::Duration::from_millis(601), true);
    assert_eq!(a.take_read().unwrap().0, "inbox/updated/read");
    assert!(a.take_read().is_none());
}

#[test]
fn background_reply_is_visible_once_while_live_and_bound_to_the_attempt() {
    use crate::transcript::{state, transcript};
    let mut a = running_project();
    a.data["entries"] =
        json!([{"id":"one","run":"current","subject":"s","role":"You","text":"request"}]);
    a.data["runs"][0]["activity"] = json!({"backgroundCommands":1});
    a.data["runs"][0]["interimReply"] =
        json!({"attempt":"worker","id":"worker:0","at":1,"text":"Working on it"});
    let count = |app: &App| {
        transcript(app, "s", None, 80)
            .0
            .iter()
            .filter(|l| l.to_string().contains("Working on it"))
            .count()
    };
    assert_eq!(count(&a), 1);
    assert_eq!(state(&a.data["runs"][0]), "Background work");
    a.data["runs"][0]["attempt"] = json!("another");
    assert_eq!(count(&a), 0);
    a.data["runs"][0]["attempt"] = json!("worker");
    a.data["runs"][0]["status"] = json!("completed");
    assert_eq!(count(&a), 0);
}

#[test]
fn a_posted_reply_shows_once_and_a_live_read_needs_no_notice() {
    use crate::transcript::{Message, state, transcript};
    for pinned in [false, true] {
        let mut a = running_project();
        press(&mut a, Esc);
        if pinned {
            keys(&mut a, "p");
        }
        a.data["entries"] = json!([
            {"id":"one","run":"current","subject":"s","role":"You","text":"request"},
            {"id":"posted","run":"current","subject":"s","role":"Architect","architect":"claude",
             "commandIds":[],"text":"Working on it"}
        ]);
        a.data["runs"][0]["activity"] = json!({"backgroundCommands":1});
        a.data["runs"][0]["interimReply"] = json!({
            "attempt":"worker","id":"worker:0","at":1,"readId":"posted","truncated":false
        });
        assert_eq!(state(&a.data["runs"][0]), "Background work");
        let (lines, starts) = transcript(&a, "s", None, 80);
        let text = lines.iter().map(ToString::to_string).collect::<String>();
        assert_eq!(text.matches("Working on it").count(), 1);
        assert!(!text.contains("Reply preview"));
        assert!(!starts.iter().any(|(_, m)| matches!(m, Message::Preview(_))));
        for (field, value) in [
            ("readId", json!("another")),
            ("attempt", json!("stale")),
            ("read", json!(true)),
        ] {
            let mut other = a.data.clone();
            other["runs"][0]["interimReply"][field] = value;
            let current = std::mem::replace(&mut a.data, other);
            screen(&a, 90);
            dwell(&mut a);
            assert!(a.take_read().is_none(), "{field}");
            a.data = current;
        }
        screen(&a, 90);
        dwell(&mut a);
        assert_eq!(a.take_read().unwrap().0, "inbox/posted/read");
        // The receipt is sent once while the snapshot still shows it unread.
        a.update_snapshot(a.data.clone());
        screen(&a, 90);
        dwell(&mut a);
        assert!(a.take_read().is_none());
        // A snapshot from an older daemon still carries the text.
        a.data["entries"].as_array_mut().unwrap().pop();
        a.data["runs"][0]["interimReply"]["text"] = json!("Working on it");
        let (lines, starts) = transcript(&a, "s", None, 80);
        let text = lines.iter().map(ToString::to_string).collect::<String>();
        assert_eq!(text.matches("Working on it").count(), 1);
        assert!(starts.iter().any(|(_, m)| matches!(m, Message::Preview(_))));
    }
}

#[test]
fn a_background_correction_replaces_the_live_card_in_both_readers() {
    use crate::transcript::{Message, stage, transcript};
    let a = app(json!({
        "subjects":[{"id":"s","title":"Build","adapter":"claude"}],
        "runs":[{"subject":"s","id":"old","attempt":"a","status":"running","started":1000,
            "interruptTimeline":{"attempt":"a","segments":[{"id":"new","started":62000,"superseded":true}]}}],
        "entries":[{"id":"one","subject":"s","role":"You","text":"Initial","run":"old"},
            {"id":"two","subject":"s","role":"You","text":"Redirect","run":"old","inputId":"new"}],
        "inputs":[{"id":"new","subject":"s","run":"old","mode":"interrupt","status":"started","text":"Redirect"}],
        "timeline":[{"target":0,"entries":[0],"previous":{"run":0,"segment":0}},{"target":1,"entries":[1],"run":0}]
    }));
    let (lines, starts, _) = stage(&a, 120);
    for (lines, starts) in [(lines, starts), transcript(&a, "s", None, 120)] {
        let text = lines.iter().map(|l| l.to_string()).collect::<String>();
        assert_eq!(
            text.matches("old · Superseded · 1m 1s").count(),
            1,
            "{text}"
        );
        assert_eq!(text.matches("new · Running").count(), 1, "{text}");
        assert!(text.find("old · Superseded") < text.find("Redirect"));
        assert!(text.find("Redirect") < text.find("new · Running"));
        assert_eq!(
            starts
                .iter()
                .filter(|(_, m)| matches!(m, Message::Card(_) | Message::Summary))
                .count(),
            1
        );
    }
}

#[test]
fn interrupt_cards_split_confirmed_commands_and_replace_the_preview() {
    use crate::transcript::transcript;
    let mut a = running_project();
    a.data["entries"] = json!([
        {"id":"m1","subject":"s","run":"current","role":"You","text":"old task"},
        {"id":"m2","subject":"s","run":"current","inputId":"fix","role":"You","text":"new task"}
    ]);
    a.data["inputs"] = json!([{"id":"fix","subject":"s","run":"current","mode":"interrupt","text":"new task","status":"completed"}]);
    a.data["runs"][0]["started"] = json!(1000);
    a.data["runs"][0]["interruptTimeline"] = json!({"attempt":"worker","segments":[{"id":"fix","started":1327000}],"preview":{"id":"fix","at":1330000,"text":"Use the mirror"}});
    let render = |a: &App, width| {
        transcript(a, "s", None, width)
            .0
            .into_iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
    };
    for width in [42, 120] {
        let text = render(&a, width);
        assert!(text.contains("current · Interrupted · 22m 6s"), "{text}");
        assert!(text.find("Interrupted") < text.find("new task"));
        assert!(text.contains("fix · Reply ready · finishing · 3s"));
        assert!(text.contains("Waiting for client exit"));
        assert_eq!(text.matches("Use the mirror").count(), 1);
    }
    a.data["runs"][0]["interruptTimeline"]["attempt"] = json!("obsolete");
    let stale = render(&a, 80);
    assert!(!stale.contains("Interrupted") && !stale.contains("Use the mirror"));
    a.data["runs"][0]["interruptTimeline"]["attempt"] = json!("worker");
    a.data["runs"][0]["interruptTimeline"]["answeredAt"] = json!(1330000);
    a.data["runs"][0]["ended"] = json!(1332000);
    a.data["runs"][0]["status"] = json!("completed");
    a.data["entries"].as_array_mut().unwrap().push(json!({"id":"answer","subject":"s","run":"current","role":"Architect","text":"Use the mirror"}));
    let text = render(&a, 80);
    assert_eq!(text.matches("Use the mirror").count(), 1);
    assert!(!text.contains("Reply preview"));
    assert!(text.contains("fix · Completed · 3s"));
    let details = transcript(&a, "s", Some(0), 80)
        .0
        .iter()
        .map(ToString::to_string)
        .collect::<String>();
    assert!(details.contains("fix · Completed · Time 3s"), "{details}");
    assert!(details.contains("Total run time 22m 11s"), "{details}");
}

#[test]
fn elapsed_cards_keep_seconds_across_minutes_hours_and_days() {
    use crate::transcript::{elapsed, span_precise, transcript};
    for (ms, expected) in [
        (0, "0s"),
        (59999, "59s"),
        (60000, "1m 0s"),
        (61000, "1m 1s"),
        (3599999, "59m 59s"),
        (3600000, "1h 0m 0s"),
        (7262000, "2h 1m 2s"),
        (86399999, "23h 59m 59s"),
        (86400000, "1d 0h 0m 0s"),
        (183845000, "2d 3h 4m 5s"),
    ] {
        assert_eq!(span_precise(ms), expected);
        assert_eq!(elapsed(&json!({"started":1000,"ended":1000+ms})), expected);
    }
    let a = app(
        json!({"subjects":[{"id":"s","title":"Demo","adapter":"claude"}],
     "runs":[{"id":"parent","subject":"s","status":"delegated","started":1000,"ended":7263000}]}),
    );
    for details in [false, true] {
        let text = transcript(&a, "s", details.then_some(0), 120)
            .0
            .into_iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            text.contains("2h 1m 2s") && !text.contains("7262s"),
            "{text}"
        );
    }
}

#[test]
fn architect_progress_distinguishes_activity_and_current_turn() {
    use crate::transcript::{now_ms, transcript};
    let now = now_ms();
    let mut a = app(
        json!({"subjects":[{"id":"s","title":"Demo","adapter":"claude"}],
        "runs":[{"id":"parent","subject":"s","status":"running","started":now-900000,
            "attempt":"a","activityAt":now,"activity":{"lastActivityAt":now,"lastProgressAt":now-750000}}]}),
    );
    let render = |a: &App, details: bool, width| {
        transcript(a, "s", details.then_some(0), width)
            .0
            .into_iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
    };
    for details in [false, true] {
        for width in [52, 120] {
            let text = render(&a, details, width);
            assert_eq!(text.matches("Last progress 12m").count(), 1, "{text}");
            if details {
                assert!(text.contains("Last activity"));
            }
        }
    }
    a.data["runs"][0]["review"] = json!("child");
    assert!(render(&a, false, 120).contains("Last progress 12m"));
    a.data["runs"][0]["interruptTimeline"] =
        json!({"attempt":"a","segments":[{"id":"fix","started":now-1000}]});
    assert!(render(&a, false, 120).contains("Last progress unknown"));
    a.data["runs"][0]["activity"] = json!(null);
    assert!(render(&a, true, 120).contains("Last progress unknown"));
    for status in ["delegated", "completed", "queued", "waiting"] {
        a.data["runs"][0]["status"] = json!(status);
        assert!(!render(&a, false, 120).contains("Last progress"));
    }
}

#[test]
fn closed_input_preserves_drafts_and_offers_queue() {
    let mut a = running_project();
    a.data["runs"][0]["inputClosed"] = json!(true);
    a.data["runs"][0]["canInterrupt"] = Value::Null;
    a.paste("recheck");
    ctrl(&mut a, 'x');
    assert!(a.info.contains("Input closed"));
    for width in [58, 120] {
        let text = screen(&a, width);
        assert!(!text.contains("lacksnativeinterrupt"));
        assert!(
            text.contains("Inputclosed") && text.contains("Ctrl+E"),
            "{text}"
        );
    }
    a.overlay = "Help".into();
    assert!(screen(&a, 120).contains("afterthisclientexits"));
    a.overlay.clear();
    assert!(a.request().unwrap_err().contains("Draft kept"));
    assert_eq!(a.editor().lines()[0], "recheck");
    assert_eq!(
        a.request_mode(Some(crate::shell::SendMode::Queue))
            .unwrap()
            .1["mode"],
        "queue"
    );
}

#[test]
fn external_wait_cards_are_current_and_linked_once() {
    use crate::transcript::{now_ms, stage, state, transcript};
    let mut a = running_project();
    let now = now_ms();
    a.data["runs"][0]["externalWait"] =
        json!({"attempt":"worker","reason":"CI checks","deadline":now+750000,"intervalMs":60000});
    a.data["exchanges"] = json!([{"id":"one","text":"a","run":"current","subject":"s"},{"id":"two","text":"b","run":"current","subject":"s"}]);
    assert_eq!(state(&a.data["runs"][0]), "Waiting externally");
    for width in [52, 118] {
        for lines in [
            transcript(&a, "s", Some(0), width).0,
            transcript(&a, "s", None, width).0,
            stage(&a, width).0,
        ] {
            let text = lines
                .iter()
                .map(|l| l.to_string())
                .collect::<Vec<_>>()
                .join("\n");
            assert_eq!(text.matches("Waiting for CI checks").count(), 1, "{text}");
            assert!(
                text.contains("UTC") && text.contains("remaining") && text.contains("1m 0s"),
                "{text}"
            );
        }
    }
    a.data["runs"][0]["externalWait"]["deadline"] = json!(now - 60000);
    assert_eq!(state(&a.data["runs"][0]), "Overdue");
    assert!(screen(&a, 118).contains("Overdueby"));
    a.data["runs"][0]["attempt"] = json!("replacement");
    assert_eq!(state(&a.data["runs"][0]), "Running");
    assert!(!screen(&a, 118).contains("CIchecks"));
}

#[test]
fn external_wait_custom_reply_targets_the_question_even_during_drain() {
    let mut a = app(
        json!({"subjects":[{"id":"s","title":"Service","adapter":"claude"}],
 "runs":[{"id":"current","subject":"s","status":"running","attempt":"worker","inputClosed":true}],
 "inbox":[{"id":"item","kind":"question","source":"architect-wait:worker","subject":"s","questionId":"q","text":"Overdue","form":{"choices":["Continue waiting","Stop task"],"custom":true}}]}),
    );
    assert_eq!(a.counts(None), (1, 0));
    keys(&mut a, " n");
    press(&mut a, Enter);
    assert!(a.prompt.as_ref().unwrap().inbox_answer());
    press(&mut a, Char('i'));
    a.paste("check once");
    let (path, body) = a.request().unwrap();
    assert_eq!(path, "inbox/item/answer");
    assert_eq!(body["questionId"], "q");
    a.data["inbox"] = json!([]);
    assert!(a.request().is_err());
}

#[test]
fn reader_jumps_in_console_preview_and_pin_without_changing_editor_keys() {
    use crate::transcript::Message;
    let mut a = app(json!({"subjects":[{"id":"s","title":"Project"}],
 "exchanges":[{"id":"x","text":"query","status":"done","subject":"s"}],
 "entries":[{"subject":"main","role":"Console","run":"x","text":"long reply ".repeat(500)},
 {"subject":"s","role":"You","text":"inspect"},
 {"subject":"s","role":"Architect","text":"answer ".repeat(500)}]}));
    ctrl(&mut a, 'k');
    screen(&a, 50);
    keys(&mut a, "ggJ");
    assert!(a.draft().reader.borrow().message() == Some(Message::Entry(0)));
    keys(&mut a, "K");
    assert!(a.draft().reader.borrow().message() == Some(Message::Prompt(0)));
    press(&mut a, Enter);
    assert!(a.preview.is_some());
    for pinned in [false, true] {
        if pinned {
            press(&mut a, Char('p'));
            assert!(a.preview.is_none());
        }
        screen(&a, 64);
        keys(&mut a, "ggJ");
        assert!(a.draft().reader.borrow().message() == Some(Message::Entry(2)));
        keys(&mut a, "K");
        assert!(a.draft().reader.borrow().message() == Some(Message::Entry(1)));
    }
    ctrl(&mut a, 'j');
    press(&mut a, Char('i'));
    keys(&mut a, "JK");
    assert_eq!(a.editor().lines()[0], "JK");
}

#[test]
fn chinese_snapshot_localizes_chrome_without_translating_messages() {
    let mut a = app(json!({}));
    a.update_snapshot(json!({"language":"zh-CN","exchanges":[{"id":"one","text":"Running","answer":"Console","status":"completed"}]}));
    let wide = screen(&a, 124);
    assert!(
        wide.contains("待处理") && wide.contains("主台") && wide.contains("Running"),
        "{wide}"
    );
    a.overlay = "Inbox".into();
    assert!(screen(&a, 56).contains("收件箱"));
    a.overlay.clear();
    a.update_snapshot(json!({}));
    assert!(screen(&a, 124).contains("Needsyou"));
}

#[test]
fn quota_and_quiet_clocks_are_separate_from_tool_time() {
    let mut lines = Vec::new();
    let a = App::default();
    let r = json!({"status":"completed","ended":100000,"attempt":"a","quotaWaitMs":123000,"supervision":{"attempt":"a","quietThreshold":90000,"excessMs":4000}});
    crate::transcript::activity_detail_lines(&mut lines, &a, &r, 6, "");
    assert_eq!(lines[0].to_string(), "Quota wait 2m 3s");
    assert_eq!(lines[1].to_string(), "Beyond idle limit 14s");
}

#[test]
fn console_lists_all_open_siblings_and_opens_the_selected_subject() {
    use crate::transcript::Message;
    let mut a = batch_view();
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    let screen = screen(&a, 120);
    assert!(
        screen.contains("Preparelibrary")
            && screen.contains("Buildclient")
            && screen.contains("Writedocs"),
        "{screen}"
    );
    assert!(a.draft().reader.borrow_mut().locate(Message::Card(2)));
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
}
#[test]
fn serial_workers_show_the_live_slot_reason_only_while_queued() {
    use crate::transcript::state;
    for status in ["queued", "waiting_quota"] {
        for (reason, label) in [
            ("capacity", "Waiting for worker slot"),
            ("account", "Waiting for account slot"),
        ] {
            let mut r = json!({"status":status,"parent":"r","slotWait":reason});
            assert_eq!(state(&r), label);
            r["status"] = json!("running");
            assert_eq!(state(&r), "Running");
        }
    }
    assert_eq!(state(&json!({"status":"queued","parent":"r"})), "Queued");
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Wait"}],
        "runs":[
            {"id":"p","subject":"s","status":"delegated","child":"c"},
            {"id":"c","subject":"s","parent":"p","status":"queued","slotWait":"account"}
        ]
    }));
    assert!(!a.running("s"));
    a.data["runs"][0]["group"] = json!({"jobs":["c"]});
    a.data["runs"][1]["member"] = json!({"name":"one","blocked":"capacity"});
    a.data["runs"][1]["slotWait"] = json!(null);
    assert!(!a.running("s"));
    a.data["runs"][1]["status"] = json!("running");
    assert!(a.running("s"));
}

fn batch_view() -> App {
    let mut a = app(json!({
      "features":{"send":["queue","interrupt"],"jobs":["cancel","amend","redirect"]},
      "subjects":[{"id":"s","title":"Batch"}],
      "runs":[
      {"id":"root","subject":"s","status":"delegated","queueAfterReview":true,"child":"first","attempt":"review","group":{"jobs":["first","second","third"]}},
      {"id":"first","subject":"s","parent":"root","text":"Prepare library","category":"core","member":{"name":"Lib"},"status":"running","attempt":"one","canDirectJob":true},
      {"id":"second","subject":"s","parent":"root","text":"Build client","category":"ui","member":{"name":"Client","revision":2,"blocked":"dependencies"},"status":"queued","canAmend":true,"dependencies":[{"name":"Lib"}]},
      {"id":"third","subject":"s","parent":"root","text":"Write docs","category":"docs","member":{"name":"Manual"},"status":"running","attempt":"three","canDirectJob":true,"isolation":{"state":"ready"}}
    ],"entries":[]}));
    a.open("s".into());
    a
}
#[test]
fn worker_counts_and_resource_holders_stay_with_their_batch() {
    let mut a = batch_view();
    for (key, expected) in [
        ("dependencies", "Waiting for prerequisites"),
        ("resources", "Waiting for shared resource"),
        ("capacity", "Waiting for worker slot"),
        ("account", "Waiting for account slot"),
        ("workspace", "Waiting for workspace"),
        ("review", "Waiting for review"),
    ] {
        let mut job = json!({"status":"queued","member":{"blocked":key},"blockedBy":["other"]});
        assert_eq!(crate::transcript::state(&job), expected);
        job["status"] = json!("running");
        assert_eq!(crate::transcript::state(&job), "Running");
    }
    a.data["runs"][0]["parallel"] =
        json!({"running":2,"peak":3,"queued":1,"limits":{"global":5,"project":3,"account":2}});
    a.data["runs"][1]["member"]["resources"] = json!(["device"]);
    a.data["runs"][2]["member"]["blocked"] = json!("resources");
    a.data["runs"][2]["member"]["verificationOnly"] = json!(true);
    a.data["runs"][2]["resourceHolders"] =
        json!([{"job":"first","name":"Lib","resource":"device"}]);
    for width in [54, 120] {
        let frame = screen(&a, width);
        assert!(
            frame.contains("Workers2/3") && frame.contains("Peak3") && frame.contains("Queued1"),
            "{frame}"
        );
        assert!(
            frame.contains("Verificationonly") && frame.contains("Blockedby·device·Libfirst"),
            "{frame}"
        );
    }
    assert!(
        a.draft()
            .reader
            .borrow_mut()
            .locate(crate::transcript::Message::Summary)
    );
    press(&mut a, Enter);
    let frame = screen(&a, 120);
    assert!(
        frame.contains("Limits(global/project/account)5/3/2"),
        "{frame}"
    );
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    let frame = screen(&a, 120);
    assert_eq!(frame.matches("Workers2/3").count(), 1, "{frame}");
    assert!(frame.contains("Exclusiveresources·device"), "{frame}");
}

#[test]
fn batch_job_selection_stays_bound_in_previews_pins_and_retries() {
    use crate::shell::SendMode::*;
    use crate::transcript::Message;
    for pinned in [false, true] {
        let mut a = batch_view();
        if pinned {
            press(&mut a, Char('p'));
        }
        let frame = screen(&a, 110);
        assert!(
            frame.contains("Waitingforprerequisites")
                && frame.contains("Isolatedworktree")
                && frame.contains("Dependson·Lib"),
            "{frame}"
        );
        assert!(a.draft().reader.borrow_mut().locate(Message::Card(3)));
        keys(&mut a, " j");
        a.paste("keep the interface");
        assert!(a.supports_send(Interrupt));
        assert!(!a.supports_send(Queue));
        assert!(a.request().is_err());
        let request = a.request_mode(Some(Interrupt)).unwrap();
        assert_eq!(request.1["expectedJob"], "third");
        assert_eq!(request.1["expectedJobAttempt"], "three");
        assert_eq!(request.1["expectedRun"], "root");
        assert_eq!(a.request_mode(Some(Interrupt)).unwrap(), request);
        a.data["runs"][3]["attempt"] = json!("new");
        assert!(a.request_mode(Some(Interrupt)).is_err());
        assert_eq!(a.editor().lines()[0], "keep the interface");
    }
}
#[test]
fn batch_direction_while_the_architect_reviews_another_job_stays_targeted() {
    use crate::shell::SendMode::*;
    use crate::transcript::Message;
    let mut a = batch_view();
    a.data["runs"][0]["status"] = json!("running");
    a.data["runs"][0]["group"]["reviewing"] = json!("first");
    a.data["runs"][1]["status"] = json!("completed");
    a.data["runs"][1]["member"]["review"] = json!("reviewing");
    screen(&a, 110);
    assert!(a.draft().reader.borrow_mut().locate(Message::Card(3)));
    keys(&mut a, " j");
    a.paste("keep the interface");
    let (_, req) = a.request_mode(Some(Interrupt)).unwrap();
    assert_eq!(req["mode"], "redirect");
    assert_eq!(req["expectedJob"], "third");
    assert_eq!(req["expectedAttempt"], "review");
    a.data["runs"][0]["attempt"] = json!("next");
    assert!(a.request_mode(Some(Interrupt)).is_err());
}
#[test]
fn batch_amendment_never_becomes_an_ordinary_send_after_launch_or_reconnection() {
    use crate::transcript::Message;
    let mut a = batch_view();
    screen(&a, 42);
    assert!(a.draft().reader.borrow_mut().locate(Message::Card(2)));
    keys(&mut a, " j");
    a.paste("include tablet");
    let req = a.request().unwrap();
    assert_eq!(req.0, "runs/second/amend");
    assert_eq!(req.1["expectedRevision"], 2);
    assert_eq!(req.1["expectedParent"], "root");
    a.data["runs"][2]["member"]["revision"] = json!(3);
    assert!(a.request().is_err());
    a.data["features"]["jobs"] = Value::Null;
    assert!(a.request().is_err());
    assert_eq!(a.editor().lines()[0], "include tablet");
}

/// Runs `tests::{name}` again in a child process against a loopback socket
/// that answers every request. Returns None inside the child, so the caller
/// drives keys there, and the recorded (route, body) pairs in the parent.
/// The child never sees a real daemon socket or state directory.
fn loopback(name: &str) -> Option<Vec<(String, Value)>> {
    use std::{
        io::{Read, Write},
        os::unix::net::UnixListener,
        process::Command,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        time::Duration,
    };
    if std::env::var_os("AEOLUS_ISOLATED_TEST").is_some() {
        return None;
    }
    let path = std::env::temp_dir().join(format!("aeolus-{}.sock", uuid::Uuid::new_v4()));
    let socket = UnixListener::bind(&path).unwrap();
    socket.set_nonblocking(true).unwrap();
    let done = Arc::new(AtomicBool::new(false));
    let finished = done.clone();
    let worker = std::thread::spawn(move || {
        let mut requests = vec![];
        // `mark/drop` closes the next connection without an answer and
        // `mark/reject` makes the daemon refuse the next request.
        let mut next = "";
        loop {
            let mut stream = match socket.accept() {
                Ok((stream, _)) => stream,
                Err(_) if finished.load(Ordering::SeqCst) => break,
                Err(_) => {
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                }
            };
            stream.set_nonblocking(false).unwrap();
            let mut bytes = vec![];
            let (route, body) = loop {
                let mut part = [0u8; 2048];
                let count = stream.read(&mut part).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&part[..count]);
                if let Some((header, body)) =
                    std::str::from_utf8(&bytes).unwrap().split_once("\r\n\r\n")
                    && (header.starts_with("GET ") || serde_json::from_str::<Value>(body).is_ok())
                {
                    let route = header.split_whitespace().nth(1).unwrap();
                    break (
                        route.trim_start_matches("/v1/").to_owned(),
                        serde_json::from_str(body).unwrap_or(Value::Null),
                    );
                }
            };
            let planned = std::mem::take(&mut next);
            if let Some(plan) = route.strip_prefix("mark/")
                && matches!(plan, "drop" | "reject")
            {
                next = if plan == "drop" { "drop" } else { "reject" };
            }
            if planned == "drop" {
                requests.push((route, body));
                continue;
            }
            let response = if planned == "reject" {
                r#"{"error":"Delegation cannot change now"}"#
            } else if route == "subjects/sequenced/configure" {
                r#"{"subjectId":"sequenced","throughSeq":12}"#
            } else if route.contains("broken") {
                r#"{"error":"cannot cancel"}"#
            } else if route == "projects/create" && body["text"] == "Legacy" {
                r#"{"subjectId":"made","runId":"made-run"}"#
            } else if route == "projects/create" {
                r#"{"subjectId":"made","runId":"made-run","throughSeq":12}"#
            } else if route == "snapshot" {
                r#"{"throughSeq":12,"subjects":[{"id":"made","title":"New"}]}"#
            } else {
                r#"{"ok":true}"#
            };
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{response}",
                response.len()
            )
            .unwrap();
            requests.push((route, body));
        }
        requests
    });
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", &format!("tests::{name}")])
        .env("AEOLUS_SOCKET", &path)
        .env("AEOLUS_ISOLATED_TEST", "1")
        .output()
        .unwrap();
    // Every request is synchronous, so all were answered before the child exited.
    done.store(true, Ordering::SeqCst);
    let requests = worker.join().unwrap();
    std::fs::remove_file(path).unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        output.status.success() && stdout.contains("1 passed"),
        "{stdout}{}",
        String::from_utf8_lossy(&output.stderr)
    );
    Some(requests)
}

/// Record a step boundary in the loopback log of the child process.
fn mark(label: &str) {
    crate::daemon::call(&format!("mark/{label}"), None).unwrap();
}

/// Only cancellations and step marks; each cancel carries a request ID.
fn cancels(requests: Vec<(String, Value)>) -> Vec<String> {
    requests
        .into_iter()
        .filter(|(route, body)| !route.ends_with("/cancel") || body["requestId"].is_string())
        .map(|(route, _)| route)
        .collect()
}

fn stoppable() -> Value {
    json!({
      "features":{"send":["queue","interrupt"],"inbox":["ignore","restore"]},
      "subjects":[{"id":"idle","title":"Idle"},{"id":"review","title":"Review"},
        {"id":"b","title":"Beta"},{"id":"a","title":"Alpha"}],
      "runs":[
        {"id":"ra","subject":"a","status":"running","attempt":"a1","canInterrupt":true},
        {"id":"rb","subject":"b","status":"running","attempt":"b1"},
        {"id":"rr","subject":"review","status":"uncertain","attempt":"r1","issue":"worker_lost"}]
    })
}

/// The rows of the list without the headings of the projects.
fn listed(a: &App) -> Vec<String> {
    let mut rows = a.tree();
    rows.retain(|row| !row.starts_with("project:"));
    rows
}

fn select_subject(a: &mut App, id: &str) {
    a.selected = a.tree().iter().position(|s| s == id).unwrap();
}

#[test]
fn tree_x_stops_only_after_a_second_press_on_the_same_attempt() {
    if let Some(requests) = loopback("tree_x_stops_only_after_a_second_press_on_the_same_attempt") {
        let guards: Vec<_> = requests
            .iter()
            .filter(|(route, _)| route.ends_with("/cancel"))
            .map(|(_, b)| (b["expectedAttempt"].clone(), b["expectedStatus"].clone()))
            .collect();
        assert_eq!(
            guards,
            [
                (json!("a1"), json!("running")),
                (json!("a2"), json!("running"))
            ]
        );
        assert_eq!(
            cancels(requests),
            [
                "mark/first",
                "mark/second",
                "runs/ra/cancel",
                "mark/moved",
                "mark/other",
                "mark/attempt",
                "runs/ra/cancel",
                "mark/refresh",
                "mark/idle",
                "mark/uncertain",
                "mark/modifier",
                "mark/end"
            ]
        );
        return;
    }
    let mut a = app(stoppable());
    press(&mut a, Char(' '));
    press(&mut a, Char('e'));
    assert_eq!(a.focus, Focus::Tree);
    select_subject(&mut a, "a");
    mark("first");
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Press x again to stop Alpha");
    assert!(a.pending_stop.is_some());
    mark("second");
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Stopping · Alpha");
    assert!(a.pending_stop.is_none());

    mark("moved");
    press(&mut a, Char('x'));
    press(&mut a, Char('j'));
    assert!(a.pending_stop.is_none());
    select_subject(&mut a, "a");
    press(&mut a, Char('x'));
    assert!(a.info.starts_with("Press x again"));
    press(&mut a, Esc);
    assert_eq!(a.focus, Focus::Tree, "Esc only disarms");
    assert!(a.pending_stop.is_none() && a.info.is_empty());

    mark("other");
    press(&mut a, Char('x'));
    press(&mut a, Char('z'));
    assert!(a.pending_stop.is_none());
    press(&mut a, Char('x'));

    mark("attempt");
    let mut next = a.data.clone();
    next["runs"][0]["attempt"] = json!("a2");
    a.update_snapshot(next);
    assert!(a.pending_stop.is_none());
    press(&mut a, Char('x'));
    assert!(a.info.starts_with("Press x again"));
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Stopping · Alpha");

    // A refresh that changes the selected subject's notices requires a
    // fresh selection before x acts again.
    mark("refresh");
    press(&mut a, Char('x'));
    let mut next = a.data.clone();
    next["inbox"] = json!([{"id":"n","subject":"a","kind":"unread"}]);
    a.update_snapshot(next);
    assert!(a.pending_stop.is_none());
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Subject changed. Select the item again.");
    assert!(a.pending_stop.is_none());

    mark("idle");
    select_subject(&mut a, "idle");
    for _ in 0..2 {
        press(&mut a, Char('x'));
        assert_eq!(a.info, "Nothing to stop");
    }
    mark("uncertain");
    select_subject(&mut a, "review");
    for _ in 0..2 {
        press(&mut a, Char('x'));
        assert!(a.info.contains("Space r"), "{}", a.info);
        assert!(a.pending_stop.is_none());
    }
    mark("modifier");
    select_subject(&mut a, "a");
    for _ in 0..2 {
        a.key(KeyEvent::new(Char('x'), KeyModifiers::ALT));
    }
    assert!(a.pending_stop.is_none());
    a.online = false;
    press(&mut a, Char('x'));
    assert!(a.info.contains("Offline"));
    assert!(a.pending_stop.is_none());
    mark("end");
}

#[test]
fn stop_confirmation_cannot_cross_a_disconnect_blur_or_status_change() {
    let mut a = app(stoppable());
    tree_focus(&mut a);
    select_subject(&mut a, "a");
    for reason in ["disconnect", "blur", "status"] {
        press(&mut a, Char('x'));
        assert!(a.pending_stop.is_some());
        match reason {
            "disconnect" => {
                a.disconnected();
                a.online = true;
                a.update_snapshot(stoppable());
            }
            "blur" => {
                a.set_blurred(true);
                a.set_blurred(false);
            }
            _ => {
                let mut next = stoppable();
                next["runs"][0]["status"] = json!("waiting");
                a.update_snapshot(next);
            }
        }
        assert!(a.pending_stop.is_none(), "{reason}");
        assert!(!a.info.contains("again to stop"));
    }
}

#[test]
fn inbox_running_rows_stop_after_confirmation_and_notices_ignore_x() {
    if let Some(requests) =
        loopback("inbox_running_rows_stop_after_confirmation_and_notices_ignore_x")
    {
        assert_eq!(
            cancels(requests),
            [
                "mark/notice",
                "mark/running",
                "runs/ra/cancel",
                "mark/moved",
                "mark/escape",
                "runs/rb/cancel",
                "mark/end"
            ]
        );
        return;
    }
    let mut data = stoppable();
    data["inbox"] = json!([{"id":"n","subject":"idle","kind":"unread"}]);
    let mut a = app(data);
    press(&mut a, Char(' '));
    press(&mut a, Char('n'));
    assert_eq!(a.overlay, "Inbox");
    assert!(a.list.running.is_none());
    mark("notice");
    for _ in 0..2 {
        press(&mut a, Char('x'));
    }
    assert!(a.pending_stop.is_none() && a.info.is_empty());
    assert!(!screen(&a, 120).contains("xstop"));

    ctrl(&mut a, 'j');
    let first = a.list.running.clone().unwrap();
    assert_eq!(first, "a");
    assert!(screen(&a, 120).contains("xstop·Ctrl+J/K"));
    mark("running");
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Press x again to stop Alpha");
    assert!(screen(&a, 120).contains("xagaintostop·Esccancel"));
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Stopping · Alpha");

    mark("moved");
    press(&mut a, Char('x'));
    press(&mut a, Char('j'));
    assert_eq!(a.list.running.as_deref(), Some("b"));
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Press x again to stop Beta");
    mark("escape");
    press(&mut a, Esc);
    assert_eq!(a.overlay, "Inbox", "Esc only disarms");
    press(&mut a, Char('x'));
    press(&mut a, Char('x'));
    assert_eq!(a.info, "Stopping · Beta");
    mark("end");
}

#[test]
fn ctrl_x_with_an_empty_draft_stops_and_otherwise_keeps_interrupt() {
    if let Some(requests) =
        loopback("ctrl_x_with_an_empty_draft_stops_and_otherwise_keeps_interrupt")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/insert",
                "runs/ra/cancel",
                "mark/reader",
                "runs/ra/cancel",
                "mark/text",
                "subjects/a/send",
                "mark/unsupported",
                "mark/blank",
                "mark/selection",
                "mark/console",
                "mark/delegated",
                "runs/parent/cancel",
                "runs/parent/cancel",
                "mark/batch",
                "runs/root/cancel",
                "runs/root/cancel",
                "mark/error",
                "runs/broken/cancel",
                "mark/end"
            ]
        );
        assert_eq!(requests[5].1["mode"], "interrupt");
        assert_eq!(requests[5].1["text"], "revise");
        return;
    }
    let mut a = app(stoppable());
    a.open("a".into());
    press(&mut a, Char('i'));
    mark("insert");
    ctrl(&mut a, 'x');
    assert_eq!(a.info, "Stopping · Alpha");
    assert!(a.inserting(), "stopping keeps the editor mode");
    mark("reader");
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    ctrl(&mut a, 'x');
    assert_eq!(a.info, "Stopping · Alpha");

    mark("text");
    ctrl(&mut a, 'j');
    ctrl(&mut a, 'j');
    a.paste("revise");
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().lines(), [""]);

    // Without native interrupt support a nonempty draft never stops the run.
    mark("unsupported");
    press(&mut a, Char('i'));
    assert!(a.inserting() && a.current() == "a");
    a.data["runs"][0]["canInterrupt"] = Value::Null;
    a.paste("again");
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().lines(), ["again"]);
    a.data["runs"][0]["canInterrupt"] = json!(true);
    press(&mut a, Esc);
    press(&mut a, Char('d'));
    press(&mut a, Char('d'));
    press(&mut a, Char('i'));

    mark("blank");
    assert!(a.inserting() && a.current() == "a");
    a.paste("  ");
    ctrl(&mut a, 'x');
    press(&mut a, Esc);
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().lines(), ["  "]);
    assert!(a.info.is_empty(), "{}", a.info);
    press(&mut a, Char('d'));
    press(&mut a, Char('d'));
    assert_eq!(a.editor().lines(), [""]);

    // One or more line breaks are text, even though there is nothing to send.
    press(&mut a, Char('i'));
    for n in 1..=2 {
        assert!(a.inserting() && a.current() == "a");
        a.key(KeyEvent::new(Enter, KeyModifiers::ALT));
        let recipient = a.draft().recipient.clone();
        assert!(recipient.is_some());
        assert!(!screen(&a, 120).contains("Ctrl+Xstop"));
        ctrl(&mut a, 'x');
        ctrl(&mut a, 'e');
        assert_eq!(a.editor().cursor(), (n, 0));
        assert_eq!(a.editor().lines(), vec![""; n + 1]);
        assert_eq!(a.draft().recipient, recipient);
    }
    press(&mut a, Esc);
    ctrl(&mut a, 'x');
    assert!(!bottom(&a, 160).contains("Ctrl+X stop"));
    assert!(a.info.is_empty());
    for _ in 0..2 {
        press(&mut a, Char('d'));
        press(&mut a, Char('d'));
    }
    assert_eq!(a.editor().lines(), [""]);
    assert!(bottom(&a, 160).contains("Ctrl+X stop"));

    mark("selection");
    a.data["entries"] = json!([{"subject":"a","role":"You","text":"hello"}]);
    a.revision += 1;
    ctrl(&mut a, 'k');
    screen(&a, 120);
    press(&mut a, Char('v'));
    assert!(a.draft().reader.borrow().selecting());
    ctrl(&mut a, 'x');
    assert!(a.draft().reader.borrow().selecting());

    mark("console");
    a.open("main".into());
    for focus in [Focus::Read, Focus::Input] {
        a.focus = focus;
        ctrl(&mut a, 'x');
    }
    a.focus = Focus::Read;
    ctrl(&mut a, 'h');
    assert!(a.info.is_empty());

    // The same rule as X: the delegated parent, never its running child.
    mark("delegated");
    let mut a = app(json!({"subjects":[{"id":"s","title":"Service"}],"runs":[
      {"id":"child","subject":"s","status":"running","parent":"parent","attempt":"c"},
      {"id":"parent","subject":"s","status":"delegated","child":"child","attempt":"p"}]}));
    a.open("s".into());
    ctrl(&mut a, 'x');
    press(&mut a, Char('X'));
    assert_eq!(a.info, "Stopping · Service");

    // A batch parent cancels every member, even when a member waits.
    mark("batch");
    a.data["runs"] = json!([
      {"id":"member","subject":"s","status":"waiting_quota","parent":"root","member":{"revision":1}},
      {"id":"root","subject":"s","status":"delegated","group":{"jobs":["member"]},"attempt":"g"}]);
    ctrl(&mut a, 'x');
    press(&mut a, Char('X'));

    mark("error");
    a.data["runs"] = json!([{"id":"broken","subject":"s","status":"running"}]);
    press(&mut a, Char('X'));
    assert_eq!(a.info, "cannot cancel");
    a.data["runs"] = json!([]);
    press(&mut a, Char('X'));
    assert_eq!(a.info, "Nothing to stop");
    mark("end");
}

#[test]
fn capital_x_and_r_never_reach_the_open_conversation_from_a_sidebar() {
    if let Some(requests) =
        loopback("capital_x_and_r_never_reach_the_open_conversation_from_a_sidebar")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/subjects",
                "mark/activity",
                "mark/draft",
                "runs/ra/cancel",
                "mark/reader",
                "subjects/a/rotate",
                "runs/ra/cancel",
                "mark/end"
            ]
        );
        return;
    }
    // Alpha is open and pinned, Beta is selected in the list.
    let mut a = app(stoppable());
    a.open("a".into());
    press(&mut a, Char('p'));
    mark("subjects");
    tree_focus(&mut a);
    select_subject(&mut a, "b");
    for key in ['X', 'R'] {
        press(&mut a, Char(key));
        assert!(a.info.is_empty(), "{key}: {}", a.info);
        assert!(a.focus == Focus::Tree && a.pending_stop.is_none());
    }
    mark("activity");
    press(&mut a, Char(' '));
    press(&mut a, Char('f'));
    assert_eq!(a.focus, Focus::Feed);
    for key in ['X', 'R'] {
        press(&mut a, Char(key));
        assert!(a.info.is_empty(), "{key}: {}", a.info);
    }
    // The notice about a quota wait names X in the draft. Nothing names R.
    mark("draft");
    ctrl(&mut a, 'j');
    press(&mut a, Char('R'));
    assert!(a.info.is_empty() && a.editor().lines() == [""]);
    press(&mut a, Char('X'));
    assert_eq!(a.info, "Stopping · Alpha");
    mark("reader");
    a.focus = Focus::Read;
    press(&mut a, Char('R'));
    assert_eq!(a.info, "Accepted");
    press(&mut a, Char('X'));
    assert_eq!(a.info, "Stopping · Alpha");
    mark("end");
}

fn bottom(app: &App, width: u16) -> String {
    let mut t = Terminal::new(TestBackend::new(width, 40)).unwrap();
    t.draw(|f| view::render(f, app)).unwrap();
    let buffer = t.backend().buffer();
    (0..width)
        .map(|x| buffer[(x, 39)].symbol())
        .collect::<String>()
}

#[test]
fn hint_bar_follows_focus_and_stop_state() {
    let mut a = app(stoppable());
    // Console reader.
    a.focus = Focus::Read;
    let row = bottom(&a, 120);
    assert!(
        row.trim_end().ends_with("i insert · Space menu · q quit"),
        "{row}"
    );
    assert!(!row.contains("stop"));
    // Subject tree with a running subject selected.
    press(&mut a, Char(' '));
    press(&mut a, Char('e'));
    select_subject(&mut a, "a");
    let row = bottom(&a, 120);
    assert!(
        row.trim_end()
            .ends_with("Enter open · x stop · m menu · / search · q close · Space menu"),
        "{row}"
    );
    // i ignore acts only when the selected subject has a notice.
    a.data["inbox"] = json!([{"id":"n","subject":"a","kind":"unread"}]);
    let row = bottom(&a, 120);
    assert!(
        row.trim_end()
            .ends_with("Enter open · x stop · m menu · / search · i ignore · q close · Space menu"),
        "{row}"
    );
    assert!(row.starts_with(" NORMAL  Subjects"));
    let narrow = bottom(&a, 50);
    assert!(
        narrow.trim_end().ends_with("Enter open · x stop · m menu"),
        "{narrow}"
    );
    select_subject(&mut a, "idle");
    assert!(!bottom(&a, 120).contains("x stop"));
    select_subject(&mut a, "review");
    assert!(
        !bottom(&a, 120).contains("x stop"),
        "uncertain runs need review"
    );
    select_subject(&mut a, "a");
    press(&mut a, Char('x'));
    let armed = bottom(&a, 120);
    assert!(armed.contains("Press x again to stop Alpha"), "{armed}");
    assert!(
        armed.contains("x again to stop · Esc cancel · Enter open"),
        "{armed}"
    );
    assert!(!armed.contains("· x stop"));
    // Status text keeps priority. Hints never overlap or wrap into it.
    a.info = "A long status message that leaves little room on this row".into();
    let row = bottom(&a, 110);
    assert!(
        row.trim_end()
            .ends_with("on this row    x again to stop · Esc cancel"),
        "{row}"
    );
    for width in [80, 105] {
        let row = bottom(&a, width);
        assert!(row.trim_end().ends_with("little room on this row"), "{row}");
    }
    a.pending_stop = None;
    a.info.clear();
    a.online = false;
    assert!(!bottom(&a, 120).contains("x stop"));
    a.online = true;

    // Conversation reader, preview and pinned.
    a.open("a".into());
    let row = bottom(&a, 140);
    assert!(
        row.trim_end().ends_with(
            "X stop · i insert · Enter details · p pin · Esc close · R rotate · Space menu"
        ),
        "{row}"
    );
    assert!(!screen(&a, 140).contains("ppin·Escclose·Xstop"));
    let narrow = bottom(&a, 60);
    assert!(
        narrow
            .trim_end()
            .ends_with("X stop · i insert · Enter details"),
        "{narrow}"
    );
    press(&mut a, Char('p'));
    let row = bottom(&a, 140);
    assert!(
        row.trim_end()
            .ends_with("X stop · i insert · Enter details · R rotate · Space menu")
    );
    // Draft NORMAL and INSERT.
    ctrl(&mut a, 'j');
    let row = bottom(&a, 120);
    assert!(
        row.trim_end()
            .ends_with("Ctrl+X stop · i insert · Space menu"),
        "{row}"
    );
    press(&mut a, Char('i'));
    let row = bottom(&a, 120);
    assert!(
        row.trim_end().ends_with("Esc normal · Alt+Enter newline"),
        "{row}"
    );
    assert!(screen(&a, 120).contains("Ctrl+Xstop"));
    a.paste(" ");
    assert!(!screen(&a, 120).contains("Ctrl+Xstop"));
    press(&mut a, Esc);
    let row = bottom(&a, 120);
    // Whitespace is not empty for Ctrl+X and has nothing to send.
    assert!(
        row.trim_end().ends_with("i insert · Space menu")
            && !row.contains("send")
            && !row.contains("Ctrl+X"),
        "{row}"
    );
    press(&mut a, Char('a'));
    a.paste("note");
    press(&mut a, Esc);
    let row = bottom(&a, 120);
    assert!(
        row.trim_end()
            .ends_with("i insert · Enter send · Space menu"),
        "{row}"
    );
    assert!(!row.contains("Ctrl+X"));
    // Feed.
    a.feed = true;
    a.focus = Focus::Feed;
    a.feed_target = None;
    let row = bottom(&a, 120);
    assert!(row.trim_end().ends_with("Space menu"), "{row}");
    // Modal overlays keep their own hint lines.
    a.focus = Focus::Read;
    a.overlay = "Help".into();
    let row = bottom(&a, 120);
    assert!(!row.contains("insert") && !row.contains("menu"), "{row}");
    a.overlay.clear();

    // Translated hints are measured in cells and still fit.
    crate::i18n::select(Some("zh-CN"));
    a.open("main".into());
    a.tree_open = false;
    press(&mut a, Char(' '));
    press(&mut a, Char('e'));
    assert_eq!(a.focus, Focus::Tree);
    select_subject(&mut a, "a");
    // Wide glyphs occupy two cells; the second cell renders as a blank.
    let narrow = bottom(&a, 44).replace(' ', "");
    let wide = bottom(&a, 120).replace(' ', "");
    crate::i18n::select(None);
    assert!(narrow.ends_with("●Enter打开·x停止·m菜单"), "{narrow}");
    assert!(
        wide.ends_with("Enter打开·x停止·m菜单·/搜索·i忽略·q关闭·Space菜单"),
        "{wide}"
    );
}

fn configurable() -> Value {
    json!({
      "features":{"subjects":["configure"],"inbox":["ignore","restore"]},
      "delegationAvailable":true,
      "profiles":[{"adapter":"codex","levels":[]}],
      "mainstage":true,
      "subjects":[
        {"id":"child","title":"Child jobs","delegation":"off"},
        {"id":"busy","title":"Busy","delegation":"off"},
        {"id":"quiet","title":"Quiet","cwd":"/work/quiet","delegation":"off"},
        {"id":"idle","title":"Plain","cwd":"/work/plain"}],
      "runs":[
        {"id":"p","subject":"busy","status":"delegated","attempt":"p1"},
        {"id":"pc","subject":"child","status":"running","attempt":"pc1"},
        {"id":"c","subject":"child","status":"queued","parent":"pc","attempt":"c1"}]
    })
}

fn tree_focus(a: &mut App) {
    // Space e toggles the panel, so an open panel takes a second press.
    for _ in 0..2 {
        if a.focus != Focus::Tree {
            press(a, Char(' '));
            press(a, Char('e'));
        }
    }
    assert_eq!(a.focus, Focus::Tree);
}

/// The first `cols` cells of each rendered row, trailing blanks trimmed.
fn columns(app: &App, width: u16, cols: u16) -> Vec<String> {
    let mut t = Terminal::new(TestBackend::new(width, 40)).unwrap();
    t.draw(|f| view::render(f, app)).unwrap();
    let buffer = t.backend().buffer();
    (0..40)
        .map(|y| {
            (0..cols.min(width))
                .map(|x| buffer[(x, y)].symbol())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect()
}

fn rows(app: &App, width: u16) -> String {
    columns(app, width, width).join("\n")
}

/// The subject title or the run state below it, without panel borders.
fn subject_row(app: &App, width: u16, title: &str, offset: usize) -> String {
    let rows = columns(app, width, 34);
    let i = rows
        .iter()
        .position(|r| r.contains(&format!(" {title}")) && !r.contains('▾'))
        .unwrap_or_else(|| panic!("{rows:#?}"));
    rows[i + offset]
        .chars()
        .skip(1)
        .take_while(|c| *c != '│')
        .collect::<String>()
        .trim_end()
        .to_owned()
}

fn set_delegation(a: &mut App, id: &str, value: Option<&str>) {
    let mut next = a.data.clone();
    for s in next["subjects"].as_array_mut().unwrap() {
        if s["id"] == id {
            match value {
                Some(v) => s["delegation"] = json!(v),
                None => {
                    s.as_object_mut().unwrap().remove("delegation");
                }
            }
        }
    }
    a.update_snapshot(next);
}

const IN_FLIGHT: &str = "Delegation is off. Running jobs finish first, then the architect takes over. Jobs not yet started are withdrawn.";

#[test]
fn settings_toggle_sends_one_configure_per_press_and_never_flips_early() {
    if let Some(requests) =
        loopback("settings_toggle_sends_one_configure_per_press_and_never_flips_early")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/open",
                "mark/ignored",
                "mark/toggle",
                "subjects/idle/configure",
                "mark/back",
                "subjects/idle/configure",
                "mark/escape",
                "mark/offline",
                "mark/reject",
                "subjects/idle/configure",
                "mark/drop",
                "subjects/idle/configure",
                "subjects/idle/configure",
                "mark/drop",
                "subjects/idle/configure",
                "subjects/idle/configure",
                "mark/removed",
                "mark/disabled",
                "subjects/quiet/configure",
                "mark/in-flight",
                "subjects/busy/configure",
                "mark/end"
            ]
        );
        let bodies: Vec<_> = requests
            .iter()
            .filter(|(r, _)| r.ends_with("/configure"))
            .map(|(_, b)| b.clone())
            .collect();
        for body in &bodies {
            assert_eq!(body.as_object().unwrap().len(), 2, "{body}");
            assert!(uuid::Uuid::parse_str(body["requestId"].as_str().unwrap()).is_ok());
        }
        let values: Vec<_> = bodies.iter().map(|b| b["delegation"].clone()).collect();
        assert_eq!(
            values,
            [
                "off", "inherit", "off", "off", "off", "off", "inherit", "inherit", "off"
            ]
        );
        // A lost response is retried with exactly the same request.
        assert_eq!(bodies[3], bodies[4]);
        assert_ne!(bodies[2]["requestId"], bodies[3]["requestId"]);
        // A press asking for the other value starts a new request.
        assert_ne!(bodies[5]["requestId"], bodies[6]["requestId"]);
        return;
    }
    let mut a = app(configurable());
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    assert!(bottom(&a, 160).contains("c settings"));
    mark("open");
    press(&mut a, Char('c'));
    assert_eq!(a.overlay, "Conversation settings");
    let shown = rows(&a, 120);
    assert!(shown.contains("Delegation   On"), "{shown}");
    assert!(shown.contains("Space toggle · Esc close"), "{shown}");
    assert!(shown.contains("The architect may delegate according to delegation.yaml."));

    mark("ignored");
    for key in [Char('x'), Char('j'), Char('z'), Char('n'), Tab, Up] {
        press(&mut a, key);
        assert_eq!(a.overlay, "Conversation settings");
    }
    a.key(KeyEvent::new(Char(' '), KeyModifiers::ALT));
    ctrl(&mut a, 'x');
    assert_eq!(a.overlay, "Conversation settings");
    assert!(a.settings.as_ref().unwrap().saving.is_none());

    mark("toggle");
    press(&mut a, Char(' '));
    let s = a.settings.clone().unwrap();
    assert_eq!(s.saving, Some("off"));
    assert!(s.error.is_none());
    assert!(!a.delegation_off("idle"), "the snapshot still says on");
    let saving = rows(&a, 120);
    assert!(saving.contains("Delegation   Saving…"));
    assert!(!saving.contains("Space toggle"));
    press(&mut a, Enter);
    press(&mut a, Char(' '));
    assert_eq!(a.settings.as_ref(), Some(&s));
    set_delegation(&mut a, "idle", Some("off"));
    assert!(a.settings.as_ref().unwrap().saving.is_none());
    let shown = rows(&a, 120);
    assert!(shown.contains("Delegation   Off"), "{shown}");
    assert!(shown.contains("Aeolus jobs are off. Native subagents may still run."));

    mark("back");
    press(&mut a, Enter);
    assert_eq!(a.settings.as_ref().unwrap().saving, Some("inherit"));
    set_delegation(&mut a, "idle", None);

    mark("escape");
    press(&mut a, Esc);
    assert!(a.overlay.is_empty() && a.settings.is_none());
    assert_eq!(a.focus, Focus::Tree);
    assert!(a.info.is_empty(), "{}", a.info);

    mark("offline");
    press(&mut a, Char('c'));
    a.online = false;
    press(&mut a, Char(' '));
    let s = a.settings.clone().unwrap();
    assert!(s.error.as_deref().unwrap().contains("Offline"), "{s:?}");
    assert!(s.saving.is_none());
    a.online = true;

    mark("reject");
    press(&mut a, Char(' '));
    let s = a.settings.clone().unwrap();
    assert_eq!(s.error.as_deref(), Some("Delegation cannot change now"));
    assert!(s.saving.is_none() && !a.delegation_off("idle"));
    let shown = rows(&a, 120);
    assert!(shown.contains("Delegation   On") && shown.contains("Delegation cannot change now"));

    mark("drop");
    press(&mut a, Char(' '));
    let s = a.settings.clone().unwrap();
    assert!(
        s.error.as_deref().unwrap().starts_with("Not confirmed"),
        "{s:?}"
    );
    assert!(s.saving.is_none());
    assert!(rows(&a, 120).contains("Delegation   On"));
    press(&mut a, Char(' '));
    assert_eq!(a.settings.as_ref().unwrap().saving, Some("off"));
    assert!(a.settings.as_ref().unwrap().error.is_none());
    set_delegation(&mut a, "idle", Some("off"));
    set_delegation(&mut a, "idle", None);

    // The lost request may have applied. A later snapshot that shows the
    // switch off makes the next press ask for the other value.
    mark("drop");
    press(&mut a, Char(' '));
    set_delegation(&mut a, "idle", None);
    assert!(rows(&a, 120).contains("Not confirmed"));
    set_delegation(&mut a, "idle", Some("off"));
    let confirmed = rows(&a, 120);
    assert!(confirmed.contains("Delegation   Off") && !confirmed.contains("Not confirmed"));
    assert!(a.settings.as_ref().unwrap().error.is_none());
    press(&mut a, Char(' '));
    assert_eq!(a.settings.as_ref().unwrap().saving, Some("inherit"));

    mark("removed");
    let mut next = a.data.clone();
    next["subjects"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != "idle");
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.settings.is_none());
    press(&mut a, Char(' '));
    press(&mut a, Esc);

    mark("disabled");
    a.data["delegationAvailable"] = json!(false);
    a.data["subjects"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"spare","title":"Spare"}));
    select_subject(&mut a, "spare");
    // The removal changed the selection, so the first press only says so.
    press(&mut a, Char('c'));
    assert_eq!(a.info, "Subject changed. Select the item again.");
    assert!(a.overlay.is_empty());
    press(&mut a, Char('c'));
    let shown = rows(&a, 120);
    assert!(shown.contains("Delegation   Not configured"), "{shown}");
    assert!(shown.contains("No assignments are configured in delegation.yaml."));
    assert!(!shown.contains("Space toggle") && shown.contains("Esc close"));
    press(&mut a, Char(' '));
    press(&mut a, Enter);
    assert_eq!(a.settings.clone().unwrap().error, None);
    assert_eq!(a.settings.clone().unwrap().saving, None);
    press(&mut a, Char('q'));
    assert!(a.overlay.is_empty());
    // A switch that is off can still be turned back on.
    select_subject(&mut a, "quiet");
    press(&mut a, Char('c'));
    assert!(rows(&a, 120).contains("Space toggle"));
    press(&mut a, Char(' '));
    assert_eq!(a.settings.as_ref().unwrap().saving, Some("inherit"));
    press(&mut a, Esc);
    a.data["delegationAvailable"] = json!(true);

    // Turning delegation off while jobs run explains the takeover, both
    // in the overlay and after closing it.
    mark("in-flight");
    set_delegation(&mut a, "busy", None);
    select_subject(&mut a, "busy");
    press(&mut a, Char('c'));
    press(&mut a, Char(' '));
    assert_eq!(a.settings.as_ref().unwrap().saving, Some("off"));
    let flat = rows(&a, 160)
        .lines()
        .map(|l| l.trim_matches(|c| c == ' ' || c == '│'))
        .collect::<Vec<_>>()
        .join(" ");
    assert!(flat.contains(IN_FLIGHT), "{flat}");
    set_delegation(&mut a, "busy", Some("off"));
    press(&mut a, Esc);
    assert_eq!(a.info, IN_FLIGHT);
    mark("end");
}

#[test]
fn settings_wait_for_the_receipt_cursor_and_reconcile_later_writes() {
    if let Some(requests) =
        loopback("settings_wait_for_the_receipt_cursor_and_reconcile_later_writes")
    {
        assert_eq!(requests.len(), 3);
        assert!(
            requests
                .iter()
                .all(|(route, body)| route == "subjects/sequenced/configure"
                    && body["delegation"] == "off")
        );
        return;
    }
    for (initial, latest, off) in [(10, 12, true), (10, 13, false), (14, 14, false)] {
        let mut data = configurable();
        data["subjects"] = json!([{"id":"sequenced","title":"Switch"}]);
        data["throughSeq"] = json!(initial);
        let mut a = app(data);
        tree_focus(&mut a);
        select_subject(&mut a, "sequenced");
        press(&mut a, Char('c'));
        press(&mut a, Enter);
        if initial < 12 {
            // A snapshot already in flight can even show the desired value.
            let mut early = a.data.clone();
            early["throughSeq"] = json!(11);
            early["subjects"][0]["delegation"] = json!("off");
            a.update_snapshot(early);
            assert_eq!(a.settings.as_ref().unwrap().saving, Some("off"));
            press(&mut a, Enter);
            let mut next = a.data.clone();
            next["throughSeq"] = json!(latest);
            if !off {
                next["subjects"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("delegation");
            }
            a.update_snapshot(next);
        }
        let s = a.settings.as_ref().unwrap();
        assert!(s.saving.is_none() && a.settings_enabled(s));
        assert_eq!(a.settings_off(s), off);
        assert_eq!(s.error.is_some(), !off);
        assert_eq!(rows(&a, 120).contains("Delegation changed again"), !off);
    }
}

/// Three idle conversations. The list shows the last one first.
fn removable() -> Value {
    json!({
      "throughSeq":10,
      "features":{"subjects":["configure","delete"],"inbox":["ignore","restore"]},
      "mainstage":true,
      "subjects":[
        {"id":"last","title":"Last","cwd":"/work/last"},
        {"id":"next","title":"Next","cwd":"/work/next"},
        {"id":"parser","title":"Parser","cwd":"/work/parser"}],
      "runs":[]
    })
}

fn deletion_preview() -> Value {
    json!({
      "subjectId":"parser","title":"Parser","cwd":"/work/parser","waiting":3,
      "sessions":{"client":"claude","created":3,"adopted":1,"unsupported":1,"clients":[
        {"client":"claude","created":2,"adopted":1,"unsupported":0},
        {"client":"codex","created":1,"adopted":0,"unsupported":0},
        {"client":"agy","created":0,"adopted":0,"unsupported":1}]},
      "worktrees":[{"path":"/state/trees/one","branch":"aeolus/one"}],
      "stamp":"a".repeat(64)
    })
}

type Answer = Result<Value, crate::daemon::Failure>;
fn refused(message: &str) -> Answer {
    Err(crate::daemon::Failure::Rejected(message.into()))
}
fn lost() -> Answer {
    Err(crate::daemon::Failure::Transport("No response".into()))
}

/// The one call that waits for the main loop, answered as given.
fn answer(a: &mut App, result: Answer) -> (String, Option<Value>) {
    let (number, path, body) = a.take_deletion().expect("a waiting call");
    assert!(a.take_deletion().is_none(), "one call at a time");
    a.receive_deletion(number, result);
    (path, body)
}

/// Open the dialog of a conversation, show its preview and draw it.
fn review(a: &mut App, id: &str, preview: Value) {
    tree_focus(a);
    select_subject(a, id);
    press(a, Char('d'));
    assert_eq!(a.overlay, "Delete conversation");
    let (path, body) = answer(a, Ok(preview));
    assert_eq!((path, body), (format!("subjects/{id}/deletion"), None));
    rows(a, 120);
}

/// Let the time pass in which a Y counts as a repeated one.
fn rest(a: &mut App) {
    if let Some(d) = a.deletion.dialog.as_mut() {
        d.yes = d.yes.and_then(|t| t.checked_sub(Duration::from_secs(1)));
    }
}

fn without(a: &App, id: &str, seq: u64) -> Value {
    let mut next = a.data.clone();
    next["throughSeq"] = json!(seq);
    next["subjects"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != id);
    next
}

/// The dialog's text between its borders, one row each.
fn dialog(a: &App, width: u16) -> Vec<String> {
    panel_rows(a, width, "Delete conversation")
}

fn panel_rows(a: &App, width: u16, title: &str) -> Vec<String> {
    let rows = columns(a, width, width);
    let title = format!("╭ {title}");
    let mut rows = rows.iter().skip_while(|r| !r.contains(&title));
    let head = rows.next().expect("the dialog");
    let edge = head.split_once(&title).unwrap().0;
    let left = edge.chars().count() + 1;
    rows.map(|r| r.chars().skip(left).collect::<String>())
        .take_while(|r| !r.contains('╯'))
        .map(|r| r.split('│').next().unwrap().trim_end().to_owned())
        .collect()
}

#[test]
fn deletion_shows_what_goes_and_what_stays() {
    let mut a = app(removable());
    tree_focus(&mut a);
    select_subject(&mut a, "parser");
    assert!(bottom(&a, 160).contains("d delete"));
    press(&mut a, Char('d'));
    let loading = rows(&a, 120);
    assert!(loading.contains("/work/parser") && loading.contains("Loading…"));
    assert!(!loading.contains("Y delete"), "{loading}");
    answer(&mut a, Ok(deletion_preview()));
    assert_eq!(
        dialog(&a, 120),
        [
            " Parser",
            " /work/parser",
            "",
            " Will be deleted",
            " · Messages, runs and results",
            " · Waiting messages and questions · 3",
            " · Native sessions · Claude 2 · Codex 1",
            "",
            " Will stay",
            " · Project directory and Git history",
            " · Sessions opened outside Aeolus · Claude 1",
            " · Sessions that their client cannot delete · AGY 1",
            " · Worktrees with local work",
            "     /state/trees/one · aeolus/one",
            "",
            " a [ ] Also delete sessions opened outside Aeolus",
            " This cannot be undone."
        ]
    );
    assert!(rows(&a, 120).contains(" Y delete · Esc cancel "));
    press(&mut a, Char('a'));
    let shown = dialog(&a, 120);
    let at = |text: &str| {
        shown
            .iter()
            .position(|r| r.contains(text))
            .unwrap_or_else(|| panic!("{text}: {shown:#?}"))
    };
    assert!(at("Sessions opened outside Aeolus · Claude 1") < at("Will stay"));
    assert!(at("a [x] Also delete") > at("Will stay"));
    press(&mut a, Char('a'));
    assert!(!a.deletion.dialog.as_ref().unwrap().adopted);
    press(&mut a, Esc);

    // Nothing to offer, nothing to mention.
    let mut plain = deletion_preview();
    plain["waiting"] = json!(0);
    plain["worktrees"] = json!([]);
    plain["sessions"] =
        json!({"client":"claude","created":0,"adopted":0,"unsupported":0,"clients":[]});
    review(&mut a, "parser", plain);
    press(&mut a, Char('a'));
    assert!(!a.deletion.dialog.as_ref().unwrap().adopted);
    assert_eq!(
        dialog(&a, 80)[3..],
        [
            " Will be deleted",
            " · Messages, runs and results",
            "",
            " Will stay",
            " · Project directory and Git history",
            "",
            " This cannot be undone."
        ]
    );
}

#[test]
fn deletion_keeps_the_folder_of_a_general_conversation_with_files() {
    let kept = " · Its folder in General, unless it is empty";
    let mut data = removable();
    data["subjects"][2]["general"] = json!(true);
    let mut a = app(data);
    review(&mut a, "parser", deletion_preview());
    let shown = dialog(&a, 120);
    assert!(shown.iter().any(|r| r == kept), "{shown:#?}");
    assert!(!shown.iter().any(|r| r.contains("Git history")));
}

#[test]
fn deletion_needs_a_capital_y_and_every_other_key_sends_nothing() {
    let mut a = app(removable());
    review(&mut a, "parser", deletion_preview());
    for key in [
        Char('d'),
        Char('d'),
        Enter,
        Char('y'),
        Char(' '),
        Char('x'),
        Tab,
        Char('n'),
    ] {
        press(&mut a, key);
        assert_eq!(a.overlay, "Delete conversation", "{key:?}");
    }
    for kind in [KeyEventKind::Repeat, KeyEventKind::Release] {
        a.key(KeyEvent::new_with_kind(
            Char('Y'),
            KeyModifiers::SHIFT,
            kind,
        ));
    }
    a.key(KeyEvent::new(Char('Y'), KeyModifiers::ALT));
    ctrl(&mut a, 'Y');
    ctrl(&mut a, 'x');
    a.paste("Y");
    assert!(a.take_deletion().is_none());
    assert_eq!(a.deletion.dialog.as_ref().unwrap().step, Step::Ready);
    for key in [Char('N'), Esc, Char('q')] {
        press(&mut a, key);
        assert!(a.overlay.is_empty() && a.deletion.dialog.is_none());
        assert_eq!(a.focus, Focus::Tree);
        review(&mut a, "parser", deletion_preview());
    }
    a.key(KeyEvent::new(Char('Y'), KeyModifiers::SHIFT));
    let (_, path, body) = a.take_deletion().unwrap();
    let body = body.unwrap();
    assert_eq!(path, "subjects/parser/delete");
    assert!(uuid::Uuid::parse_str(body["requestId"].as_str().unwrap()).is_ok());
    assert_eq!(
        body,
        json!({"requestId":body["requestId"],"stamp":"a".repeat(64),"adopted":false})
    );
    // Once is enough, however long the key stays down.
    rest(&mut a);
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_none());
    let sending = rows(&a, 120);
    assert!(sending.contains("Deleting…") && !sending.contains("Y delete"));
}

#[test]
fn deletion_removes_the_row_with_its_views_and_guards_the_neighbour() {
    let mut a = app(removable());
    a.open("parser".into());
    press(&mut a, Char('p'));
    a.open("next".into());
    press(&mut a, Char('p'));
    a.open("last".into());
    press(&mut a, Esc);
    press(&mut a, Char('H'));
    assert_eq!(a.current(), "parser");
    press(&mut a, Char('i'));
    a.paste("unsent");
    press(&mut a, Esc);
    review(&mut a, "parser", deletion_preview());
    press(&mut a, Char('a'));
    press(&mut a, Char('Y'));
    let (_, body) = answer(&mut a, Ok(json!({"subjectId":"parser","throughSeq":12})));
    assert_eq!(body.unwrap()["adopted"], true);
    // The receipt can come first. A snapshot from before it has the row.
    let mut old = a.data.clone();
    old["throughSeq"] = json!(11);
    a.update_snapshot(old);
    assert_eq!(a.overlay, "Delete conversation");
    assert!(rows(&a, 120).contains("Deleting…"));
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_none());
    let next = without(&a, "parser", 12);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.deletion.dialog.is_none());
    assert_eq!(a.info, "Deleted · Parser");
    assert_eq!(a.current(), "main");
    assert_eq!(a.focus, Focus::Tree, "the user stays in the list");
    assert!(a.tabs.iter().all(|d| d.id != "parser"));
    assert_eq!(a.tabs.len(), 2);
    assert!(a.parked.contains_key("last") && !a.parked.contains_key("parser"));
    assert!(!rows(&a, 120).contains("Parser │"));
    // A second d never opens the row that moved up, however often it comes.
    for _ in 0..3 {
        press(&mut a, Char('d'));
        assert_eq!(a.info, "Subject changed. Select the item again.");
        assert!(a.overlay.is_empty() && a.take_deletion().is_none());
    }
    // A heading has nothing to delete.
    press(&mut a, Char('k'));
    press(&mut a, Char('d'));
    assert!(a.overlay.is_empty() && a.take_deletion().is_none());
    press(&mut a, Char('j'));
    press(&mut a, Char('d'));
    assert_eq!(a.overlay, "Delete conversation");
}

#[test]
fn deletion_explains_what_blocks_it_and_sends_nothing() {
    for (blocked, text) in [
        (
            "active",
            "Work is in progress. Close this and press x twice",
        ),
        ("uncertain", "Open the conversation and press Space r."),
        ("rotating", "A session rotation is pending."),
        (
            "busy",
            "A worktree operation or another deletion is in progress.",
        ),
        (
            "later",
            "A worktree operation or another deletion is in progress.",
        ),
    ] {
        let mut a = app(removable());
        let mut preview = deletion_preview();
        preview["blocked"] = json!(blocked);
        review(&mut a, "parser", preview);
        let shown = rows(&a, 160);
        let flat: Vec<_> = dialog(&a, 160)
            .iter()
            .map(|r| r.trim().to_owned())
            .collect();
        assert!(flat.join(" ").contains(text), "{shown}");
        assert!(shown.contains("r check again · Esc close"), "{shown}");
        assert!(
            !shown.contains("Y delete") && !shown.contains("[ ]"),
            "{shown}"
        );
        press(&mut a, Char('Y'));
        press(&mut a, Char('a'));
        assert!(a.take_deletion().is_none());
        // The work can end while the dialog is open.
        press(&mut a, Char('r'));
        answer(&mut a, Ok(deletion_preview()));
        assert!(rows(&a, 160).contains("Y delete"));
    }
}

#[test]
fn deletion_reloads_a_stale_preview_and_never_answers_it_with_the_same_y() {
    // The key repeats before the new state arrives, or only after it.
    for early in [true, false] {
        let mut a = app(removable());
        review(&mut a, "parser", deletion_preview());
        press(&mut a, Char('a'));
        press(&mut a, Char('Y'));
        let stale = "Error: The conversation changed. Nothing was deleted. Review it again.";
        let (_, first) = answer(&mut a, refused(stale));
        // Nothing goes out but the read of the new state.
        if early {
            press(&mut a, Char('Y'));
        }
        let mut next = deletion_preview();
        next["stamp"] = json!("b".repeat(64));
        next["waiting"] = json!(4);
        let (path, body) = answer(&mut a, Ok(next));
        assert_eq!((path.as_str(), body), ("subjects/parser/deletion", None));
        let shown = rows(&a, 120);
        assert!(shown.contains("The conversation changed. Nothing was deleted."));
        assert!(!shown.contains("Error:") && shown.contains("questions · 4"));
        assert!(shown.contains("[ ]"), "every choice starts again");
        // A held key is still answering the preview before.
        for _ in 0..5 {
            press(&mut a, Char('Y'));
            assert!(a.take_deletion().is_none());
        }
        rest(&mut a);
        press(&mut a, Char('Y'));
        let (_, _, second) = a.take_deletion().unwrap();
        let (first, second) = (first.unwrap(), second.unwrap());
        assert_eq!(second["stamp"], "b".repeat(64));
        assert_eq!(second["adopted"], false);
        assert_ne!(first["requestId"], second["requestId"]);
    }
}

#[test]
fn deletion_repeats_a_lost_request_under_its_own_identity() {
    let mut a = app(removable());
    review(&mut a, "parser", deletion_preview());
    press(&mut a, Char('Y'));
    let (_, first) = answer(&mut a, lost());
    let shown = rows(&a, 120);
    assert!(shown.contains("Not confirmed. Press Y to send the same request again."));
    // It survives the dialog.
    press(&mut a, Esc);
    review(&mut a, "parser", deletion_preview());
    press(&mut a, Char('Y'));
    let (_, second) = answer(&mut a, lost());
    assert_eq!(first, second);
    // Another choice is another request.
    rest(&mut a);
    press(&mut a, Char('a'));
    press(&mut a, Char('Y'));
    let (_, third) = answer(&mut a, lost());
    assert_ne!(first.unwrap()["requestId"], third.unwrap()["requestId"]);
    // The daemon was done, which the snapshot shows without a receipt.
    let next = without(&a, "parser", 12);
    a.update_snapshot(next);
    assert_eq!(a.info, "Deleted · Parser");
    assert!(a.overlay.is_empty());
}

#[test]
fn deletion_goes_on_behind_a_closed_dialog_and_ignores_late_answers() {
    let mut a = app(removable());
    review(&mut a, "parser", deletion_preview());
    press(&mut a, Char('Y'));
    let (number, _, _) = a.take_deletion().unwrap();
    press(&mut a, Esc);
    assert!(a.overlay.is_empty());
    // One deletion at a time.
    press(&mut a, Char('d'));
    assert_eq!(a.info, "Deleting…");
    assert!(a.take_deletion().is_none());
    a.receive_deletion(number, refused("Error: Work in another place"));
    assert_eq!(a.info, "Work in another place");
    assert!(a.take_deletion().is_none(), "no dialog, no new preview");

    // A slow preview of one conversation is no answer about another.
    press(&mut a, Char('d'));
    let (slow, _, _) = a.take_deletion().unwrap();
    press(&mut a, Esc);
    select_subject(&mut a, "next");
    press(&mut a, Char('d'));
    a.receive_deletion(slow, Ok(deletion_preview()));
    assert!(matches!(
        a.deletion.dialog.as_ref().unwrap().step,
        Step::Loading(_)
    ));
    let mut other = deletion_preview();
    other["title"] = json!("Next");
    answer(&mut a, Ok(other));
    // Another client was faster.
    let next = without(&a, "next", 12);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.deletion.dialog.is_none());
    assert_eq!(a.info, "Conversation removed from the subject list");
}

#[test]
fn deletion_is_refused_offline_for_the_console_and_by_an_older_daemon() {
    let mut data = removable();
    data["inbox"] = json!([{"id":"q","subject":"main","kind":"question"}]);
    let mut a = app(data);
    tree_focus(&mut a);
    select_subject(&mut a, "main");
    assert!(!bottom(&a, 160).contains("d delete"));
    press(&mut a, Char('d'));
    assert_eq!(a.info, "The console cannot be deleted.");
    select_subject(&mut a, "parser");
    a.online = false;
    press(&mut a, Char('d'));
    assert_eq!(a.info, "Offline. Nothing was deleted.");
    assert!(a.overlay.is_empty() && a.take_deletion().is_none());
    a.online = true;
    review(&mut a, "parser", deletion_preview());
    a.online = false;
    press(&mut a, Char('Y'));
    assert!(rows(&a, 120).contains("Offline. Nothing was deleted."));
    assert!(a.take_deletion().is_none());
    a.online = true;
    press(&mut a, Esc);
    // A failed read is no preview. Only r and closing remain.
    press(&mut a, Char('d'));
    answer(
        &mut a,
        refused("Error: This conversation is already deleted."),
    );
    let shown = rows(&a, 120);
    assert!(
        shown.contains(" This conversation is already deleted."),
        "{shown}"
    );
    assert!(shown.contains("r check again") && !shown.contains("Will be deleted"));
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_none());
    press(&mut a, Char('r'));
    answer(&mut a, Ok(json!({"ok":true})));
    assert!(rows(&a, 120).contains("Could not read what would be deleted."));
    press(&mut a, Esc);

    a.overlay = "Help".into();
    assert!(rows(&a, 160).contains("d delete conversation"));
    a.data["features"]["subjects"] = json!(["configure"]);
    assert!(!rows(&a, 160).contains("d delete conversation"));
    a.overlay.clear();
    assert!(!bottom(&a, 160).contains("d delete"));
    press(&mut a, Char('d'));
    assert_eq!(a.info, "Update the daemon to delete conversations.");
    assert!(a.overlay.is_empty() && a.take_deletion().is_none());
}

#[test]
fn deletion_needs_the_end_of_a_long_preview_on_the_screen() {
    let mut a = app(removable());
    let mut preview = deletion_preview();
    let tree = |i: usize| json!({"path":format!("/state/trees/{i}-{}", "x".repeat(60)),"branch":format!("aeolus/{i}")});
    preview["worktrees"] = (0..20).map(tree).collect();
    tree_focus(&mut a);
    select_subject(&mut a, "parser");
    press(&mut a, Char('d'));
    answer(&mut a, Ok(preview));
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_none());
    let shown = rows(&a, 80);
    assert!(
        shown.contains("Review the full prompt first · PgDn"),
        "{shown}"
    );
    assert!(shown.contains(" PgUp/PgDn ") && !shown.contains("This cannot be undone."));
    rest(&mut a);
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_none(), "one screen is not the end");
    for _ in 0..4 {
        press(&mut a, PageDown);
        rows(&a, 80);
    }
    assert!(rows(&a, 80).contains("This cannot be undone."));
    press(&mut a, Char('Y'));
    assert!(a.take_deletion().is_some());
    // Everything stays inside a narrow frame, in either language.
    crate::i18n::select(Some("zh-CN"));
    for width in [40, 48, 80] {
        let shown = rows(&a, width);
        assert!(shown.replace(' ', "").contains("删除会话"), "{shown}");
        assert!(
            shown.replace(' ', "").contains("正在删除…·Esc关闭"),
            "{shown}"
        );
    }
    crate::i18n::select(None);
}

#[test]
fn settings_are_hidden_without_the_daemon_offer() {
    let mut data = configurable();
    data["features"] = json!({"inbox":["ignore","restore"]});
    let mut a = app(data);
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    assert!(!bottom(&a, 160).contains("c settings"));
    press(&mut a, Char('c'));
    assert!(a.overlay.is_empty() && a.settings.is_none());
    a.overlay = "Help".into();
    assert!(!rows(&a, 160).contains("c conversation settings"));
    a.overlay.clear();
    // The label follows a stored switch even without the action. Nothing
    // says whether the others may delegate.
    assert_eq!(subject_row(&a, 160, "Quiet", 1).trim(), "No delegation");
    assert!(!rows(&a, 160).contains("Can delegate"));
    // An unrelated overlay never opens settings, and the console is no subject.
    a.data["features"] = json!({"subjects":["configure"]});
    a.data["inbox"] = json!([{"id":"q","subject":"main","kind":"question"}]);
    select_subject(&mut a, "main");
    assert!(!bottom(&a, 160).contains("c settings"));
    press(&mut a, Char('c'));
    assert!(a.settings.is_none());
}

const DAY: u64 = 24 * 60 * 60 * 1000;

/// Three listed conversations and three archived ones, oldest first as the
/// daemon sends them. The first was hidden before the archive existed.
fn archivable() -> Value {
    let now = crate::transcript::now_ms();
    let mut data = removable();
    data["features"]["subjects"] = json!(["configure", "delete", "archive", "restore"]);
    data["archived"] = json!([
        {"id":"hidden","title":"Hidden","cwd":"/work/hidden","at":now - 190 * DAY,"lastActivity":now - 200 * DAY},
        {"id":"old","title":"Old parser","cwd":"/work/old","at":now - 2 * DAY,"reason":"age",
         "lastActivity":now - 36 * DAY,"unread":2},
        {"id":"mine","title":"Mine","cwd":"/work/mine","at":now - DAY,"reason":"user",
         "lastActivity":now - 3 * DAY}]);
    data
}

/// The state after the daemon moved one conversation to the other list.
fn moved(a: &App, id: &str, seq: u64) -> Value {
    let mut next = a.data.clone();
    next["throughSeq"] = json!(seq);
    let (from, to) = if a.data["archived"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["id"] == id)
    {
        ("archived", "subjects")
    } else {
        ("subjects", "archived")
    };
    let rows = next[from].as_array_mut().unwrap();
    let at = rows.iter().position(|s| s["id"] == id).unwrap();
    let mut row = rows.remove(at);
    if to == "archived" {
        let now = crate::transcript::now_ms();
        row["at"] = json!(now);
        row["reason"] = json!("user");
        row["lastActivity"] = json!(now - 5 * DAY);
    }
    next[to].as_array_mut().unwrap().push(row);
    next
}

/// The one change that waits for the main loop, answered as given.
fn settle(a: &mut App, result: Answer) -> (String, Value) {
    let (number, path, body) = a.take_archive().expect("a waiting call");
    assert!(a.take_archive().is_none(), "one call for each press");
    a.receive_archive(number, result);
    (path, body.unwrap())
}

/// Select with the keys. They also accept a list that has changed.
fn move_to(a: &mut App, id: &str) {
    press(a, Char('k'));
    let at = a.tree().iter().position(|row| row == id).unwrap();
    while a.selected != at {
        press(a, Char(if a.selected < at { 'j' } else { 'k' }));
    }
}

fn unfold(a: &mut App) {
    tree_focus(a);
    move_to(a, "archived");
    press(a, Enter);
    assert!(a.archive.open);
}

#[test]
fn archived_conversations_are_a_folded_group_below_the_others() {
    let mut a = app(archivable());
    tree_focus(&mut a);
    assert_eq!(listed(&a), ["last", "next", "parser", "archived"]);
    let folded = rows(&a, 80);
    assert!(folded.contains(" ▸ Archived 3"), "{folded}");
    assert!(!folded.contains("Mine") && !folded.contains("/work/mine"));
    select_subject(&mut a, "archived");
    let hint = bottom(&a, 160);
    assert!(
        hint.contains("Enter fold/expand · m menu · / search · q close"),
        "{hint}"
    );
    // Nothing else acts on the heading.
    for key in ['a', 'd', 'c', 'n', 'x', 'i'] {
        press(&mut a, Char(key));
        assert!(a.overlay.is_empty() && a.take_archive().is_none(), "{key}");
        assert!(a.take_deletion().is_none() && a.focus == Focus::Tree);
    }
    for key in [Enter, Char('z')] {
        press(&mut a, key);
        assert_eq!(listed(&a)[3..], ["archived", "mine", "old", "hidden"]);
        assert_eq!(a.tree()[a.selected], "archived", "the heading is selected");
        press(&mut a, key);
        assert_eq!(listed(&a).len(), 4);
    }
    press(&mut a, Char('z'));
    let shown = columns(&a, 80, 34);
    let at = |text: &str| {
        shown
            .iter()
            .position(|r| r.contains(text))
            .unwrap_or_else(|| panic!("{text}\n{}", shown.join("\n")))
    };
    let heading = at("▾ Archived 3");
    assert_eq!(at("Mine"), heading + 1);
    assert!(shown[heading + 2].contains("3d · /work/mine"));
    assert_eq!(at("Old parser"), heading + 3);
    assert!(shown[heading + 4].contains("36d · 2 unread · "));
    assert_eq!(at("Hidden"), heading + 5);
    assert!(shown[heading + 6].contains("200d · /work/hidden"));
    // z folds the group from any of its rows and stays on the group.
    select_subject(&mut a, "hidden");
    let hint = bottom(&a, 160);
    assert!(
        hint.contains(
            "Enter details · a restore · z fold · m menu · / search · d delete · q close"
        ),
        "{hint}"
    );
    press(&mut a, Char('z'));
    assert_eq!(a.tree()[a.selected], "archived");
    // An open group stays open while the list is closed.
    press(&mut a, Char('z'));
    press(&mut a, Char('q'));
    assert_ne!(a.focus, Focus::Tree);
    tree_focus(&mut a);
    assert!(rows(&a, 80).contains("▾ Archived 3"));
    // Above the group z folds the project of the row.
    select_subject(&mut a, "next");
    press(&mut a, Char('z'));
    assert!(a.archive.open && a.focus == Focus::Tree);
    assert!(!a.tree().contains(&"next".into()));
    press(&mut a, Char('z'));
    // An empty archive has no group.
    let mut next = a.data.clone();
    next["throughSeq"] = json!(11);
    next["archived"] = json!([]);
    a.update_snapshot(next);
    assert_eq!(listed(&a), ["last", "next", "parser"]);
    assert!(!rows(&a, 80).contains("Archived"));
}

#[test]
fn an_older_daemon_shows_no_archive() {
    let mut data = archivable();
    // A daemon without the feature could still send the list one day.
    data["features"]["subjects"] = json!(["configure", "delete", "restore"]);
    let mut a = app(data);
    tree_focus(&mut a);
    assert_eq!(listed(&a), ["last", "next", "parser"]);
    select_subject(&mut a, "parser");
    let shown = rows(&a, 160);
    assert!(
        !shown.contains("Archived") && !shown.contains("a archive"),
        "{shown}"
    );
    press(&mut a, Char('a'));
    assert_eq!(a.info, "Update the daemon to archive conversations.");
    assert!(a.take_archive().is_none() && a.focus == Focus::Tree);
    a.overlay = "Help".into();
    let help = rows(&a, 120);
    assert!(
        help.contains("Subjects") && !help.contains("a archive"),
        "{help}"
    );
    let mut a = app(archivable());
    a.overlay = "Help".into();
    let help = rows(&a, 120);
    for text in ["a archive or restore", "z fold a group"] {
        assert!(help.contains(text), "{help}");
    }
}

#[test]
fn a_archives_at_once_and_a_restore_brings_the_draft_back() {
    use std::{fs, os::unix::fs::DirBuilderExt};
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let mut a = app(archivable());
    a.enable_drafts(&state);
    a.open("next".into());
    press(&mut a, Char('p'));
    a.open("parser".into());
    press(&mut a, Char('p'));
    press(&mut a, Char('i'));
    a.paste("unsent words");
    press(&mut a, Esc);
    tree_focus(&mut a);
    select_subject(&mut a, "parser");
    let hint = bottom(&a, 160);
    assert!(hint.contains("a archive · d delete"), "{hint}");
    press(&mut a, Char('a'));
    let (path, body) = settle(&mut a, Ok(json!({"subjectId":"parser","throughSeq":12})));
    assert_eq!(path, "subjects/parser/archive");
    assert!(uuid::Uuid::parse_str(body["requestId"].as_str().unwrap()).is_ok());
    assert_eq!(body.as_object().unwrap().len(), 1);
    // The row moves with the snapshot and not with the receipt.
    assert_eq!(listed(&a), ["last", "next", "parser", "archived"]);
    let next = moved(&a, "parser", 12);
    a.update_snapshot(next);
    assert_eq!(
        a.info,
        "Archived. To undo, press a in the Archived group · Parser"
    );
    let row = bottom(&a, 80);
    assert!(
        row.contains("Archived. To undo, press a in the Archived group"),
        "{row}"
    );
    assert_eq!(listed(&a), ["last", "next", "archived"]);
    assert!(a.overlay.is_empty());
    assert_eq!(a.focus, Focus::Tree, "the user stays in the list");
    assert_ne!(a.current(), "parser");
    assert!(a.tabs.iter().all(|d| d.id != "parser") && !a.parked.contains_key("parser"));
    let file = state.join("drafts/draft-parser.json");
    assert!(fs::read_to_string(&file).unwrap().contains("unsent words"));
    // The next a does not take the row that moved up.
    press(&mut a, Char('a'));
    assert_eq!(a.info, "Subject changed. Select the item again.");
    assert!(a.take_archive().is_none());

    unfold(&mut a);
    select_subject(&mut a, "parser");
    press(&mut a, Char('a'));
    let (path, second) = settle(&mut a, Ok(json!({"subjectId":"parser","throughSeq":14})));
    assert_eq!(path, "subjects/parser/restore");
    assert_ne!(second["requestId"], body["requestId"]);
    let next = moved(&a, "parser", 14);
    a.update_snapshot(next);
    assert_eq!(a.info, "Restored · Parser");
    assert!(a.archived_subject("parser").is_none() && a.tree().contains(&"parser".into()));
    a.open("parser".into());
    assert_eq!(a.editor().lines(), ["unsent words"]);
    fs::remove_dir_all(state).unwrap();
}

#[test]
fn a_held_or_repeated_a_never_takes_the_change_back() {
    let mut a = app(archivable());
    unfold(&mut a);
    select_subject(&mut a, "mine");
    for _ in 0..4 {
        press(&mut a, Char('a'));
    }
    settle(&mut a, Ok(json!({"subjectId":"mine","throughSeq":12})));
    // The restored row can stay under the selection. The key still repeats.
    let next = moved(&a, "mine", 12);
    a.update_snapshot(next);
    move_to(&mut a, "mine");
    press(&mut a, Char('a'));
    assert!(a.take_archive().is_none());
    let mut repeated = KeyEvent::new(Char('a'), KeyModifiers::NONE);
    repeated.kind = KeyEventKind::Repeat;
    a.key(repeated);
    a.key(KeyEvent::new(Char('a'), KeyModifiers::ALT));
    assert!(a.take_archive().is_none() && a.focus == Focus::Tree);
    // Let the time pass in which an a counts as a repeated one.
    let last = &mut a.archive.last.as_mut().unwrap().1;
    *last = last.checked_sub(Duration::from_secs(1)).unwrap();
    press(&mut a, Char('a'));
    let (path, _) = settle(&mut a, Ok(json!({"subjectId":"mine","throughSeq":13})));
    assert_eq!(path, "subjects/mine/archive");
    // The unfolded group shows the row, but the selection does not follow it.
    let next = moved(&a, "mine", 13);
    a.update_snapshot(next);
    assert!(a.tree().contains(&"mine".into()));
    assert_ne!(a.tree()[a.selected], "mine");
    a.archive.last = None;
    press(&mut a, Char('a'));
    assert_eq!(a.info, "Subject changed. Select the item again.");
    assert!(a.take_archive().is_none());
}

#[test]
fn a_refused_archive_is_explained_in_the_daemons_words() {
    let obstacle = "This conversation has an open question. Answer it before you archive it.";
    let mut a = app(archivable());
    a.data["inbox"] = json!([{"id":"n","subject":"main","kind":"unread"}]);
    tree_focus(&mut a);
    select_subject(&mut a, "main");
    press(&mut a, Char('a'));
    assert_eq!(a.info, "The console cannot be archived.");
    a.online = false;
    select_subject(&mut a, "parser");
    press(&mut a, Char('a'));
    assert_eq!(a.info, "Offline. Nothing was changed.");
    assert!(a.take_archive().is_none());
    a.online = true;
    select_subject(&mut a, "next");
    press(&mut a, Char('a'));
    settle(&mut a, refused(&format!("Error: {obstacle}")));
    let shown = panel_rows(&a, 80, "Not archived");
    assert_eq!(shown[..3], [" Next", " /work/next", ""]);
    assert_eq!(shown[3..].join("").trim(), obstacle);
    assert!(rows(&a, 80).contains(" Esc close "));
    assert!(!rows(&a, 80).contains("a restore"));
    // The panel is a message. Its keys change nothing.
    for key in ['a', 'd', 'Y'] {
        press(&mut a, Char(key));
        assert!(a.take_archive().is_none() && a.take_deletion().is_none());
        assert_eq!(a.overlay, "Archive");
    }
    press(&mut a, Esc);
    assert!(a.overlay.is_empty() && a.focus == Focus::Tree);
    // Someone who went on working gets it in the status line.
    select_subject(&mut a, "last");
    press(&mut a, Char('a'));
    press(&mut a, Char('q'));
    settle(&mut a, refused(&format!("Error: {obstacle}")));
    assert!(a.overlay.is_empty());
    assert_eq!(a.info, obstacle);
    // A lost answer says so. The snapshot decides what became of it.
    tree_focus(&mut a);
    select_subject(&mut a, "parser");
    press(&mut a, Char('a'));
    settle(&mut a, lost());
    let shown = panel_rows(&a, 80, "Not archived").join("\n");
    assert!(shown.contains("Not confirmed. Press a to try again. · No response"));
    let next = moved(&a, "parser", 12);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty());
    assert_eq!(a.info, "Archived · Parser");
}

#[test]
fn the_archive_panel_says_when_and_why() {
    let mut a = app(archivable());
    unfold(&mut a);
    for (id, title, facts, absent) in [
        (
            "old",
            "Old parser",
            vec![
                " · 36d ago",
                " Archived after 34 days without activity",
                " Unread results · 2",
            ],
            "Archived by you",
        ),
        (
            "mine",
            "Mine",
            vec![" · 3d ago", " Archived by you · "],
            "Archived after",
        ),
        // Nobody knows why or when this one was hidden.
        ("hidden", "Hidden", vec![" · 200d ago"], "Archived "),
    ] {
        select_subject(&mut a, id);
        press(&mut a, Enter);
        assert_eq!(a.overlay, "Archive");
        let shown = panel_rows(&a, 80, "Archived conversation");
        let cwd = a.archived_subject(id).unwrap()["cwd"].as_str().unwrap();
        assert_eq!(
            shown[..3],
            [format!(" {title}"), format!(" {cwd}"), "".into()]
        );
        assert!(shown[3].starts_with(" Last activity · 20"), "{shown:?}");
        let text = shown.join("\n");
        for fact in facts {
            assert!(text.contains(fact), "{fact}\n{text}");
        }
        assert!(!text.contains(absent), "{text}");
        assert!(text.contains(" Its messages are kept. Restore the conversation to read them."));
        assert!(rows(&a, 80).contains(" a restore and open · d delete · Esc close "));
        press(&mut a, Esc);
        assert!(a.overlay.is_empty() && a.tree()[a.selected] == id);
    }
    // Chinese and a narrow frame with a long title and path.
    let mut next = a.data.clone();
    next["throughSeq"] = json!(11);
    next["language"] = json!("zh-CN");
    next["archived"][1]["title"] = json!("长标题".repeat(20));
    next["archived"][1]["cwd"] = json!(format!("/work/{}", "deep/".repeat(30)));
    a.update_snapshot(next);
    select_subject(&mut a, "old");
    press(&mut a, Enter);
    let shown = screen(&a, 50);
    crate::i18n::select(None);
    for text in [
        "已归档的会话",
        "34天没有活动",
        "未读结果·2",
        "a恢复并打开",
        "Esc关闭",
    ] {
        assert!(shown.contains(text), "{text}\n{shown}");
    }
}

#[test]
fn the_archive_panel_restores_and_opens() {
    let mut a = app(archivable());
    unfold(&mut a);
    select_subject(&mut a, "old");
    press(&mut a, Enter);
    a.online = false;
    press(&mut a, Char('a'));
    assert!(rows(&a, 80).contains("Offline. Nothing was changed."));
    assert!(a.take_archive().is_none());
    a.online = true;
    // A refusal keeps the panel and its keys.
    press(&mut a, Char('a'));
    settle(
        &mut a,
        refused("Error: Conversation deletion is in progress."),
    );
    let shown = rows(&a, 80);
    assert!(shown.contains("Conversation deletion is in progress."));
    assert!(shown.contains("╭ Archived conversation") && shown.contains("a restore and open"));
    press(&mut a, Char('a'));
    let shown = rows(&a, 80);
    assert!(shown.contains(" Restoring… · Esc close "), "{shown}");
    assert!(!shown.contains("deletion is in progress"));
    press(&mut a, Char('a'));
    let (path, _) = settle(&mut a, Ok(json!({"subjectId":"old","throughSeq":12})));
    assert_eq!(path, "subjects/old/restore");
    assert_eq!(a.overlay, "Archive", "it opens with the snapshot");
    let next = moved(&a, "old", 12);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.archive.dialog.is_none());
    assert_eq!(a.current(), "old");
    assert_eq!(a.info, "Restored · Old parser");
}

#[test]
fn the_archive_panel_follows_other_clients() {
    // Restored elsewhere: the list is there again and nothing opens.
    let mut a = app(archivable());
    unfold(&mut a);
    select_subject(&mut a, "old");
    press(&mut a, Enter);
    let next = moved(&a, "old", 12);
    a.update_snapshot(next);
    assert!(a.overlay.is_empty() && a.focus == Focus::Tree);
    assert_eq!(
        (a.info.as_str(), a.current()),
        ("Restored · Old parser", "main")
    );
    // Deleted elsewhere.
    select_subject(&mut a, "mine");
    press(&mut a, Enter);
    let mut next = a.data.clone();
    next["throughSeq"] = json!(13);
    next["archived"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != "mine");
    a.update_snapshot(next);
    assert!(a.overlay.is_empty());
    assert_eq!(a.info, "This conversation is deleted.");
    // A closed panel does not open the conversation it restores.
    select_subject(&mut a, "hidden");
    press(&mut a, Enter);
    press(&mut a, Char('a'));
    press(&mut a, Esc);
    settle(&mut a, Ok(json!({"subjectId":"hidden","throughSeq":14})));
    let next = moved(&a, "hidden", 14);
    a.update_snapshot(next);
    assert_eq!(
        (a.info.as_str(), a.current()),
        ("Restored · Hidden", "main")
    );
}

#[test]
fn a_conversation_archived_elsewhere_closes_and_keeps_its_draft() {
    use std::{fs, os::unix::fs::DirBuilderExt};
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    for pinned in [false, true] {
        let mut a = app(archivable());
        a.enable_drafts(&state);
        a.open("next".into());
        if pinned {
            press(&mut a, Char('p'));
        }
        press(&mut a, Char('i'));
        let text = if pinned { " again" } else { "typed here" };
        a.paste(text);
        assert!(a.inserting());
        let next = moved(&a, "next", 12);
        a.update_snapshot(next);
        assert_eq!(a.current(), "main");
        assert!(!a.inserting() && a.tabs.iter().all(|d| d.id != "next"));
        assert_eq!(a.info, "This conversation is archived. Its draft is kept.");
        let next = moved(&a, "next", 13);
        a.update_snapshot(next);
        a.open("next".into());
        let kept = if pinned {
            "typed here again"
        } else {
            "typed here"
        };
        assert_eq!(a.editor().lines(), [kept]);
    }
    fs::remove_dir_all(state).unwrap();
}

#[test]
fn an_archived_conversation_is_deleted_in_the_same_dialog() {
    let mut a = app(archivable());
    unfold(&mut a);
    let mut preview = deletion_preview();
    preview["subjectId"] = json!("old");
    preview["title"] = json!("Old parser");
    for from_panel in [true, false] {
        select_subject(&mut a, "old");
        if from_panel {
            press(&mut a, Enter);
        }
        press(&mut a, Char('d'));
        assert_eq!(a.overlay, "Delete conversation");
        assert!(a.archive.dialog.is_none());
        let (path, _) = answer(&mut a, Ok(preview.clone()));
        assert_eq!(path, "subjects/old/deletion");
        let shown = rows(&a, 120);
        assert!(shown.contains(" Old parser") && shown.contains(" Y delete · Esc cancel "));
        if from_panel {
            press(&mut a, Esc);
            assert!(a.overlay.is_empty() && a.take_deletion().is_none());
        }
    }
    press(&mut a, Char('Y'));
    let (path, _) = answer(&mut a, Ok(json!({"subjectId":"old","throughSeq":12})));
    assert_eq!(path, "subjects/old/delete");
    let mut next = a.data.clone();
    next["throughSeq"] = json!(12);
    next["archived"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != "old");
    a.update_snapshot(next);
    assert_eq!(a.info, "Deleted · Old parser");
    assert_eq!(listed(&a)[3..], ["archived", "mine", "hidden"]);
    // Restored elsewhere while its deletion is on the screen: still the same one.
    move_to(&mut a, "mine");
    press(&mut a, Char('d'));
    let next = moved(&a, "mine", 13);
    a.update_snapshot(next);
    assert_eq!(a.overlay, "Delete conversation");
}

#[test]
fn the_archive_questions_keep_names_and_mark_only_the_deletion() {
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../tests/fixtures/archive.json")).unwrap();
    let case = |name: &str| cases.iter().find(|c| c["name"] == name).unwrap();
    let text = |v: &Value| {
        v.as_array()
            .unwrap()
            .iter()
            .map(|l| l.as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n")
    };
    for (name, kind) in [
        ("one match", "question"),
        ("the old one goes", "confirmation"),
    ] {
        let case = case(name);
        let mut form = json!({"choices": case["choices"]});
        if kind == "confirmation" {
            form = Value::Null;
        }
        for (language, body, choices, footer) in [
            (
                "en",
                "text",
                "choices",
                if kind == "question" {
                    "Enter send"
                } else {
                    "Y approve"
                },
            ),
            (
                "zh-CN",
                "zh",
                "zhChoices",
                if kind == "question" { "Enter" } else { "Y" },
            ),
        ] {
            let mut a = app(json!({}));
            a.update_snapshot(json!({
                "language": language,
                "exchanges":[{"id":"one","text":"Go on","status":"done"}],
                "entries":[{"subject":"main","run":"one","role":"Console","id":"item","text":text(&case["text"])}],
                "inbox":[{"id":"item","subject":"main","kind":kind,"questionId":"q","source":"one",
                          "text":text(&case["text"]),"form":form}]
            }));
            // The transcript, the list of messages and the dialog agree.
            let first = case[body][0].as_str().unwrap().replace(' ', "");
            let short: String = first.chars().take(12).collect();
            let shown = screen(&a, 120);
            assert!(shown.contains(&short), "{shown}");
            // The title and the directory keep their own lines there too.
            for line in &case[body].as_array().unwrap()[1..3] {
                let line = line.as_str().unwrap().replace(' ', "");
                assert!(shown.contains(&format!("│{line}│")), "{line}\n{shown}");
            }
            press(&mut a, Char(' '));
            press(&mut a, Char('n'));
            assert!(screen(&a, 120).contains(&short));
            press(&mut a, Enter);
            assert!(a.prompt.is_some());
            let shown = screen(&a, 80);
            for line in case[body].as_array().unwrap().iter().take(4) {
                let line = line.as_str().unwrap().replace(' ', "");
                let start: String = line.chars().take(20).collect();
                assert!(shown.contains(&start), "{start}\n{shown}");
            }
            for choice in case[choices].as_array().into_iter().flatten() {
                assert!(shown.contains(&choice.as_str().unwrap().replace(' ', "")));
            }
            let mut t = Terminal::new(TestBackend::new(80, 40)).unwrap();
            t.draw(|f| view::render(f, &a)).unwrap();
            let buffer = t.backend().buffer();
            let red = (0..40)
                .flat_map(|y| (0..80).map(move |x| (x, y)))
                .filter(|p| buffer[*p].fg == crate::theme::DANGER)
                .map(|p| buffer[p].symbol())
                .collect::<String>();
            assert_eq!(red.contains(footer), kind == "confirmation", "{red}");
            crate::i18n::select(None);
        }
    }
}

#[test]
fn the_transcript_speaks_the_users_language_about_the_archive() {
    let line = "3 conversations archived after 30 days without activity";
    let pressed = "Continue the old conversation";
    let (chinese, answer) = ("3个会话在30天没有活动后已归档", "继续原来的会话");
    // The user says the same in a project and wrote the second one here.
    let said = "Continue the old conversation, please";
    for timeline in [true, false] {
        for language in ["en", "zh-CN"] {
            let mut a = app(json!({}));
            let mut state = json!({
                "throughSeq": 1,
                "language": language,
                "subjects": [{"id":"s","title":"Parser","cwd":"/work/parser"}],
                "exchanges": [
                    {"id":"one","text":pressed,"status":"done"},
                    {"id":"two","text":said,"status":"done"}
                ],
                "entries": [
                    {"subject":"main","run":"one","role":"Console","id":"a","text":line},
                    {"subject":"main","run":"two","role":"Console","id":"b","text":line},
                    {"subject":"s","role":"You","id":"c","text":pressed}
                ]
            });
            if timeline {
                state["timeline"] =
                    json!([{"exchange":0,"entries":[0]},{"exchange":1,"entries":[1]}]);
                // The second turn shows its one-line form.
                a.console_folds.insert("exchange:two".into());
            }
            a.update_snapshot(state);
            let shown = screen(&a, 120);
            let count = |text: &str| shown.matches(&text.replace(' ', "")).count();
            let zh = language == "zh-CN";
            assert_eq!(count(chinese), if zh { 2 } else { 0 }, "{shown}");
            assert_eq!(count(line), if zh { 0 } else { 2 }, "{shown}");
            assert_eq!(count(answer), usize::from(zh), "{shown}");
            assert_eq!(count(said), 1, "{shown}");
            assert_eq!(shown.contains("▸"), timeline, "{shown}");
            a.open("s".into());
            assert!(screen(&a, 120).contains(&pressed.replace(' ', "")));
            crate::i18n::select(None);
        }
    }
}

#[test]
fn settings_explain_jobs_in_flight_and_tag_the_subject() {
    let mut a = app(configurable());
    tree_focus(&mut a);
    for (id, effect) in [
        (
            "idle",
            "The architect may delegate according to delegation.yaml.",
        ),
        (
            "quiet",
            "Aeolus jobs are off. Native subagents may still run.",
        ),
        ("busy", IN_FLIGHT),
        ("child", IN_FLIGHT),
    ] {
        select_subject(&mut a, id);
        press(&mut a, Char('c'));
        // The effect line wraps inside the overlay; compare without breaks.
        let flat = rows(&a, 160)
            .lines()
            .map(|l| l.trim_matches(|c| c == ' ' || c == '│'))
            .collect::<Vec<_>>()
            .join(" ");
        assert!(flat.contains(effect), "{id}: {flat}");
        press(&mut a, Esc);
        assert!(a.info.is_empty(), "nothing changed, nothing to explain");
    }
    // The label stands at the end of the second line, in every state.
    for (width, inner) in [(160, 30), (60, 32)] {
        for (title, text, label) in [
            ("Plain", "", "Can delegate"),
            ("Quiet", "", "No delegation"),
            ("Busy", " Delegating", "Finishing jobs"),
            ("Child jobs", " Running", "Finishing jobs"),
        ] {
            let row = subject_row(&a, width, title, 1);
            assert!(row.starts_with(text) && row.ends_with(label), "{row}");
            assert_eq!(row.chars().count(), inner, "{row}");
        }
    }
    set_delegation(&mut a, "quiet", None);
    assert_eq!(subject_row(&a, 160, "Quiet", 1).trim(), "Can delegate");
    set_delegation(&mut a, "quiet", Some("off"));
    // Without assignments there is nothing to say about any of them.
    let mut none = app(configurable());
    none.data["delegationAvailable"] = json!(false);
    tree_focus(&mut none);
    let shown = rows(&none, 160);
    for label in ["Can delegate", "No delegation", "Finishing jobs"] {
        assert!(!shown.contains(label), "{shown}");
    }
    // A real run state still has the full row.
    let mut next = a.data.clone();
    next["runs"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"w","subject":"quiet","status":"waiting_quota","attempt":"w1"}));
    a.update_snapshot(next);
    let row = subject_row(&a, 160, "Quiet", 1);
    assert_eq!(row, "   Waiting for … No delegation");

    // Translated labels are measured in cells.
    crate::i18n::select(Some("zh-CN"));
    let zh = subject_row(&a, 160, "Busy", 1).replace(' ', "");
    select_subject(&mut a, "busy");
    press(&mut a, Char('c'));
    let overlay = rows(&a, 160).replace(' ', "");
    crate::i18n::select(None);
    assert_eq!(zh, "委派中委派收尾中");
    assert!(overlay.contains("委派关闭"), "{overlay}");
    assert!(overlay.contains("Space切换·Esc关闭"), "{overlay}");
}

fn creating(a: &App) -> Option<Value> {
    a.tabs[0]
        .recipient
        .as_ref()
        .filter(|(path, _)| path == "projects/create")
        .map(|(_, body)| body.clone())
}

#[test]
fn new_here_creates_in_the_selected_directory_without_console_routing() {
    if let Some(requests) =
        loopback("new_here_creates_in_the_selected_directory_without_console_routing")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/keys",
                "mark/create",
                "projects/create",
                "mark/reject",
                "projects/create",
                "projects/create",
                "mark/drop",
                "projects/create",
                "projects/create",
                "mark/escape",
                "mainstage/send",
                "mark/end"
            ]
        );
        let bodies: Vec<_> = requests
            .iter()
            .filter(|(r, _)| r == "projects/create")
            .map(|(_, b)| b.clone())
            .collect();
        for body in &bodies {
            let mut keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
            keys.sort();
            assert_eq!(keys, ["cwd", "requestId", "text"], "{body}");
            assert_eq!(body["cwd"], "/work/plain");
        }
        assert_eq!(bodies[0]["text"], "Start the docs");
        assert_ne!(bodies[0]["requestId"], bodies[1]["requestId"]);
        // A rejected or lost request is retried with the same identity.
        assert_eq!(bodies[1], bodies[2]);
        assert_eq!(bodies[3], bodies[4]);
        assert_ne!(bodies[2]["requestId"], bodies[3]["requestId"]);
        let console = &requests[10].1;
        assert!(console.get("cwd").is_none(), "{console}");
        assert_eq!(console["text"], "route me");
        return;
    }
    let mut data = configurable();
    // An older daemon allowed direct creation without a console model.
    data["mainstage"] = json!(false);
    let mut a = app(data);
    tree_focus(&mut a);
    select_subject(&mut a, "busy");
    assert!(!bottom(&a, 160).contains("n new here"), "no directory");
    press(&mut a, Char('n'));
    assert_eq!(a.focus, Focus::Tree);
    assert!(a.tabs[0].recipient.is_none());

    select_subject(&mut a, "idle");
    let row = bottom(&a, 160);
    let hints = "Enter open · m menu · / search · c settings · n new here · N new elsewhere · q close · Space menu";
    assert!(row.trim_end().ends_with(hints), "{row}");
    // A console draft with text or another recipient stays untouched.
    a.tabs[0].text.insert_str("keep");
    press(&mut a, Char('n'));
    assert_eq!(
        a.info,
        "Console draft is not empty. Send or clear it first."
    );
    assert_eq!(a.tabs[0].text.lines(), ["keep"]);
    assert!(a.tabs[0].recipient.is_none() && a.focus == Focus::Tree);
    a.tabs[0].text = Default::default();
    let answer = ("inbox/q/answer".to_owned(), json!({"questionId":"q"}));
    a.tabs[0].recipient = Some(answer.clone());
    press(&mut a, Char('n'));
    assert_eq!(a.tabs[0].recipient, Some(answer));
    assert!(a.info.starts_with("Console draft is not empty"));
    a.tabs[0].recipient = None;

    press(&mut a, Char('n'));
    assert_eq!(a.current(), "main");
    assert!(a.inserting());
    assert_eq!(creating(&a), Some(json!({"cwd":"/work/plain"})));
    assert!(rows(&a, 120).contains("New conversation in /work/plain"));
    a.paste("Start the docs");
    assert_eq!(creating(&a), Some(json!({"cwd":"/work/plain"})));

    // Send modes never reinterpret the explicit recipient.
    mark("keys");
    ctrl(&mut a, 'x');
    ctrl(&mut a, 'e');
    assert_eq!(a.editor().lines(), ["Start the docs"]);
    assert!(a.request_mode(Some(crate::shell::SendMode::Queue)).is_err());
    assert_eq!(creating(&a), Some(json!({"cwd":"/work/plain"})));

    mark("create");
    press(&mut a, Enter);
    assert_eq!(a.current(), "made", "{}", a.info);
    assert_eq!(a.tabs[0].text.lines(), [""]);
    assert!(a.tabs[0].recipient.is_none());

    mark("reject");
    press(&mut a, Esc);
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("Second try");
    press(&mut a, Enter);
    assert_eq!(a.info, "Delegation cannot change now");
    assert_eq!(a.current(), "main");
    assert_eq!(a.editor().lines(), ["Second try"]);
    assert!(creating(&a).is_some());
    press(&mut a, Enter);
    assert_eq!(a.current(), "made");

    mark("drop");
    press(&mut a, Esc);
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("Third try");
    press(&mut a, Enter);
    assert_eq!(a.current(), "main");
    assert_eq!(a.editor().lines(), ["Third try"]);
    assert!(creating(&a).is_some());
    press(&mut a, Enter);
    assert_eq!(a.current(), "made");

    // Esc on the empty draft clears the recipient. The next Enter is an
    // ordinary console request without a directory.
    mark("escape");
    press(&mut a, Esc);
    a.data["mainstage"] = json!(true);
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    assert!(creating(&a).is_some());
    // Emptying the text by editing keeps the explicit recipient.
    a.paste("x");
    press(&mut a, Backspace);
    assert!(creating(&a).is_some());
    press(&mut a, Esc);
    assert!(a.tabs[0].recipient.is_none());
    assert!(!rows(&a, 120).contains("New conversation in"));
    press(&mut a, Char('i'));
    a.paste("route me");
    press(&mut a, Enter);
    assert_eq!(a.current(), "main");
    mark("end");
}

#[test]
fn missing_console_preserves_direct_drafts_and_explicit_recipients() {
    let mut data = configurable();
    data["mainstage"] = json!(false);
    data["features"]["environment"] = json!(["checks", "requiresConsole"]);
    let mut a = app(data);
    assert!(rows(&a, 128).contains("aeolus setup console"));
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("new turn");
    press(&mut a, Enter);
    assert!(a.info.contains("aeolus setup console"), "{}", a.info);
    assert!(creating(&a).is_some());
    assert_eq!(a.editor().lines(), ["new turn"]);
    let mut b = app(a.data.clone());
    tree_focus(&mut b);
    select_subject(&mut b, "idle");
    press(&mut b, Enter);
    press(&mut b, Char('i'));
    b.paste("follow up");
    press(&mut b, Enter);
    assert!(b.info.contains("aeolus setup console"), "{}", b.info);
    assert_eq!(b.editor().lines(), ["follow up"]);
}

#[test]
fn new_here_ignores_older_snapshots_but_honors_removal_and_reconnect() {
    if let Some(requests) =
        loopback("new_here_ignores_older_snapshots_but_honors_removal_and_reconnect")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "projects/create",
                "projects/create",
                "projects/create",
                "snapshot"
            ]
        );
        return;
    }
    let mut before = configurable();
    before["throughSeq"] = json!(10);
    let mut a = app(before.clone());
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("Create");
    press(&mut a, Enter);
    assert_eq!(a.current(), "made");
    press(&mut a, Char('i'));
    a.paste("keep this follow-up");
    before["throughSeq"] = json!(11);
    a.update_snapshot(before.clone());
    assert_eq!(a.current(), "made");
    assert!(a.inserting());
    assert_eq!(a.editor().lines(), ["keep this follow-up"]);
    let mut created = before.clone();
    created["throughSeq"] = json!(12);
    created["subjects"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"made","title":"New"}));
    a.update_snapshot(created);
    a.update_snapshot(before.clone());
    assert_eq!(a.title(a.current()), "New");
    assert_eq!(a.editor().lines(), ["keep this follow-up"]);
    let mut removed = before.clone();
    removed["throughSeq"] = json!(13);
    a.update_snapshot(removed);
    assert_eq!(a.current(), "main");
    assert!(a.info.contains("Conversation removed"));
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("Replay");
    press(&mut a, Enter);
    assert_eq!(a.current(), "main", "an old receipt cannot undo removal");

    a.disconnected();
    a.online = true;
    a.update_snapshot(before.clone());
    assert_eq!(a.data["throughSeq"], 11);
    // A legacy receipt uses a single read, with the same ordering guarantee.
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.paste("Legacy");
    press(&mut a, Enter);
    a.update_snapshot(before);
    assert_eq!(a.current(), "made");
    assert_eq!(a.title(a.current()), "New");
}

#[test]
fn new_here_is_hidden_without_the_offer_and_titles_fit_in_cells() {
    let mut data = configurable();
    data.as_object_mut().unwrap().remove("profiles");
    let mut a = app(data);
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    assert!(!bottom(&a, 160).contains("n new here"));
    press(&mut a, Char('n'));
    assert!(a.tabs[0].recipient.is_none() && a.focus == Focus::Tree);
    a.overlay = "Help".into();
    let help = rows(&a, 160);
    assert!(
        help.contains("Subjects   m menu   c conversation settings"),
        "{help}"
    );
    assert!(!help.contains("new conversation in the same directory"));
    a.overlay.clear();

    // A long directory keeps its tail in the editor title.
    a.data["profiles"] = json!([]);
    let long = "/work/a-very-long-parent-directory/with-several-levels/project-name";
    a.data["subjects"][3]["cwd"] = json!(long);
    press(&mut a, Char('n'));
    let title = |a: &App, width| {
        columns(a, width, width)
            .into_iter()
            .find(|r| {
                r.contains("New conversation in") || r.replace(' ', "").contains("新建会话于")
            })
            .unwrap()
    };
    let wide = title(&a, 120);
    assert!(
        wide.contains(&format!("New conversation in {long}")),
        "{wide}"
    );
    let narrow = title(&a, 60);
    assert!(narrow.contains("New conversation in …"), "{narrow}");
    assert!(narrow.ends_with("project-name ╮"), "{narrow}");
    crate::i18n::select(Some("zh-CN"));
    let zh = title(&a, 60);
    crate::i18n::select(None);
    // The label is measured in cells; the shortened path still fills the row.
    let zh = zh.replace(' ', "");
    assert!(
        zh.contains("新建会话于…t-directory/") && zh.ends_with("project-name╮"),
        "{zh}"
    );
}

#[test]
fn a_restored_new_conversation_draft_still_creates_in_its_directory() {
    use std::os::unix::fs::DirBuilderExt;
    let state = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&state)
        .unwrap();
    let mut a = App {
        data: configurable(),
        online: true,
        ..Default::default()
    };
    a.enable_drafts(&state);
    a.open("main".into());
    tree_focus(&mut a);
    select_subject(&mut a, "idle");
    press(&mut a, Char('n'));
    a.key(KeyEvent::new(Enter, KeyModifiers::ALT));
    press(&mut a, Esc);
    let mut blank = App {
        data: configurable(),
        online: true,
        ..Default::default()
    };
    blank.enable_drafts(&state);
    blank.open("main".into());
    assert_eq!(blank.editor().lines(), ["", ""]);
    assert_eq!(creating(&blank), Some(json!({"cwd":"/work/plain"})));
    tree_focus(&mut blank);
    select_subject(&mut blank, "quiet");
    press(&mut blank, Char('n'));
    assert!(blank.info.starts_with("Console draft is not empty"));
    assert_eq!(creating(&blank), Some(json!({"cwd":"/work/plain"})));
    press(&mut a, Char('i'));
    press(&mut a, Backspace);
    a.paste("Survive a restart");
    let doc: Value =
        serde_json::from_slice(&std::fs::read(state.join("drafts/draft-main.json")).unwrap())
            .unwrap();
    assert_eq!(
        doc["recipient"],
        json!(["projects/create", {"cwd":"/work/plain"}])
    );

    let mut restored = App {
        data: configurable(),
        online: true,
        ..Default::default()
    };
    restored.enable_drafts(&state);
    restored.open("main".into());
    assert_eq!(restored.editor().lines(), ["Survive a restart"]);
    assert!(rows(&restored, 120).contains("New conversation in /work/plain"));
    let (path, body) = restored.request().unwrap();
    assert_eq!(path, "projects/create");
    assert_eq!(
        body,
        json!({"cwd":"/work/plain","text":"Survive a restart","requestId":body["requestId"]})
    );
    std::fs::remove_dir_all(state).unwrap();
}

fn timeline_app() -> App {
    let mut a = app(json!({
        "subjects":[
            {"id":"s","title":"Direct","adapter":"claude","cwd":"/project","workspacePeers":1},
            {"id":"t","title":"Routed","adapter":"codex","cwd":"/project","workspacePeers":1}
        ],
        "exchanges":[{"id":"x","text":"New request","subject":"t","run":"new","kind":"dispatch","status":"done"}],
        "entries":[
            {"id":"u","subject":"s","run":"old","role":"You","text":"Original request"},
            {"id":"p","subject":"main","run":"x","role":"You","text":"New request"},
            {"id":"v","subject":"t","run":"new","role":"You","text":"Compiled request"},
            {"id":"c","subject":"main","run":"x","role":"Console","text":"Dispatched · Routed"},
            {"id":"a","subject":"s","run":"old","role":"Architect","architect":"claude","text":format!("Late reply {} End of report", "payload ".repeat(24))},
        ],
        "runs":[
            {"id":"old","subject":"s","architect":"claude","status":"delegated"},
            {"id":"child","subject":"s","parent":"old","executor":"sample","status":"running"},
            {"id":"new","subject":"t","architect":"codex","status":"queued","blockedBy":[]},
            {"id":"orphan","subject":"t","architect":"codex","status":"running"}
        ],
        "timeline":[{"target":0,"entries":[0,4],"run":0},{"exchange":0,"target":2,"entries":[3],"run":2}],
        "inbox":[{"id":"a","source":"old","subject":"s","kind":"unread"}]
    }));
    a.focus = Focus::Read;
    a.revision = 1;
    a
}

#[test]
fn background_commands_survive_folding_but_never_appear_as_children_or_finished_work() {
    use crate::transcript::{architect_progress, state};
    let mut a = timeline_app();
    let r = &mut a.data["runs"][0];
    r["status"] = json!("running");
    r["attempt"] = json!("a1");
    r["inputClosed"] = json!(true);
    r["activity"] = json!({"backgroundCommands": 2});
    let run = r.clone();
    assert_eq!(state(&run), "Background work");
    let check = |a: &App, width| {
        let view = screen(a, width);
        assert_eq!(view.matches("Backgroundcommands2").count(), 1, "{view}");
        assert!(!view.contains("Subagents"));
    };
    check(&a, 150);
    keys(&mut a, "ggz");
    check(&a, 150);
    a.open("s".into());
    check(&a, 48);
    press(&mut a, Char('p'));
    check(&a, 150);
    for (field, value) in [
        ("cancel", json!(true)),
        ("ended", json!(12)),
        ("attempt", json!("")),
        ("parent", json!("owner")),
        ("status", json!("completed")),
        ("activity", json!({"backgroundCommands":2,"gap":true})),
        ("activity", json!({"backgroundCommands":0})),
        ("activity", json!({"backgroundCommands":17})),
        ("activity", json!({"backgroundCommands":"2"})),
    ] {
        let mut other = run.clone();
        other[field] = value;
        let mut lines = Vec::new();
        architect_progress(&mut lines, &other, 20, 100);
        assert_ne!(state(&other), "Background work");
        assert!(
            !lines
                .iter()
                .any(|line| line.to_string().contains("Background commands"))
        );
    }
}

#[test]
fn architect_updates_stay_with_a_live_review_across_folds_preview_and_pin() {
    let now = crate::transcript::now_ms();
    for pin in [false, true] {
        let mut a = timeline_app();
        let r = &mut a.data["runs"][0];
        r["status"] = json!("running");
        r["attempt"] = json!("a1");
        r["reviewing"] = json!(true);
        r["started"] = json!(now - 10_000);
        r["activity"] = json!({
            "lastProgressAt":now-1000,"latest":{"at":now,"seq":40,"kind":"progress","text":"Review first result"},
            "current":{"label":"git status","tool":"bash","at":now},
            "subagents":{"items":[{"slot":1,"status":"completed","tokens":7},
             {"slot":2,"status":"running","step":"search","tokens":99,"summary":{"at":now,"text":"Checking tests"}}]}
        });
        let stage = screen(&a, 150);
        assert!(
            stage.contains("Reviewfirstresult") && stage.contains("Subagents2·Running1"),
            "{stage}"
        );
        assert!(!stage.contains("Checkingtests"));
        keys(&mut a, "ggz");
        let stage = screen(&a, 150);
        assert_eq!(stage.matches("Checkingtests").count(), 1, "{stage}");
        a.open("s".into());
        if pin {
            press(&mut a, Char('p'));
        }
        let text = screen(&a, 150);
        assert!(
            text.contains("Reviewing")
                && text.contains("Checkingtests")
                && text.contains("99tokens"),
            "{text}"
        );
        assert!(text.find("gitstatus").unwrap() < text.find("Checkingtests").unwrap());
        let mut newer = a.data.clone();
        newer["throughSeq"] = json!(2);
        newer["runs"][0]["activity"]["latest"] =
            json!({"at":now,"seq":41,"kind":"plan","text":"Check remaining work"});
        newer["runs"][0]["activity"]["subagents"]["items"][1]["tokens"] = json!(100);
        a.update_snapshot(newer);
        let fresh = screen(&a, 150);
        assert!(
            fresh.contains("Checkremainingwork")
                && fresh.contains("100tokens")
                && !fresh.contains("Reviewfirstresult"),
            "{fresh}"
        );
        press(&mut a, Enter);
        assert_eq!(a.poll_activity(), vec![("old".to_owned(), 2)]);
        assert!(screen(&a, 150).contains("Checkingtests"));
        let mut next = a.data.clone();
        next["throughSeq"] = json!(3);
        next["runs"][0]["attempt"] = json!("a2");
        next["runs"][0]["activity"] = json!({});
        a.update_snapshot(next);
        a.receive_activity(
            "old".into(),
            2,
            Ok(json!({"run":"old","attempt":"a1","tail":[],
            "notes":[{"kind":"progress","text":"Stale update","seq":2,"at":now}]})),
        );
        assert_eq!(a.poll_activity(), vec![("old".to_owned(), 3)]);
        let text = screen(&a, 150);
        assert!(
            !text.contains("Staleupdate")
                && !text.contains("Checkremainingwork")
                && !text.contains("Checkingtests")
        );
    }
}

#[test]
fn architect_history_merges_public_events_with_tools_by_sequence_and_keeps_separate_limits() {
    let mut a = app(json!({"subjects":[{"id":"s"}],"runs":[
         {"id":"p","subject":"s","status":"running","attempt":"a","activity":{}}
    ]}));
    a.open("s".into());
    a.draft_mut().expanded = Some("p".into());
    let r = json!({"id":"p","subject":"s","status":"running","attempt":"a","activity":{}});
    let render = |a: &App, r: &Value, n| {
        let mut lines = Vec::new();
        crate::transcript::activity_detail_lines(&mut lines, a, r, n, "");
        lines
            .iter()
            .map(|l| l.to_string())
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert_eq!(a.poll_activity(), vec![("p".to_owned(), 0)]);
    a.receive_activity(
        "p".into(),
        0,
        Ok(json!({"run":"p","attempt":"a","notesTruncated":true,
        "tail":[{"seq":2,"at":5000,"kind":"tool.started","label":"Read"},
            {"seq":3,"at":4000,"kind":"tool.ended","label":"Read","startedSeq":2},
            {"seq":7,"at":1000,"kind":"tool.started","label":"Build"},
            {"seq":10,"at":1000,"kind":"tool.started","tool":"subagent"}],
        "notes":[{"seq":1,"at":6000,"kind":"plan","text":"Inspect build"},
            {"seq":4,"at":3000,"kind":"child","status":"completed","slot":1},
            {"seq":5,"at":3000,"kind":"continued"},
            {"seq":6,"at":2000,"kind":"summary","text":"Ready for build"},
            {"seq":8,"at":2000,"kind":"thinking","text":"private"},
            {"seq":9,"at":2000,"kind":"progress","text":"bad\u{1b}control"}]})),
    );
    let text = render(&a, &r, 12);
    let mut rest = text.as_str();
    for marker in [
        "truncated or incomplete",
        "00:00:06 UTC · Plan · Inspect build",
        "✓ Read",
        "Subagent #1 · Completed",
        "Architect started another tool",
        "Reasoning summary · Ready for build",
        "… Build",
        "… Subagent call",
    ] {
        rest = rest
            .split_once(marker)
            .unwrap_or_else(|| panic!("missing {marker} in {text}"))
            .1;
    }
    assert!(!text.contains("… Read") && !text.contains("private") && !text.contains("control"));
    let mut worker = r.clone();
    worker["parent"] = json!("owner");
    assert!(!render(&a, &worker, 12).contains("Inspect build"));
    let tail: Vec<_> = (10..48)
        .map(|i| json!({"seq":i,"kind":"tool.ended","label":"Shell"}))
        .collect();
    a.activity.get_mut("p").unwrap()["tail"] = json!(tail);
    let text = render(&a, &r, 12);
    assert_eq!(text.matches("✓ Shell").count(), 12);
    assert!(text.contains("Ready for build"));
    assert_eq!(render(&a, &r, 6).matches("✓ Shell").count(), 6);
}

#[test]
fn console_imports_can_start_with_an_architect_and_open_without_a_run() {
    use crate::transcript::Message;
    let mut a = timeline_app();
    a.data["entries"] = json!([
        {"id":"legacy:1","subject":"s","role":"Architect","text":"From before adoption"},
        {"id":"legacy:2","subject":"s","role":"You","text":"Second item"},
        {"id":"legacy:3","subject":"s","role":"Architect","text":"Prior reply"}
    ]);
    a.data["timeline"] = json!([{"target":0,"entries":[0]},{"target":1,"entries":[1,2]}]);
    let text = screen(&a, 114);
    assert!(text.contains("Architect→Direct") && text.contains("You→Direct"));
    keys(&mut a, "ggz");
    screen(&a, 114);
    assert_eq!(a.draft().reader.borrow().message(), Some(Message::Entry(0)));
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    screen(&a, 114);
    assert_eq!(a.draft().reader.borrow().message(), Some(Message::Entry(0)));
}

#[test]
fn console_progress_tracks_the_exchange_without_an_architect_or_unrelated_update() {
    for width in [48, 115] {
        let mut a = app(json!({
            "throughSeq":1,
            "exchanges":[{"id":"x","text":"Explain the estimate","status":"queued"}],
            "entries":[{"id":"q","role":"You","subject":"main","run":"x","text":"Explain the estimate"}],
            "timeline":[{"exchange":0,"entries":[]}],
            "runs":[]
        }));
        let received = screen(&a, width);
        assert!(received.contains("Console·Received") && !received.contains("Queued"));
        let queued = a.data.clone();
        let mut next = queued.clone();
        next["throughSeq"] = json!(2);
        next["exchanges"][0]["status"] = json!("running");
        a.update_snapshot(next.clone());
        a.update_snapshot(queued);
        let active = screen(&a, width);
        assert!(active.contains("Console·Working") && !active.contains("Received"));
        assert!(!active.contains("Architect") && !active.contains("Running1"));
        a.console_folds.insert("exchange:x".into());
        next["language"] = json!("zh-CN");
        a.update_snapshot(next.clone());
        let folded = screen(&a, width);
        assert!(folded.contains("主台·处理中") && folded.contains("▸"));
        next["throughSeq"] = json!(3);
        next["language"] = json!("en");
        next["exchanges"][0]["status"] = json!("done");
        next["exchanges"][0]["kind"] = json!("direct");
        next["entries"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"a","role":"Console","subject":"main","run":"x","text":"Result"}));
        next["timeline"][0]["entries"] = json!([1]);
        a.update_snapshot(next);
        let done = screen(&a, width);
        assert!(done.contains("Result") && !done.contains("Working"));
    }
}

#[test]
fn console_timeline_places_each_status_with_its_request_and_skips_unrelated_activity() {
    let mut a = timeline_app();
    let text = screen(&a, 114);
    let mut rest = text.as_str();
    for word in [
        "Originalrequest",
        "Latereply",
        "Delegating",
        "sample",
        "Newrequest",
        "Queued",
    ] {
        rest = rest
            .split_once(word)
            .unwrap_or_else(|| panic!("{word} in {text}"))
            .1;
    }
    assert!(!text.contains("orphan") && !text.contains("Compiledrequest"));
    // The card shows the work itself.
    assert!(!text.contains("Dispatched"));
    assert!(!text.contains("Endofreport") && !text.contains("Waitingforworkspace"));
    let mut state = a.data.clone();
    state["runs"][2]["status"] = json!("running");
    a.update_snapshot(state);
    let text = screen(&a, 114);
    assert!(text.contains("Architect-Codexnew·Running"));
    assert!(!text.contains("Queued"));
    press(&mut a, Enter);
    assert_eq!(a.current(), "t");
    assert!(screen(&a, 114).contains("Otheractivesessions1"));
    assert_eq!(
        a.draft().reader.borrow().message(),
        Some(crate::transcript::Message::Entry(2))
    );
}

#[test]
fn console_preview_requires_an_expanded_foreground_turn_even_without_inbox_items() {
    let mut a = timeline_app();
    a.data["inbox"] = json!([]);
    a.data["runs"][0]["status"] = json!("running");
    a.data["runs"][0]["attempt"] = json!("current");
    a.data["runs"][0]["interimReply"] = json!({
        "attempt":"current","id":"current:1","readId":"live","text":"Interim result","truncated":false
    });
    assert!(!screen(&a, 114).contains("Interimresult"));
    dwell(&mut a);
    assert!(a.take_read().is_none());
    keys(&mut a, "ggz");
    assert_eq!(screen(&a, 114).matches("Interimresult").count(), 1);
    keys(&mut a, "JJ");
    assert_eq!(
        a.draft().reader.borrow().message(),
        Some(crate::transcript::Message::Preview(0))
    );
    keys(&mut a, "v");
    screen(&a, 114);
    dwell(&mut a);
    assert!(a.take_read().is_none());
    press(&mut a, Esc);
    screen(&a, 114);
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap().0, "inbox/live/read");
    press(&mut a, Char('z'));
    assert!(!screen(&a, 114).contains("Interimresult"));
}

#[test]
fn console_timeline_fold_is_local_and_only_complete_visible_replies_count_as_read() {
    use crate::transcript::Message;
    let mut a = timeline_app();
    screen(&a, 114);
    dwell(&mut a);
    assert!(a.take_read().is_none());
    keys(&mut a, "ggJ");
    assert_eq!(
        a.draft().reader.borrow().message(),
        Some(Message::Excerpt(4))
    );
    press(&mut a, Char('z'));
    assert!(screen(&a, 114).contains("Endofreport"));
    assert_eq!(a.draft().reader.borrow().message(), Some(Message::Entry(4)));
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap().0, "inbox/a/read");
    press(&mut a, Char('z'));
    assert!(!screen(&a, 114).contains("Endofreport"));
    assert_eq!(
        a.draft().reader.borrow().message(),
        Some(Message::Excerpt(4))
    );
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert!(screen(&a, 114).contains("Endofreport"));
    assert_eq!(a.draft().reader.borrow().message(), Some(Message::Entry(4)));
    dwell(&mut a);
    assert!(a.take_read().is_none());
}

#[test]
fn one_line_of_a_message_has_no_marks_of_a_table_where_the_open_message_draws_one() {
    let table = "## 结果\n\n| 测试 | **原因** |\n|---|---|\n| a\\|b | done |";
    let line = "结果·测试·原因·a|b·done";
    let mut a = timeline_app();
    a.data["entries"][0]["text"] = json!(table);
    a.data["entries"][4]["text"] = json!(table);
    a.data["inbox"][0]["text"] = json!(table);
    let folded = screen(&a, 114);
    assert!(folded.contains(line), "{folded}");
    assert!(
        folded.contains(&line.replace("原因", "**原因**")),
        "{folded}"
    );
    // The size limit can cut a table anywhere.
    a.data["entries"][4]["text"] = json!(format!("| 名称 | {} |\n|---|---|", "长".repeat(400)));
    a.revision += 1;
    let cut = screen(&a, 114);
    assert!(cut.contains("名称·长长") && cut.contains("长…"), "{cut}");
    assert!(!cut.contains("|名称"), "{cut}");
    a.data["entries"][4]["text"] = json!(table);
    a.revision += 1;
    screen(&a, 114);
    keys(&mut a, "ggJz");
    let open = screen(&a, 114);
    assert!(open.contains("测试│原因"), "{open}");
    keys(&mut a, " n");
    let inbox = screen(&a, 114);
    assert!(inbox.contains(line), "{inbox}");
}

#[test]
fn activity_and_job_lines_skip_marks_that_say_nothing() {
    let mut a = activity_app();
    a.data["runs"][0]["text"] = json!("## Check\nmore");
    a.data["runs"][0]["result"] = json!("```\nExit code 1\n```");
    a.data["runs"][0]["status"] = json!("failed");
    let job = screen(&a, 120);
    assert!(job.contains("Exitcode1") && !job.contains("```"), "{job}");
    let mut a = app(json!({
        "subjects":[{"id":"s"}],
        "runs":[{
            "id":"r", "subject":"s", "status":"completed", "text":"> Compare",
            "result":"| 测试 | 原因 |\n|---|---|\n| one | **two** |"
        }]
    }));
    a.open("s".into());
    a.focus = Focus::Read;
    press(&mut a, Char('p'));
    a.feed = true;
    let panel = screen(&a, 160);
    assert!(panel.contains("测试·原因·one·two"), "{panel}");
    assert!(
        !panel.contains(">Compare") && panel.contains("Compare"),
        "{panel}"
    );
    assert_eq!(crate::markdown::headline("---\n\n# One\ntwo"), "One");
    assert_eq!(crate::markdown::headline("---\n***\n"), "");
}

#[test]
fn console_timeline_survives_reordered_indices_and_renames_without_retargeting_links() {
    use crate::transcript::Message;
    let mut a = timeline_app();
    screen(&a, 114);
    keys(&mut a, "ggJz");
    screen(&a, 114);
    let mut next = a.data.clone();
    next["entries"].as_array_mut().unwrap().swap(3, 4);
    next["timeline"][0]["entries"] = json!([0, 3]);
    next["timeline"][1]["entries"] = json!([4]);
    next["subjects"][0]["title"] = json!("Routed");
    a.update_snapshot(next);
    assert!(screen(&a, 95).contains("Endofreport"));
    assert_eq!(a.draft().reader.borrow().message(), Some(Message::Entry(3)));
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    screen(&a, 95);
    assert!(a.take_read().is_none());
    dwell(&mut a);
    assert_eq!(a.take_read().unwrap().0, "inbox/a/read");
}

#[test]
fn console_timeline_preserves_a_promoted_input_across_fold_and_delivery() {
    let mut a = timeline_app();
    a.data["exchanges"][0]["run"] = json!("previous");
    a.data["exchanges"][0]["inputId"] = json!("held");
    a.data["inputs"] = json!([{"id":"held","subject":"t","run":"new","status":"released","mode":"queue","text":"held"}]);
    a.data["entries"][2]["inputId"] = json!("held");
    a.data["entries"][2]["id"] = json!("held");
    a.data["timeline"][1]["entries"] = json!([]);
    screen(&a, 90);
    press(&mut a, Char('z'));
    assert!(screen(&a, 90).contains("Nextturn"));
    press(&mut a, Enter);
    assert_eq!(a.current(), "t");
    screen(&a, 90);
    assert_eq!(
        a.draft().reader.borrow().message(),
        Some(crate::transcript::Message::Entry(2))
    );
}

#[test]
fn console_timeline_keeps_interactive_questions_and_typed_blockers_visible() {
    let mut a = timeline_app();
    a.data["inbox"][0] = json!({"id":"a","source":"old","questionId":"q","kind":"question","subject":"s","form":{"question":"Select one","choices":["Yes","No"]}});
    for (reason, label) in [
        ("session", "Waitingforsession"),
        ("uncertain", "Waitingforworkerrecovery"),
        ("workspace", "Waitingforworkspace"),
    ] {
        a.data["runs"][2]["blockedBy"] = json!(["old"]);
        a.data["runs"][2]["blockedReason"] = json!(reason);
        a.revision += 1;
        assert!(screen(&a, 110).contains(label));
    }
    keys(&mut a, "ggJ");
    press(&mut a, Enter);
    assert_eq!(a.current(), "s");
    assert_eq!(a.overlay, "Question");
    assert!(a.take_read().is_none());
}

#[test]
fn a_live_summary_after_a_delegation_notice_opens_the_correct_turn() {
    for pinned in [false, true] {
        let mut a = app(json!({
            "subjects":[{"id":"s","title":"Build","delegation":"off"}],
            "runs":[{"id":"first","subject":"s","status":"completed"},
                    {"id":"second","subject":"s","status":"running","attempt":"a"}],
            "entries":[{"subject":"s","role":"You","text":"Past ".repeat(1800),"run":"first"},
                       {"subject":"s","role":"Delegation","kind":"status","text":"Delegation off"}]
        }));
        a.open("s".into());
        if pinned {
            press(&mut a, Char('p'));
        }
        screen(&a, 86);
        keys(&mut a, "gg");
        screen(&a, 86);
        let mut next = a.data.clone();
        next["runs"][1]["activity"] =
            json!({"subagents":{"items":[{"slot":1,"status":"running","tokens":991234}]}});
        a.update_snapshot(next);
        screen(&a, 86);
        press(&mut a, Char('G'));
        assert!(screen(&a, 86).contains("991234"));
        assert_eq!(
            a.draft().reader.borrow().message(),
            Some(crate::transcript::Message::Summary)
        );
        press(&mut a, Enter);
        assert_eq!(a.draft().expanded.as_deref(), Some("second"));
        assert!(screen(&a, 60).contains("991234"));
    }
}

#[test]
fn aggregate_takeover_never_labels_ordinary_work_as_an_executor_review() {
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Build","delegation":"off"}],
        "runs":[{"id":"p","subject":"s","status":"running","review":"old report",
            "reviewing":true,"takeover":"finishing","parallel":{"running":1}}]
    }));
    a.open("s".into());
    let before = screen(&a, 120);
    assert!(before.contains("Reviewing") && before.contains("Finishingexecutorjobs1"));
    a.data["runs"][0]["reviewing"] = json!(false);
    a.data["runs"][0]["takeover"] = json!("resumed");
    let after = screen(&a, 120);
    assert!(!after.contains("Reviewing"));
    assert!(after.contains("Architectresumed"));
    press(&mut a, Enter);
    assert!(screen(&a, 120).contains("Architectresumed"));
}
#[test]
fn only_a_closed_writer_with_an_explicit_stop_offer_allows_stop_and_send() {
    use crate::shell::SendMode;
    let mut a = running_project();
    a.paste("correct this");
    assert!(!a.supports_send(SendMode::StopAndSend));
    a.data["runs"][0]["inputClosed"] = json!(true);
    a.data["runs"][0]["canStopAndSend"] = json!(true);
    assert!(a.supports_send(SendMode::StopAndSend));
    assert!(!a.supports_send(SendMode::Interrupt));
    assert!(a.request().unwrap_err().contains("Draft kept"));
    assert!(screen(&a, 120).contains("stop&send"));
    let req = a.request_mode(Some(SendMode::StopAndSend)).unwrap().1;
    assert_eq!(req["mode"], "stopAndSend");
    assert_eq!(req["expectedAttempt"], a.data["runs"][0]["attempt"]);
    assert_eq!(req["expectedRun"], a.data["runs"][0]["id"]);
    a.data["runs"][0]["stoppingForInput"] = json!(true);
    assert!(!a.supports_send(SendMode::StopAndSend));
    assert!(a.supports_send(SendMode::Queue));
}

/// A turn whose client stopped reading input and that holds two messages.
fn closed_turn() -> Value {
    json!({
      "features":{"send":["queue","interrupt"]},
      "subjects":[{"id":"a","title":"Alpha","adapter":"claude"}],
      "runs":[{"id":"ra","subject":"a","status":"running","attempt":"a1",
        "inputClosed":true,"canEndAndSend":true}],
      "inputs":[{"id":"read","status":"completed"},{"id":"next","status":"held"},
        {"id":"later","status":"held"}],
      "entries":[
        {"role":"user","text":"first","subject":"a","run":"ra","inputId":"read"},
        {"role":"user","text":"next turn","subject":"a","run":"ra","inputId":"next"},
        {"role":"user","text":"later turn","subject":"a","run":"ra","inputId":"later"}]
    })
}

#[test]
fn ctrl_x_ends_a_closed_turn_for_the_draft_only_after_a_second_press() {
    if let Some(requests) =
        loopback("ctrl_x_ends_a_closed_turn_for_the_draft_only_after_a_second_press")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/armed",
                "mark/disarmed",
                "mark/confirmed",
                "subjects/a/send",
                "mark/proven",
                "subjects/a/send"
            ]
        );
        let sent = &requests[3].1;
        assert_eq!(sent["mode"], "endAndSend");
        assert_eq!(sent["text"], "change course!");
        assert_eq!(sent["expectedRun"], "ra");
        assert_eq!(sent["expectedAttempt"], "a2");
        assert!(sent["requestId"].is_string());
        assert_eq!(requests[5].1["mode"], "stopAndSend");
        return;
    }
    let mut a = app(closed_turn());
    a.open("a".into());
    press(&mut a, Char('i'));
    a.paste("change course");
    assert!(screen(&a, 120).contains("Ctrl+Xendturn&send·Ctrl+Equeue"));
    assert!(screen(&a, 44).contains("^Xend&send·^Equeue"));
    // Enter never ends a turn.
    press(&mut a, Enter);
    assert!(a.info.contains("Ctrl+X ends this turn"), "{}", a.info);
    mark("armed");
    ctrl(&mut a, 'x');
    assert_eq!(
        a.info,
        "Press Ctrl+X again to end this turn and its background work"
    );
    assert!(a.end_armed());
    assert!(screen(&a, 120).contains("Ctrl+Xagaintoend·Esccancel"));
    press(&mut a, Esc);
    assert!(a.pending_stop.is_none() && a.info.is_empty());
    assert!(a.inserting(), "Esc only disarms");

    mark("disarmed");
    let refresh = |a: &mut App, key: &str, value: Value| {
        let mut next = a.data.clone();
        next["runs"][0][key] = value;
        a.update_snapshot(next);
    };
    for change in ["type", "paste", "blur", "attempt", "ineligible", "offline"] {
        ctrl(&mut a, 'x');
        assert!(a.end_armed(), "{change}");
        // A refresh without a relevant change keeps the first press.
        refresh(&mut a, "reviewing", json!(false));
        assert!(a.end_armed(), "{change}");
        match change {
            "type" => press(&mut a, Char('!')),
            "paste" => a.paste(""),
            "blur" => a.set_blurred(true),
            "attempt" => refresh(&mut a, "attempt", json!("a2")),
            "ineligible" => refresh(&mut a, "canEndAndSend", Value::Null),
            _ => {
                a.online = false;
                ctrl(&mut a, 'x');
                assert!(a.info.contains("Offline"), "{}", a.info);
            }
        }
        assert!(a.pending_stop.is_none(), "{change}");
        if change == "ineligible" {
            ctrl(&mut a, 'x');
            assert!(a.pending_stop.is_none());
            assert!(!a.info.contains("Ctrl+X"), "{}", a.info);
            refresh(&mut a, "canEndAndSend", json!(true));
        }
        a.set_blurred(false);
        a.online = true;
        a.info.clear();
    }
    assert_eq!(a.editor().lines(), ["change course!"]);

    mark("confirmed");
    ctrl(&mut a, 'x');
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().lines(), [""]);
    assert!(a.pending_stop.is_none());

    // A stop proven to cost nothing still sends with a single press.
    mark("proven");
    refresh(&mut a, "canStopAndSend", json!(true));
    press(&mut a, Char('i'));
    a.paste("correct this");
    assert!(screen(&a, 120).contains("Ctrl+Xstop&send"));
    ctrl(&mut a, 'x');
    assert_eq!(a.editor().lines(), [""]);
}

#[test]
fn ctrl_x_with_an_empty_draft_releases_the_held_head_after_a_second_press() {
    if let Some(requests) =
        loopback("ctrl_x_with_an_empty_draft_releases_the_held_head_after_a_second_press")
    {
        let routes: Vec<_> = requests.iter().map(|(r, _)| r.as_str()).collect();
        assert_eq!(
            routes,
            [
                "mark/armed",
                "mark/head",
                "mark/confirmed",
                "subjects/a/send",
                "mark/reader",
                "subjects/a/send",
                "mark/ending",
                "mark/empty",
                "runs/ra/cancel"
            ]
        );
        for at in [3, 5] {
            let sent = requests[at].1.as_object().unwrap();
            assert_eq!(sent["mode"], "endAndSend");
            assert_eq!(sent["expectedRun"], "ra");
            assert_eq!(sent["expectedAttempt"], "a1");
            assert!(!sent.contains_key("text"));
        }
        return;
    }
    let mut a = app(closed_turn());
    a.open("a".into());
    press(&mut a, Char('i'));
    assert!(screen(&a, 120).contains("Ctrl+Xendturn&sendheld"));
    mark("armed");
    ctrl(&mut a, 'x');
    assert!(a.end_armed());
    // The first press names one message. A different head needs a new press.
    mark("head");
    let mut next = a.data.clone();
    next["inputs"][1]["status"] = json!("released");
    a.update_snapshot(next);
    assert!(a.pending_stop.is_none());
    ctrl(&mut a, 'x');
    assert!(a.end_armed());
    mark("confirmed");
    ctrl(&mut a, 'x');
    assert_eq!(a.info, "Waiting for this turn to finish");
    assert!(a.pending_stop.is_none());

    mark("reader");
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    assert_eq!(a.focus, Focus::Read);
    assert!(screen(&a, 120).contains("Ctrl+Xendturn&sendheld"));
    ctrl(&mut a, 'x');
    ctrl(&mut a, 'x');
    assert_eq!(a.info, "Waiting for this turn to finish");

    mark("ending");
    let ready = a.data.clone();
    let mut next = a.data.clone();
    next["runs"][0]["endingForInput"] = json!(true);
    next["runs"][0]["canEndAndSend"] = Value::Null;
    a.update_snapshot(next);
    a.info.clear();
    // One press too many must not turn into a stop that rejects the message.
    ctrl(&mut a, 'x');
    assert!(a.pending_stop.is_none() && a.info.is_empty(), "{}", a.info);
    let text = screen(&a, 120);
    assert!(text.contains("Endingturn·messagehelduntilexit"));
    assert!(!text.contains("Ctrl+X"));
    a.update_snapshot(ready);

    // Without a held message the key keeps its plain stop.
    mark("empty");
    a.data["inputs"][2]["status"] = json!("released");
    assert!(!a.can_release());
    ctrl(&mut a, 'x');
    assert_eq!(a.info, "Stopping · Alpha");
}

#[test]
fn copy_freezes_progress_through_motion_resize_and_stream_updates() {
    use crate::transcript::at_time;
    for surface in ["console", "preview", "pinned"] {
        for mode in ['v', 'V'] {
            let mut a = app(json!({}));
            a.update_snapshot(json!({
                "throughSeq": 4,
                "subjects":[{"id":"s","title":"Task"}],
                "runs":[{"id":"r","subject":"s","status":"running","attempt":"a",
                    "started":1000,"activity":{"lastProgressAt":3000}}],
                "timeline":[{"run":0}]
            }));
            if surface != "console" {
                a.open("s".into());
                if surface == "pinned" {
                    press(&mut a, Char('p'));
                }
            }
            ctrl(&mut a, 'k');
            a.feed = true;
            let visible = at_time(12000, || screen(&a, 140));
            assert!(visible.contains("Lastprogress9sago"), "{surface} {visible}");
            keys(&mut a, "G0");
            press(&mut a, Char(mode));
            keys(&mut a, "l$");
            for seq in [5, 9, 8] {
                let mut next = a.data.clone();
                next["throughSeq"] = json!(seq);
                next["runs"][0]["activity"]["lastProgressAt"] = json!(seq * 1000);
                a.update_snapshot(next);
            }
            assert_eq!(a.data["throughSeq"], 4);
            let before = a.revision;
            let hints = bottom(&a, 140);
            assert!(hints.ends_with("y copy · Esc cancel"), "{hints}");
            assert!(!hints.contains("X stop"));
            for width in [140, 51, 96] {
                let text = at_time(29000, || screen(&a, width));
                assert!(a.selecting(), "{surface} {text}");
                assert!(text.contains("Lastprogress9sago"), "{surface} {text}");
                assert!(!text.contains("Lastprogress26sago"));
            }
            press(&mut a, Char('y'));
            assert_eq!(
                a.clipboard.as_deref().map(str::trim),
                Some("Last progress 9s ago")
            );
            assert_eq!(a.data["throughSeq"], 9);
            assert_eq!(a.revision, before + 1);
            assert!(!a.selecting());
            let fresh = at_time(29000, || screen(&a, 140));
            assert!(fresh.contains("Lastprogress20sago"), "{surface} {fresh}");
        }
    }
}

#[test]
fn copy_survives_reconnect_but_releases_removed_subject_on_escape() {
    let mut a = app(json!({}));
    a.update_snapshot(json!({"throughSeq":42,"subjects":[{"id":"s"}],
        "runs":[{"id":"r","subject":"s","attempt":"old","status":"running"}],
        "entries":[{"subject":"s","role":"You","text":"Original"}]}));
    a.open("s".into());
    press(&mut a, Enter);
    assert_eq!(a.poll_activity(), vec![("r".into(), 42)]);
    screen(&a, 100);
    press(&mut a, Char('V'));
    a.update_snapshot(json!({"throughSeq":43,"subjects":[]}));
    press(&mut a, Enter);
    assert!(a.draft().details_open());
    assert!(a.selecting());
    a.disconnected();
    a.disconnected();
    assert!(!a.online);
    a.online = true;
    a.update_snapshot(json!({"throughSeq":1,"subjects":[{"id":"s"}],
        "runs":[{"id":"r","subject":"s","attempt":"new","status":"running"}]}));
    a.receive_activity(
        "r".into(),
        42,
        Ok(json!({"run":"r","attempt":"old","tail":[]})),
    );
    assert!(a.activity.is_empty());
    assert!(screen(&a, 72).contains("Original"));
    press(&mut a, Esc);
    assert_eq!(a.current(), "s");
    assert_eq!(a.data["throughSeq"], 1);
    assert_eq!(a.poll_activity(), vec![("r".into(), 1)]);
    assert!(a.clipboard.is_none());
    screen(&a, 100);
    press(&mut a, Char('v'));
    a.update_snapshot(json!({"throughSeq":2,"subjects":[]}));
    assert_eq!(a.current(), "s");
    press(&mut a, Esc);
    assert_eq!(a.current(), "main");
    assert!(a.preview.is_none());
    assert!(a.clipboard.is_none());
}

#[test]
fn copy_in_editor_blocks_reads_but_keeps_recipient_checks_live() {
    let mut a = console_receipts();
    press(&mut a, Char('i'));
    a.paste("Keep me");
    screen(&a, 100);
    a.draft_mut().text.start_selection();
    a.draft_mut()
        .text
        .move_cursor(ratatui_textarea::CursorMove::Back);
    let mut next = a.data.clone();
    next["throughSeq"] = json!(9);
    a.update_snapshot(next);
    screen(&a, 100);
    dwell(&mut a);
    assert!(a.selecting());
    assert!(a.take_read().is_none());
    assert_eq!(a.data["throughSeq"], 9);
    press(&mut a, Esc);
    assert!(!a.selecting());
    assert_eq!(a.editor().lines(), ["Keep me"]);
    screen(&a, 100);
    dwell(&mut a);
    assert!(a.take_read().is_some());
}

#[test]
fn ctrl_v_copies_a_column_in_the_console_a_preview_and_a_pinned_tab() {
    use ratatui::crossterm::event::KeyEventKind;
    for surface in ["console", "preview", "pinned"] {
        let mut a = app(json!({}));
        a.update_snapshot(json!({
            "throughSeq": 4,
            "subjects":[{"id":"s","title":"Task"}],
            "entries":[
                {"id":"m","subject":"main","role":"You","text":"abcd\nefgh\nijkl"},
                {"id":"p","subject":"s","role":"You","text":"mnop\nqrst\nuvwx"}
            ]
        }));
        let (want, first, fresh) = if surface == "console" {
            ("fg\njk", "abcd", "MAIN")
        } else {
            a.open("s".into());
            ("rs\nvw", "mnop", "TASK")
        };
        if surface == "pinned" {
            press(&mut a, Char('p'));
        }
        assert_eq!(a.preview.is_some(), surface == "preview");
        ctrl(&mut a, 'k');
        screen(&a, 100);
        keys(&mut a, "G0l");
        a.info = "Old notice".into();
        ctrl(&mut a, 'v');
        assert!(a.info.is_empty());
        keys(&mut a, "kl");
        let text = screen(&a, 100);
        assert!(text.contains("VISUALBLOCK"), "{surface} {text}");
        // Only the reader in front takes the key.
        let selecting = a.tabs.iter().chain(&a.preview);
        assert_eq!(
            selecting.filter(|d| d.reader.borrow().selecting()).count(),
            1
        );
        // A repeat or release report of the key leaves the selection alone.
        for kind in [KeyEventKind::Repeat, KeyEventKind::Release] {
            let event = KeyEvent::new_with_kind(Char('v'), KeyModifiers::CONTROL, kind);
            assert!(!a.key(event));
        }
        let mut next = a.data.clone();
        next["throughSeq"] = json!(5);
        next["entries"][0]["text"] = json!("MAIN");
        next["entries"][1]["text"] = json!("TASK");
        a.update_snapshot(next);
        assert_eq!(a.data["throughSeq"], 4, "{surface}");
        let text = screen(&a, 72);
        assert!(text.contains(first) && !text.contains(fresh), "{text}");
        assert!(a.clipboard.is_none());
        keys(&mut a, "y");
        assert_eq!(a.clipboard.take().as_deref(), Some(want), "{surface}");
        assert_eq!(a.data["throughSeq"], 5);
        assert!(!a.selecting());
        let text = screen(&a, 100);
        assert!(text.contains(fresh) && text.contains("NORMAL"), "{text}");
        assert_eq!(a.focus, Focus::Read);
    }
}

#[test]
fn ctrl_v_starts_no_selection_outside_the_reader() {
    let idle = |a: &App| {
        assert_eq!(a.draft().reader.borrow().mode(), "NORMAL");
        assert!(!a.selecting() && a.clipboard.is_none());
    };
    let mut a = app(json!({
        "subjects":[{"id":"s","title":"Task"}],
        "entries":[{"subject":"main","role":"You","text":"abcd\nefgh"}]
    }));
    screen(&a, 120);
    keys(&mut a, "i");
    a.paste("unsent");
    for inserting in [true, false] {
        assert_eq!((a.focus, a.inserting()), (Focus::Input, inserting));
        ctrl(&mut a, 'v');
        idle(&a);
        assert_eq!(a.editor().lines(), ["unsent"]);
        assert_eq!(a.editor().cursor(), (0, 6));
        press(&mut a, Esc);
    }
    assert_eq!(a.focus, Focus::Read);
    keys(&mut a, " ");
    ctrl(&mut a, 'v');
    idle(&a);
    // The menu still waits for its key.
    keys(&mut a, "n");
    assert_eq!(a.overlay, "Inbox");
    ctrl(&mut a, 'v');
    idle(&a);
    assert_eq!(a.overlay, "Inbox");
    press(&mut a, Esc);
    keys(&mut a, " h");
    assert_eq!(a.overlay, "Help");
    // Help closes on any key and does nothing else with it.
    ctrl(&mut a, 'v');
    idle(&a);
    assert!(a.overlay.is_empty());
    keys(&mut a, " ej");
    let selected = a.selected;
    ctrl(&mut a, 'v');
    idle(&a);
    assert_eq!((a.focus, a.selected), (Focus::Tree, selected));
    // The same press selects as soon as the reader has the focus.
    ctrl(&mut a, 'l');
    ctrl(&mut a, 'v');
    assert_eq!(a.draft().reader.borrow().mode(), "VISUAL BLOCK");
}

const DARK_TEXT: Color = Color::Rgb(0x1a, 0x1b, 0x26);

/// One frame and the caret it asks the terminal to show.
fn caret_frame(a: &App, width: u16, height: u16) -> (Buffer, Option<(u16, u16)>) {
    let mut t = Terminal::new(TestBackend::new(width, height)).unwrap();
    let mut caret = None;
    t.draw(|f| caret = view::render_frame(f, a).caret).unwrap();
    (t.backend().buffer().clone(), caret.map(|p| (p.x, p.y)))
}

/// Every cell painted as a cursor. All of them carry the dark text.
fn cursor_blocks(b: &Buffer) -> Vec<(u16, u16)> {
    let cells = b.content.iter().enumerate();
    cells
        .filter(|(_, c)| c.bg == crate::theme::CURSOR)
        .map(|(i, c)| {
            assert_eq!(c.fg, DARK_TEXT);
            b.pos_of(i)
        })
        .collect()
}

/// A console draft with its cursor on the character `at` = (row, column).
fn caret_app(text: &str, at: (u16, u16)) -> App {
    let mut a = app(json!({}));
    press(&mut a, Char('i'));
    a.paste(text);
    let jump = ratatui_textarea::CursorMove::Jump(at.0, at.1);
    a.draft_mut().text.move_cursor(jump);
    a
}

#[test]
fn insert_reports_a_caret_and_normal_paints_the_only_block() {
    let mut a = app(json!({}));
    // An input box of three rows ends above the status row.
    let (b, caret) = caret_frame(&a, 60, 20);
    assert_eq!((cursor_blocks(&b), caret), (vec![(1, 17)], None));
    press(&mut a, Char('i'));
    let (b, caret) = caret_frame(&a, 60, 20);
    assert_eq!((cursor_blocks(&b), caret), (vec![], Some((1, 17))));
    a.paste("one\ntwo");
    for insert in [true, false] {
        a.insert_mode = insert;
        let (b, _) = caret_frame(&a, 60, 20);
        assert_eq!(b[(1, 16)].symbol(), "o");
        let styled = Modifier::UNDERLINED | Modifier::REVERSED;
        assert!(b.content.iter().all(|c| !c.modifier.intersects(styled)));
        assert_eq!(cursor_blocks(&b).len(), usize::from(!insert));
    }
}

#[test]
fn caret_and_block_stand_on_the_drawn_character() {
    // The text, the cursor by characters, and the cells before it.
    for (text, at, cells, under) in [
        ("abc", (0, 0), 0, "a"),
        ("abc", (0, 1), 1, "b"),
        ("abc", (0, 3), 3, " "),
        ("界面x", (0, 1), 2, "面"),
        ("界面x", (0, 2), 4, "x"),
        ("界面", (0, 2), 4, " "),
        ("a\tb", (0, 1), 1, " "),
        ("a\tb", (0, 2), 4, "b"),
        ("界\tb", (0, 2), 4, "b"),
        ("e\u{301}x", (0, 2), 1, "x"),
        // Several characters join into one glyph of two cells.
        ("👍🏽x", (0, 2), 2, "x"),
        ("❤\u{fe0f}x", (0, 2), 2, "x"),
        ("👨\u{200d}👩\u{200d}👧 界x", (0, 7), 5, "x"),
        ("👍🏽\tx", (0, 3), 6, "x"),
        ("long first\n界b", (1, 1), 2, "b"),
        ("long first\n界b", (1, 2), 3, " "),
    ] {
        let mut a = caret_app(text, at);
        let expected = (1 + cells, 17);
        let (b, caret) = caret_frame(&a, 60, 20);
        assert_eq!(caret, Some(expected), "{text:?} {at:?}");
        assert_eq!(b[expected].symbol(), under, "{text:?} {at:?}");
        assert!(cursor_blocks(&b).is_empty());
        a.insert_mode = false;
        let (b, caret) = caret_frame(&a, 60, 20);
        assert_eq!(cursor_blocks(&b), [expected], "{text:?} {at:?}");
        assert_eq!(b[expected].symbol(), under, "{text:?} {at:?}");
        assert_eq!(caret, None);
    }
}

#[test]
fn caret_stays_inside_a_scrolled_draft() {
    // Eighteen columns of a long line fit between the borders.
    let line: String = ('a'..='z').cycle().take(100).collect();
    let mut a = caret_app(&line, (0, 100));
    let (b, caret) = caret_frame(&a, 20, 20);
    assert_eq!(caret, Some((18, 17)));
    assert_eq!(b[(17, 17)].symbol(), "v");
    a.insert_mode = false;
    assert_eq!(cursor_blocks(&caret_frame(&a, 20, 20).0), [(18, 17)]);
    a.insert_mode = true;
    let jump = |a: &mut App, row, col| {
        let to = ratatui_textarea::CursorMove::Jump(row, col);
        a.draft_mut().text.move_cursor(to);
    };
    // Moving left inside the window keeps the scroll offset.
    jump(&mut a, 0, 90);
    let (b, caret) = caret_frame(&a, 20, 20);
    assert_eq!((caret, b[(8, 17)].symbol()), (Some((8, 17)), "m"));
    jump(&mut a, 0, 0);
    let (b, caret) = caret_frame(&a, 20, 20);
    assert_eq!((caret, b[(1, 17)].symbol()), (Some((1, 17)), "a"));

    let a = caret_app(&"界".repeat(50), (0, 50));
    let (b, caret) = caret_frame(&a, 20, 20);
    assert_eq!((caret, b[(16, 17)].symbol()), (Some((18, 17)), "界"));

    // The box shows eight of twelve lines.
    let lines: Vec<_> = (b'A'..=b'L').map(|c| char::from(c).to_string()).collect();
    let mut a = caret_app(&lines.join("\n"), (11, 0));
    for (row, y, first) in [(11, 27, "E"), (8, 24, "E"), (0, 20, "A")] {
        jump(&mut a, row, 0);
        let (b, caret) = caret_frame(&a, 20, 30);
        assert_eq!(caret, Some((1, y)), "row {row}");
        assert_eq!(b[(1, 20)].symbol(), first, "row {row}");
        assert_eq!(b[(1, y)].symbol(), lines[usize::from(row)]);
    }
}

#[test]
fn only_the_focused_draft_has_a_cursor_in_every_view() {
    for mode in ["console", "preview", "pinned"] {
        let mut a = app(json!({"subjects":[{"id":"s","title":"Project"}],
            "entries":[{"subject":"s","role":"You","text":"Question"}]}));
        press(&mut a, Char('i'));
        a.paste("parent");
        press(&mut a, Esc);
        if mode != "console" {
            a.open("s".into());
        }
        if mode == "pinned" {
            press(&mut a, Char('p'));
        }
        ctrl(&mut a, 'k');
        let (b, caret) = caret_frame(&a, 120, 40);
        let [(_, y)] = cursor_blocks(&b)[..] else {
            panic!("{mode}: a reader has one cursor and its draft none");
        };
        assert!(y < 30 && caret.is_none(), "{mode}");
        ctrl(&mut a, 'j');
        press(&mut a, Char('i'));
        a.paste(" 界XY");
        let (b, caret) = caret_frame(&a, 120, 40);
        let x = b.content.windows(2).position(|c| {
            let text = [c[0].symbol(), c[1].symbol()];
            text == ["X", "Y"]
        });
        let end = b.pos_of(x.unwrap() + 2);
        assert_eq!(caret, Some(end), "{mode}");
        assert!(cursor_blocks(&b).is_empty(), "{mode}");
        // The console draft stays visible below the preview.
        assert_eq!(b[(1, 37)].symbol() == "p", mode != "pinned", "{mode}");
        assert_eq!(end.1 == 37, mode != "preview", "{mode}");
        press(&mut a, Esc);
        let to = ratatui_textarea::CursorMove::Head;
        a.draft_mut().text.move_cursor(to);
        let (b, caret) = caret_frame(&a, 120, 40);
        assert_eq!(caret, None, "{mode}");
        let left = if mode == "preview" { end.0 - 5 } else { 1 };
        assert_eq!(cursor_blocks(&b), [(left, end.1)], "{mode}");
    }
}

#[test]
fn a_covered_draft_has_neither_caret_nor_block_in_insert() {
    let mut a = prompt_app(json!({"choices":["Core","Terminal"]}));
    let insert = |a: &mut App| {
        a.focus = Focus::Input;
        a.insert_mode = true;
    };
    let shown = |a: &App| {
        let (b, caret) = caret_frame(a, 100, 30);
        assert!(cursor_blocks(&b).is_empty());
        caret.is_some()
    };
    insert(&mut a);
    assert!(shown(&a));
    for overlay in ["Help", "Inbox", "Architect quota"] {
        a.overlay = overlay.into();
        assert!(!shown(&a), "{overlay}");
    }
    a.overlay.clear();
    a.shortcuts = Some(crate::shell::ShortcutMenu::Root);
    assert!(!shown(&a));
    a.shortcuts = None;
    a.recovery = Some(("run".into(), Value::Null, Value::Null));
    assert!(!shown(&a));
    a.recovery = None;
    assert!(shown(&a));
    a.insert_mode = false;
    keys(&mut a, " n");
    press(&mut a, Enter);
    assert!(a.prompt.is_some());
    insert(&mut a);
    a.overlay.clear();
    assert!(!shown(&a));
    a.prompt = None;
    assert!(shown(&a));
    // The mode alone is not enough while another pane has focus.
    a.focus = Focus::Tree;
    assert!(!shown(&a));
}

#[test]
fn mode_badge_fills_its_padding_and_keeps_the_row_text() {
    use crate::theme::ACCENT;
    let (blue, green, violet) = (
        Color::Rgb(0x7a, 0xa2, 0xf7),
        Color::Rgb(0x9e, 0xce, 0x6a),
        Color::Rgb(0xbb, 0x9a, 0xf7),
    );
    let check = |a: &App, start: &str, badge: u16, color: Color| {
        let row = bottom(a, 120);
        assert!(row.starts_with(start), "{row}");
        let (b, _) = caret_frame(a, 120, 40);
        for x in 0..badge {
            let cell = &b[(x, 39)];
            assert_eq!((cell.bg, cell.fg), (color, DARK_TEXT), "{start} {x}");
            assert!(cell.modifier.contains(Modifier::BOLD), "{start} {x}");
        }
        for x in badge..120 {
            let cell = &b[(x, 39)];
            assert_eq!(cell.bg, Color::Reset, "{start} {x}");
            assert!(!cell.modifier.contains(Modifier::BOLD), "{start} {x}");
        }
        b
    };
    let mut a = reading("one two");
    check(&a, " NORMAL  Reader  ● ", 8, blue);
    press(&mut a, Char('y'));
    let b = check(&a, " NORMAL y Reader  ● ", 8, blue);
    assert_eq!(b[(8, 39)].fg, ACCENT);
    press(&mut a, Esc);
    press(&mut a, Char('v'));
    check(&a, " VISUAL  Reader  ● ", 8, violet);
    press(&mut a, Esc);
    press(&mut a, Char('V'));
    check(&a, " VISUAL LINE  Reader  ● ", 13, violet);
    ctrl(&mut a, 'v');
    check(&a, " VISUAL BLOCK  Reader  ● ", 14, violet);
    press(&mut a, Esc);
    ctrl(&mut a, 'j');
    check(&a, " NORMAL  Draft  ● ", 8, blue);
    press(&mut a, Char('i'));
    check(&a, " INSERT  Draft  ● ", 8, green);
}

#[test]
fn mode_badge_translates_the_reader_and_the_draft_alike() {
    let mut a = reading("one two");
    crate::i18n::select(Some("zh-CN"));
    for expected in ["普通", "普通", "插入"] {
        let (b, _) = caret_frame(&a, 80, 40);
        let text: String = [1, 3].map(|x| b[(x, 39)].symbol()).concat();
        assert_eq!(text, expected);
        // A terminal colors both halves of a wide glyph like the first.
        for x in [0, 1, 3, 5] {
            assert_ne!(b[(x, 39)].bg, Color::Reset, "{expected} {x}");
        }
        assert_eq!(b[(6, 39)].bg, Color::Reset);
        ctrl(&mut a, 'j');
    }
    press(&mut a, Esc);
    ctrl(&mut a, 'k');
    for (key, expected) in [('v', "可视  阅读区"), ('V', "可视行  阅读区")] {
        press(&mut a, Char(key));
        let row = bottom(&a, 80).replace(' ', "");
        assert!(row.starts_with(&expected.replace(' ', "")), "{row}");
    }
    ctrl(&mut a, 'v');
    let row = bottom(&a, 80).replace(' ', "");
    assert!(row.starts_with("可视块阅读区"), "{row}");
    crate::i18n::select(None);
}

#[test]
fn a_narrow_window_clips_the_badge_and_keeps_the_caret_inside() {
    for (width, caret) in [(1, None), (2, None), (3, Some((1, 9))), (4, Some((2, 9)))] {
        // A wider window keeps the scroll offset of an earlier frame.
        let a = caret_app("abc", (0, 3));
        let (b, got) = caret_frame(&a, width, 12);
        assert_eq!(got, caret, "width {width}");
        for x in 0..width {
            assert_eq!(b[(x, 11)].bg, crate::theme::OK, "width {width}");
        }
    }
    for (width, blocks) in [(2, vec![]), (3, vec![(1, 9)]), (10, vec![(4, 9)])] {
        let mut a = caret_app("abc", (0, 3));
        a.insert_mode = false;
        let (b, _) = caret_frame(&a, width, 12);
        assert_eq!(cursor_blocks(&b), blocks, "width {width}");
        let filled = (0..width).filter(|x| b[(*x, 11)].bg == crate::theme::ACCENT);
        assert_eq!(filled.count(), usize::from(width.min(8)));
    }
}
