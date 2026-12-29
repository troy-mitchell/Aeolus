mod terminal;
use aeolus_tui::{daemon, shell, view};
use ratatui::crossterm::event::{self, Event, KeyEventKind};
use std::{sync::mpsc, time::Duration};
fn select_pane(direction: shell::PaneDirection) -> std::io::Result<()> {
    use std::process::{Command, Stdio};
    let Some(pane) = std::env::var_os("TMUX_PANE").filter(|_| std::env::var_os("TMUX").is_some())
    else {
        return Ok(());
    };
    let flag = match direction {
        shell::PaneDirection::Left => "-L",
        shell::PaneDirection::Right => "-R",
    };
    let result = Command::new("tmux")
        .args(["select-pane", "-t"])
        .arg(pane)
        .arg(flag)
        .stdin(Stdio::null())
        .output()?;
    if !result.status.success() {
        return Err(std::io::Error::other(
            String::from_utf8_lossy(&result.stderr).trim().to_owned(),
        ));
    }
    Ok(())
}

// tmux can draw a detached or hidden pane without ever reporting focus
// changes. A failed query must neither acknowledge messages nor stall
// the display. Only an explicit pane mode suspends background draws.
#[derive(Default)]
struct Pane {
    visible: bool,
    in_mode: bool,
}

fn pane_state() -> Pane {
    let Some(pane) = std::env::var_os("TMUX_PANE") else {
        return Pane::default();
    };
    let Ok(output) = std::process::Command::new("tmux")
        .args(["display-message", "-p", "-t"])
        .arg(pane)
        .arg("#{pane_active} #{window_active} #{session_attached} #{pane_in_mode}")
        .stdin(std::process::Stdio::null())
        .output()
    else {
        return Pane::default();
    };
    let status = String::from_utf8_lossy(&output.stdout);
    if output.status.success()
        && let [active, window, clients, mode] =
            status.split_whitespace().collect::<Vec<_>>().as_slice()
    {
        return Pane {
            visible: *active == "1"
                && *window == "1"
                && *mode == "0"
                && clients.parse::<usize>().is_ok_and(|n| n > 0),
            in_mode: *mode == "1",
        };
    }
    Pane::default()
}

// Terminals may send cursor keys or explicit wheel events. Use the same
// reader motion without taking over native mouse selection and copy.
fn reader_wheel(event: &Event, app: &shell::App) -> Option<event::KeyEvent> {
    let Event::Mouse(mouse) = event else {
        return None;
    };
    if app.focus != shell::Focus::Read
        || app.insert_mode
        || !app.overlay.is_empty()
        || app.shortcuts.is_some()
        || !mouse.modifiers.is_empty()
    {
        return None;
    }
    let code = match mouse.kind {
        event::MouseEventKind::ScrollDown => event::KeyCode::Down,
        event::MouseEventKind::ScrollUp => event::KeyCode::Up,
        _ => return None,
    };
    Some(event::KeyEvent::new(code, event::KeyModifiers::NONE))
}

// Only adjacent, plain reader motions share a draw. Keep edit, focus and
// command boundaries in order even when a terminal sends one large burst.
fn motion(event: &Event, app: &shell::App) -> bool {
    if reader_wheel(event, app).is_some() {
        return true;
    }
    matches!(event, Event::Key(k)
        if k.kind != KeyEventKind::Release && ((k.modifiers.is_empty()
        && matches!(k.code,event::KeyCode::Char('j'|'k')|event::KeyCode::Down|event::KeyCode::Up))
        || ((k.modifiers-event::KeyModifiers::SHIFT).is_empty() && matches!(k.code,event::KeyCode::Char('J'|'K')))))
        && app.focus == shell::Focus::Read
        && app.overlay.is_empty()
        && app.shortcuts.is_none()
        && !app.insert_mode
}

fn main() -> std::io::Result<()> {
    let mut terminal = terminal::init()?;
    let result = (|| {
        ratatui::crossterm::execute!(
            std::io::stdout(),
            event::EnableBracketedPaste,
            event::EnableFocusChange
        )?;
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || daemon::listen(tx));
        let mut app = shell::App::default();
        if let Some(socket) = std::env::var_os("AEOLUS_SOCKET")
            && let Some(state) = std::path::Path::new(&socket).parent()
        {
            app.enable_drafts(state);
        }
        app.open("main".into());
        let (quota_tx, quota_rx) = mpsc::channel();
        let (activity_tx, activity_rx) = mpsc::channel();
        let (live_tx, live_rx) = mpsc::channel();
        let (read_tx, read_rx) = mpsc::channel::<(String, serde_json::Value)>();
        let (failed_tx, failed_rx) = mpsc::channel();
        std::thread::spawn(move || {
            for (path, body) in read_rx {
                if let Err(e) = daemon::request(&path, Some(body)) {
                    let _ = failed_tx.send((path, matches!(e, daemon::Failure::Rejected(_))));
                }
            }
        });
        let (change_tx, change_rx) = mpsc::channel();
        let (deletion_tx, deletion_rx) = mpsc::channel();
        let (archive_tx, archive_rx) = mpsc::channel();
        let (listing_tx, listing_rx) = mpsc::channel();
        // Pane checks can block on the tmux server. Keep at most one in
        // flight and never apply a positive result to a newer draw.
        let tmux = std::env::var_os("TMUX").is_some();
        let (check_tx, check_rx) = mpsc::channel::<u64>();
        let (pane_tx, pane_rx) = mpsc::channel();
        if tmux {
            std::thread::spawn(move || {
                for frame in check_rx {
                    if pane_tx.send((frame, pane_state())).is_err() {
                        break;
                    }
                }
            });
        }
        let mut frame = 0u64;
        let mut checking = false;
        let mut checked = None::<std::time::Instant>;
        let mut pane_mode = false;
        let mut pending = None;
        let mut redraw = true;
        let mut clock = std::time::Instant::now();
        loop {
            let pane = pane_rx.try_recv().ok();
            if let Some((_, state)) = &pane {
                checking = false;
                redraw |= pane_mode && !state.in_mode;
                pane_mode = state.in_mode;
            }
            let mut background = false;
            let seconds = matches!(app.overlay.as_str(), "Architect quota" | "Inbox")
                || app.feed
                || app.draft().details_open()
                || app.clock_visible(app.current());
            // The times in Subjects have no seconds.
            let tick = Duration::from_secs(if seconds { 1 } else { 30 });
            if !app.selecting() && (seconds || app.tree_open) && clock.elapsed() >= tick {
                background = true;
                clock = std::time::Instant::now();
            }
            for v in rx.try_iter() {
                background = true;
                if v.is_null() {
                    app.disconnected()
                } else {
                    app.online = true;
                    app.update_snapshot(v);
                }
            }
            for (path, refused) in failed_rx.try_iter() {
                app.read_failed(&path, refused, std::time::Instant::now())
            }
            // Bound the work handed to the receipt thread per input cycle.
            for _ in 0..16 {
                let Some(command) = app.take_batch_read() else {
                    break;
                };
                let _ = read_tx.send(command);
            }
            if let Ok(result) = change_rx.try_recv() {
                app.receive_disposition(result);
                background = true;
            }
            if let Some((path, body)) = app.take_disposition() {
                let sender = change_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send(daemon::call(&path, Some(body)));
                });
            }
            // The daemon inspects worktrees with Git before it answers.
            while let Ok((number, result)) = deletion_rx.try_recv() {
                app.receive_deletion(number, result);
                background = true;
            }
            if let Some((number, path, body)) = app.take_deletion() {
                let sender = deletion_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send((number, daemon::request(&path, body)));
                });
            }
            while let Ok((number, result)) = archive_rx.try_recv() {
                app.receive_archive(number, result);
                background = true;
            }
            while let Some((number, path, body)) = app.take_archive() {
                let sender = archive_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send((number, daemon::request(&path, body)));
                });
            }
            while let Ok((number, result)) = listing_rx.try_recv() {
                app.receive_listing(number, result);
                background = true;
            }
            if let Some((number, path, body)) = app.take_listing() {
                let sender = listing_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send((number, daemon::request(&path, body)));
                });
            }
            while app.poll_quota(std::time::Instant::now()) {
                let path = app.quota_path().to_owned();
                background |= app.overlay == "Architect quota";
                let sender = quota_tx.clone();
                std::thread::spawn(move || {
                    let result = daemon::call(&path, None);
                    let _ = sender.send((path, result));
                });
            }
            while let Ok((path, result)) = quota_rx.try_recv() {
                app.receive_quota_for(&path, result, std::time::Instant::now());
                background |= app.overlay == "Architect quota";
            }
            // Do not poll stale attempts. Outstanding detail responses are
            // bounded by the in-flight slots and checked against the resumed
            // snapshot before they can affect any panels.
            if !app.selecting() {
                for (run_id, seq) in app.poll_activity() {
                    let sender = activity_tx.clone();
                    std::thread::spawn(move || {
                        let path = format!("runs/{run_id}/activity");
                        let _ = sender.send((run_id, seq, daemon::call(&path, None)));
                    });
                }
                while let Ok((run_id, seq, result)) = activity_rx.try_recv() {
                    app.receive_activity(run_id, seq, result);
                    background |= app.feed || app.draft().details_open();
                }
            }
            // Read what the console is doing only while it can be seen. The
            // answer is drawn with the next step of the sign.
            let now = std::time::Instant::now();
            for result in live_rx.try_iter() {
                app.receive_live(result, now);
            }
            if !pane_mode && app.poll_live(now) {
                let sender = live_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send(daemon::call("live", None));
                });
            }
            // Keep consuming replies during a selection. Only local input
            // (including resize) needs a draw until the selection ends.
            redraw |= background && !app.selecting() && !pane_mode;
            // The sign moves with each turn of this loop. It covers no reply,
            // so a pane check of the frame before remains valid.
            let moving = app.working() && !pane_mode;
            if let Some(direction) = app.pane_move.take()
                && let Err(e) = select_pane(direction)
            {
                app.info = format!("tmux pane switch failed · {e}");
            }
            if let Some(text) = app.clipboard.take()
                && let Err(e) = aeolus_tui::clipboard::send(&text)
            {
                app.info = format!("Clipboard write failed · {e}");
            }
            if redraw || moving {
                terminal.draw(|f| {
                    app.narrow = f.area().width < 100;
                    view::render_frame(f, &app)
                })?;
                frame = frame.wrapping_add(redraw.into());
                app.drawn(frame);
                if !app.has_reads() {
                    app.observe_frame(std::time::Instant::now(), false);
                }
                redraw = false;
            }
            let now = std::time::Instant::now();
            let seen = if !tmux {
                Some((frame, true))
            } else {
                pane.map(|(seq, state)| (seq, state.visible))
            };
            let reads = app.has_reads();
            if reads && let Some((seq, ok)) = seen {
                app.pane_seen(now, seq, frame, ok);
                while let Some(command) = app.take_read() {
                    let _ = read_tx.send(command);
                }
            }
            // Reuse the asynchronous receipt check for live updates. No
            // extra process per keystroke or timer in a quiet pane.
            let interval = Duration::from_millis(if reads { 120 } else { 500 });
            if tmux
                && !checking
                && (reads || pane_mode || background || moving)
                && checked.is_none_or(|t| now.duration_since(t) >= interval)
            {
                checking = check_tx.send(frame).is_ok();
                checked = Some(now);
            }
            if pending.is_none() && !event::poll(Duration::from_millis(120))? {
                continue;
            }
            let mut input = match pending.take() {
                Some(e) => e,
                None => event::read()?,
            };
            let started = std::time::Instant::now();
            for count in 1..=64 {
                let batch = motion(&input, &app);
                let menu = app.shortcuts;
                redraw = true;
                if let Some(key) = reader_wheel(&input, &app) {
                    input = Event::Key(key);
                }
                match input {
                    Event::Key(k) if k.kind != KeyEventKind::Release && app.key(k) => return Ok(()),
                    Event::Paste(s) => app.paste(&s),
                    Event::FocusLost => app.set_blurred(true),
                    Event::FocusGained => app.set_blurred(false),
                    _ => {}
                }
                // If Space opened the menu and a command is already queued,
                // paint its result directly. Never wait for the second key.
                let opened = menu.is_none() && app.shortcuts.is_some();
                if (!opened && (!batch || started.elapsed() >= Duration::from_millis(3)))
                    || count == 64
                    || !event::poll(Duration::ZERO)?
                {
                    break;
                }
                input = event::read()?;
                let shortcut = opened
                    && matches!(&input, Event::Key(k)
                    if k.kind == KeyEventKind::Press && k.modifiers.is_empty());
                if !shortcut && !motion(&input, &app) {
                    pending = Some(input);
                    break;
                }
            }
        }
    })();
    let _ = ratatui::crossterm::execute!(
        std::io::stdout(),
        event::DisableFocusChange,
        event::DisableBracketedPaste
    );
    terminal::restore();
    result
}

#[test]
fn wheel_never_moves_a_draft_or_a_background_reader() {
    use event::{KeyCode, KeyModifiers, MouseEvent, MouseEventKind::*};
    let mut app = shell::App::default();
    app.open("main".into());
    let mouse = |kind| {
        Event::Mouse(MouseEvent {
            kind,
            column: 4,
            row: 4,
            modifiers: KeyModifiers::NONE,
        })
    };
    assert!(reader_wheel(&mouse(ScrollDown), &app).is_none());
    app.focus = shell::Focus::Read;
    assert_eq!(
        reader_wheel(&mouse(ScrollDown), &app).unwrap().code,
        KeyCode::Down
    );
    assert_eq!(
        reader_wheel(&mouse(ScrollUp), &app).unwrap().code,
        KeyCode::Up
    );
    assert!(reader_wheel(&mouse(Moved), &app).is_none());
    app.overlay = "Inbox".into();
    assert!(reader_wheel(&mouse(ScrollUp), &app).is_none());
}

#[test]
fn batch_only_unmodified_reader_motions() {
    use event::{KeyCode::Char, KeyEvent, KeyModifiers};
    let mut app = shell::App::default();
    app.open("main".into());
    let key = |c| Event::Key(KeyEvent::new(Char(c), KeyModifiers::NONE));
    assert!(!motion(&key('j'), &app));
    app.focus = shell::Focus::Read;
    assert!(motion(&key('j'), &app) && motion(&key('k'), &app));
    assert!(!motion(
        &Event::Key(KeyEvent::new(Char('j'), KeyModifiers::CONTROL)),
        &app
    ));
    assert!(motion(&key('J'), &app));
    assert!(motion(
        &Event::Key(KeyEvent::new(Char('K'), KeyModifiers::SHIFT)),
        &app
    ));
    assert!(!motion(&Event::FocusLost, &app) && !motion(&key('i'), &app));
    app.overlay = "Inbox".into();
    assert!(!motion(&key('k'), &app));
}
