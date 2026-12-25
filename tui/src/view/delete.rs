//! The confirmation of a deletion: the conversation, what goes with it and
//! what stays. `client/deletion.js` lists the same facts in the same order.
use super::{App, clear_overlay, hints, panel};
use crate::i18n::tr;
use crate::markdown::wrap_plain_limited;
use crate::shell::{Step, items};
use crate::theme::*;
use crate::transcript::sanitize;
use ratatui::{prelude::*, widgets::Paragraph};
use serde_json::Value;

fn client(name: &str) -> &str {
    match name {
        "claude" => "Claude",
        "codex" => "Codex",
        "agy" => "AGY",
        other => other,
    }
}

/// The clients with such a session and its number, or nothing.
fn sessions(preview: &Value, kind: &str) -> Option<String> {
    let clients: Vec<_> = items(&preview["sessions"]["clients"])
        .iter()
        .filter_map(|c| {
            let count = c[kind].as_u64().filter(|n| *n > 0)?;
            Some(format!("{} {count}", client(c["client"].as_str()?)))
        })
        .collect();
    (!clients.is_empty()).then(|| clients.join(" · "))
}

/// How the user can go on. The daemon gives the reason.
fn reason(blocked: &str) -> &'static str {
    match blocked {
        "active" => tr("Work is in progress. Close this and press x twice to stop it."),
        "uncertain" => {
            tr("The outcome of the last work is unknown. Open the conversation and press Space r.")
        }
        "rotating" => tr("A session rotation is pending. Try again when it has finished."),
        _ => tr("A worktree operation or another deletion is in progress. Try again."),
    }
}

/// Wrap below the first character of the text, not below its mark.
fn item(lines: &mut Vec<Line<'static>>, mark: &str, text: &str, width: usize, color: Color) {
    let indent = Line::from(mark).width();
    for (i, part) in wrap_plain_limited(text, width.saturating_sub(indent).max(1), usize::MAX)
        .into_iter()
        .enumerate()
    {
        let head = if i == 0 {
            mark.to_owned()
        } else {
            " ".repeat(indent)
        };
        lines.push(format!("{head}{part}").fg(color).into());
    }
}

fn content(app: &App, width: usize) -> Vec<Line<'static>> {
    let Some(d) = &app.deletion.dialog else {
        return vec![];
    };
    let p = &d.preview;
    let mut lines = vec![];
    let subject = items(&app.data["subjects"])
        .iter()
        .find(|s| s["id"] == d.subject);
    let cwd = subject.and_then(|s| s["cwd"].as_str()).unwrap_or_default();
    let title = p["title"].as_str().unwrap_or(app.title(&d.subject));
    item(&mut lines, "", &sanitize(title), width, FG);
    for line in &mut lines {
        *line = line.clone().bold();
    }
    item(
        &mut lines,
        "",
        &sanitize(p["cwd"].as_str().unwrap_or(cwd)),
        width,
        MUTED,
    );
    let warning = d
        .blocked()
        .map(|b| reason(b).to_owned())
        .or_else(|| d.note.clone());
    if let Some(text) = &warning {
        lines.push(Line::default());
        item(&mut lines, "", &sanitize(text), width, WARN);
    }
    if !p["stamp"].is_string() {
        if matches!(d.step, Step::Loading(_)) {
            lines.push(Line::default());
            lines.push(tr("Loading…").fg(MUTED).into());
        }
        return lines;
    }
    let external = sessions(p, "adopted")
        .map(|text| format!("{} · {text}", tr("Sessions opened outside Aeolus")));
    lines.push(Line::default());
    lines.push(tr("Will be deleted").fg(DANGER).bold().into());
    let mut gone = vec![tr("Messages, runs and results").to_owned()];
    if let Some(n) = p["waiting"].as_u64().filter(|n| *n > 0) {
        gone.push(format!("{} · {n}", tr("Waiting messages and questions")));
    }
    if let Some(text) = sessions(p, "created") {
        gone.push(format!("{} · {text}", tr("Native sessions")));
    }
    gone.extend(external.clone().filter(|_| d.adopted));
    for text in &gone {
        item(&mut lines, "· ", text, width, FG);
    }
    lines.push(Line::default());
    lines.push(tr("Will stay").fg(OK).bold().into());
    let mut kept = vec![tr("Project directory and Git history").to_owned()];
    kept.extend(external.filter(|_| !d.adopted));
    if let Some(text) = sessions(p, "unsupported") {
        kept.push(format!(
            "{} · {text}",
            tr("Sessions that their client cannot delete")
        ));
    }
    for text in &kept {
        item(&mut lines, "· ", text, width, FG);
    }
    let worktrees = items(&p["worktrees"]);
    if !worktrees.is_empty() {
        item(&mut lines, "· ", tr("Worktrees with local work"), width, FG);
        for w in worktrees {
            let text = format!(
                "{} · {}",
                w["path"].as_str().unwrap_or_default(),
                w["branch"].as_str().unwrap_or_default()
            );
            item(&mut lines, "    ", &sanitize(&text), width, MUTED);
        }
    }
    if d.blocked().is_some() {
        return lines;
    }
    lines.push(Line::default());
    if d.offered() > 0 {
        let mark = if d.adopted { "a [x] " } else { "a [ ] " };
        item(
            &mut lines,
            mark,
            tr("Also delete sessions opened outside Aeolus"),
            width,
            ACCENT,
        );
    }
    lines.push(tr("This cannot be undone.").fg(MUTED).into());
    lines
}

pub(super) fn draw(f: &mut Frame, app: &App, middle: Rect) {
    let Some(d) = &app.deletion.dialog else {
        return;
    };
    let width = middle.width.min(78);
    // The border and one blank cell on each side.
    let lines = content(app, usize::from(width.saturating_sub(4)));
    let rows = u16::try_from(lines.len() + 2).unwrap_or(u16::MAX);
    let rect = middle.centered(Constraint::Length(width), Constraint::Max(rows));
    let keys = match d.step {
        Step::Sending => vec![tr("Deleting…"), tr("Esc close")],
        Step::Ready if d.confirmable() => vec![tr("Y delete"), tr("Esc cancel")],
        _ if d.reloadable() => vec![tr("r check again"), tr("Esc close")],
        _ => vec![tr("Esc close")],
    };
    let hint = hints::fit(&keys, usize::from(width.saturating_sub(4)));
    let mut block = panel(tr(crate::shell::DELETION), true)
        .title_bottom(Line::from(format!(" {hint} ").fg(MUTED)).right_aligned());
    let inner = block.inner(rect).inner(Margin::new(1, 0));
    let page = usize::from(inner.height);
    let end = lines.len().saturating_sub(page);
    let top = d.scroll.min(end);
    if end > 0 {
        block = block.title_bottom(
            Line::from(format!(" PgUp/PgDn {}/{} ", top + page, lines.len()).fg(WARN))
                .left_aligned(),
        );
    }
    d.page.set(page.saturating_sub(1).max(1));
    d.end.set(end);
    // An answer needs the end of exactly this preview on the screen.
    if d.step == Step::Ready && top == end && page > 0 {
        d.seen.set(true);
    }
    clear_overlay(f, rect);
    f.render_widget(block, rect);
    f.render_widget(
        Paragraph::new(lines.into_iter().skip(top).take(page).collect::<Vec<_>>()),
        inner,
    );
}
