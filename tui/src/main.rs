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

fn main() -> std::io::Result<()> {
    let mut terminal = ratatui::init();
    let result = (|| {
        ratatui::crossterm::execute!(std::io::stdout(), event::EnableBracketedPaste)?;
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
        std::thread::spawn(move || {
            for (path, body) in read_rx {
                // A failed read leaves the notice pending on the next snapshot.
                let _ = daemon::call(&path, Some(body));
            }
        });
        let mut redraw = true;
        let mut clock = std::time::Instant::now();
        loop {
            if clock.elapsed() >= Duration::from_secs(1)
                && (matches!(app.overlay.as_str(), "Architect quota" | "Inbox")
                    || app.feed
                    || app.draft().details
                    || app.active(app.current()).is_some())
            {
                redraw = true;
                clock = std::time::Instant::now();
            }
            for v in rx.try_iter() {
                redraw = true;
                app.online = !v.is_null();
                if app.online {
                    app.update_snapshot(v);
                }
            }
            if app.poll_quota(std::time::Instant::now()) {
                let path = if std::mem::take(&mut app.quota_manual) {
                    "quota"
                } else {
                    "quota?poll=1"
                };
                let sender = quota_tx.clone();
                std::thread::spawn(move || {
                    let _ = sender.send(daemon::call(path, None));
                });
            }
            if let Ok(result) = quota_rx.try_recv() {
                app.receive_quota(result, std::time::Instant::now());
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
                redraw |= app.feed || app.draft().details;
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
                    view::render(f, &app)
                })?;
                if let Some(command) = app.take_read() {
                    let _ = read_tx.send(command);
                }
                redraw = false;
            }
            if event::poll(Duration::from_millis(120))? {
                redraw = true;
                match event::read()? {
                    Event::Key(k) if k.kind != KeyEventKind::Release && app.key(k) => break,
                    Event::Paste(s) => app.paste(&s),
                    _ => {}
                }
            }
        }
        Ok(())
    })();
    let _ = ratatui::crossterm::execute!(std::io::stdout(), event::DisableBracketedPaste);
    ratatui::restore();
    result
}
