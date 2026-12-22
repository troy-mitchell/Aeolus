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
// changes. Check its visibility only when a completed frame has receipts.
fn visible_pane() -> bool {
    if std::env::var_os("TMUX").is_none() {
        return true;
    }
    let Some(pane) = std::env::var_os("TMUX_PANE") else {
        return false;
    };
    let Ok(output) = std::process::Command::new("tmux")
        .args(["display-message", "-p", "-t"])
        .arg(pane)
        .arg("#{pane_active} #{window_active} #{session_attached} #{pane_in_mode}")
        .stdin(std::process::Stdio::null())
        .output()
    else {
        return false;
    };
    let status = String::from_utf8_lossy(&output.stdout);
    output.status.success()
        && matches!(status.split_whitespace().collect::<Vec<_>>().as_slice(),
        ["1","1",clients,"0"] if clients.parse::<usize>().is_ok_and(|n|n>0))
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
        let (read_tx, read_rx) = mpsc::channel::<(String, serde_json::Value)>();
        let (failed_tx, failed_rx) = mpsc::channel();
        std::thread::spawn(move || {
            for (path, body) in read_rx {
                if daemon::call(&path, Some(body)).is_err() {
                    let _ = failed_tx.send(path);
                }
            }
        });
        let (change_tx, change_rx) = mpsc::channel();
        // Pane checks can block on the tmux server. Keep at most one in
        // flight and never apply a positive result to a newer draw.
        let tmux = std::env::var_os("TMUX").is_some();
        let (check_tx, check_rx) = mpsc::channel::<u64>();
        let (pane_tx, pane_rx) = mpsc::channel();
        if tmux {
            std::thread::spawn(move || {
                for frame in check_rx {
                    if pane_tx.send((frame, visible_pane())).is_err() {
                        break;
                    }
                }
            });
        }
        let mut frame = 0u64;
        let mut checking = false;
        let mut checked = None::<std::time::Instant>;
        let mut pending = None;
        let mut redraw = true;
        let mut clock = std::time::Instant::now();
        loop {
            if clock.elapsed() >= Duration::from_secs(1)
                && (matches!(app.overlay.as_str(), "Architect quota" | "Inbox")
                    || app.feed
                    || app.draft().details_open()
                    || app.clock_visible(app.current()))
            {
                redraw = true;
                clock = std::time::Instant::now();
            }
            for v in rx.try_iter() {
                redraw = true;
                if v.is_null() {
                    app.disconnected()
                } else {
                    app.online = true;
                    app.update_snapshot(v);
                }
            }
            for path in failed_rx.try_iter() {
                app.read_failed(&path)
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
                redraw = true;
            }
            if let Some((path, body)) = app.take_disposition() {
                let sender = change_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send(daemon::call(&path, Some(body)));
                });
            }
            while app.poll_quota(std::time::Instant::now()) {
                let path = app.quota_path().to_owned();
                redraw |= app.overlay == "Architect quota";
                let sender = quota_tx.clone();
                std::thread::spawn(move || {
                    let result = daemon::call(&path, None);
                    let _ = sender.send((path, result));
                });
            }
            while let Ok((path, result)) = quota_rx.try_recv() {
                app.receive_quota_for(&path, result, std::time::Instant::now());
                redraw |= app.overlay == "Architect quota";
            }
            for (run_id, seq) in app.poll_activity() {
                let sender = activity_tx.clone();
                std::thread::spawn(move || {
                    let path = format!("runs/{run_id}/activity");
                    let _ = sender.send((run_id, seq, daemon::call(&path, None)));
                });
            }
            while let Ok((run_id, seq, result)) = activity_rx.try_recv() {
                app.receive_activity(run_id, seq, result);
                redraw |= app.feed || app.draft().details_open();
            }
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
            if redraw {
                terminal.draw(|f| {
                    app.narrow = f.area().width < 100;
                    view::render_frame(f, &app)
                })?;
                frame = frame.wrapping_add(1);
                if !app.has_reads() {
                    app.observe_frame(std::time::Instant::now(), false);
                }
                redraw = false;
            }
            let now = std::time::Instant::now();
            let visible = if !tmux {
                Some(true)
            } else if let Ok((seq, visible)) = pane_rx.try_recv() {
                checking = false;
                if !visible || seq == frame {
                    Some(visible)
                } else {
                    None
                }
            } else {
                None
            };
            if app.has_reads() {
                if let Some(ok) = visible {
                    app.observe_frame(now, ok);
                    while let Some(command) = app.take_read() {
                        let _ = read_tx.send(command);
                    }
                }
                if tmux
                    && !checking
                    && checked.is_none_or(|t| now.duration_since(t) >= Duration::from_millis(120))
                {
                    checking = check_tx.send(frame).is_ok();
                    checked = Some(now);
                }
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
    ratatui::restore();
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
