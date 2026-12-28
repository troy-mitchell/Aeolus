mod parallel;
mod progress;
pub(crate) use progress::fit_spans;
mod subagents;
pub(crate) mod timeline;
pub(crate) use parallel::{claims, parallel_lines};
use subagents::live_children;
pub(crate) use subagents::subagent_lines;
pub(crate) mod work;

use crate::i18n::tr;
use crate::{
    markdown,
    shell::{App, items},
    theme::*,
};
use ratatui::prelude::*;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};
use unicode_width::UnicodeWidthStr;

type Lines = Vec<Line<'static>>;
// Strip terminal escape sequences and control characters from untrusted
// single-line display text such as reasons, progress tails or error strings.
pub(crate) fn sanitize(s: &str) -> String {
    let mut out = String::with_capacity(s.len().min(256));
    let mut chars = s.chars().peekable();
    let mut space = false;
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    chars.next();
                    for n in chars.by_ref() {
                        if ('@'..='~').contains(&n) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(n) = chars.next() {
                        if n == '\x07' || (n == '\x1b' && chars.peek() == Some(&'\\')) {
                            if n == '\x1b' {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
            continue;
        }
        if c.is_control() || c == '\u{0085}' || c == '\u{2028}' || c == '\u{2029}' {
            if !out.is_empty() {
                space = true;
            }
            continue;
        }
        if c.is_whitespace() {
            if !out.is_empty() {
                space = true;
            }
            continue;
        }
        if space {
            out.push(' ');
            space = false;
        }
        out.push(c);
    }
    out
}

pub(crate) fn truncate(s: &str, max: usize) -> String {
    let clean = sanitize(s);
    let mut iter = clean.chars();
    let prefix: String = iter.by_ref().take(max).collect();
    if iter.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

// Exact UTC timestamp (`YYYY-MM-DD HH:MM UTC`) from Unix milliseconds.
pub(crate) fn utc_time(ms: u64) -> String {
    let secs = ms / 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02} {hour:02}:{min:02} UTC")
}

pub(crate) fn span_precise(ms: u64) -> String {
    let s = ms / 1000;
    let (days, hours, minutes, seconds) = (s / 86400, s / 3600 % 24, s / 60 % 60, s % 60);
    match s {
        0..60 => format!("{seconds}s"),
        60..3600 => format!("{minutes}m {seconds}s"),
        3600..86400 => format!("{hours}h {minutes}m {seconds}s"),
        _ => format!("{days}d {hours}h {minutes}m {seconds}s"),
    }
}

fn message(lines: &mut Lines, role: &str, text: &str, color: Color) {
    lines.push(Line::from(format!(" {}", tr(role)).fg(color)));
    for l in text.lines() {
        lines.push(Line::from(format!(" {l}").fg(FG)))
    }
    lines.push(Line::default());
}
fn reply(lines: &mut Lines, app: &App, e: &Value, mirror: bool) {
    let raw = e["role"].as_str().unwrap_or("You");
    let mut label = tr(raw).to_owned();
    let mut color = if raw == "You" { ACCENT } else { WARN };
    if e["pendingAnswer"] == true {
        let run = items(&app.data["runs"])
            .iter()
            .find(|r| r["id"] == e["run"] && r["subject"] == e["subject"]);
        let state = match run.and_then(|r| r["status"].as_str()) {
            Some("queued") => tr("queued"),
            Some("running") => tr("working · receipt pending"),
            Some("waiting_quota") => tr("waiting for quota"),
            _ => tr("receipt pending"),
        };
        label.push_str(" · ");
        label.push_str(if app.online {
            state
        } else {
            tr("offline · receipt pending")
        });
        color = CURSOR;
    }
    if mirror && let Some(id) = e["subject"].as_str() {
        label.push_str(" → ");
        label.push_str(&sanitize(app.title(id)));
    }
    message(lines, &label, e["text"].as_str().unwrap_or_default(), color);
}
// Reuse parsed message bodies across snapshots and changing activity labels.
// Bound both the number of entries and the total retained source and spans.
#[derive(Default)]
pub(crate) struct Bodies {
    items: HashMap<(String, usize), (String, Lines)>,
    cost: usize,
}
impl Bodies {
    fn lines(&mut self, e: &Value, width: usize) -> Lines {
        let text = e["text"].as_str().unwrap_or_default();
        let spoken = (e["role"] == "Console").then(|| crate::archive::written(text));
        let text = spoken.as_deref().unwrap_or(text);
        let key = e["id"].as_str().map(|id| (id.to_owned(), width));
        if let Some((saved, lines)) = key.as_ref().and_then(|k| self.items.get(k))
            && saved == text
        {
            return lines.clone();
        }
        let lines = crate::markdown::logical(text, width, &Theme::default());
        let cost = text.len()
            + lines
                .iter()
                .map(|l| {
                    std::mem::size_of_val(l)
                        + l.spans
                            .iter()
                            .map(|s| std::mem::size_of_val(s) + s.content.len())
                            .sum::<usize>()
                })
                .sum::<usize>();
        const LIMIT: usize = 8 * 1024 * 1024;
        if let Some(key) = key
            && cost <= LIMIT
        {
            if self.cost + cost > LIMIT || self.items.len() >= 512 {
                self.items.clear();
                self.cost = 0;
            }
            self.items.insert(key, (text.to_owned(), lines.clone()));
            self.cost += cost;
        }
        lines
    }
}
fn entry(lines: &mut Lines, app: &App, e: &Value, width: usize) {
    let role = e["role"].as_str().unwrap_or_default();
    let kind = e["kind"].as_str();
    if role == "You" && e["pendingAnswer"] == true {
        reply(lines, app, e, false);
        return;
    }
    // Keep the original report syntax and link destinations available for copying.
    if matches!(kind, Some("assignment" | "job_result")) {
        message(lines, role, e["text"].as_str().unwrap_or_default(), OK);
        return;
    }
    if kind == Some("status") {
        let color = match role {
            "Error" | "Needs review" | "Not delivered" | "Rotation failed" => DANGER,
            _ => MUTED,
        };
        message(lines, role, e["text"].as_str().unwrap_or_default(), color);
        return;
    }
    if e["architect"].is_null()
        && matches!(
            role,
            "You"
                | "Error"
                | "Needs review"
                | "Not delivered"
                | "Delegated task"
                | "Aeolus"
                | "Supervision"
                | "Rotation failed"
                | "Quota"
                | "Delegation"
                | "Architect handoff"
        )
    {
        message(
            lines,
            role,
            e["text"].as_str().unwrap_or_default(),
            match role {
                "You" => ACCENT,
                "Error" | "Needs review" | "Not delivered" | "Rotation failed" => DANGER,
                "Supervision" => WARN,
                "Aeolus" | "Quota" | "Delegation" | "Architect handoff" => MUTED,
                _ => OK,
            },
        );
        return;
    }
    let role = if let Some(adapter) = e["architect"].as_str() {
        let author = architect_name(adapter);
        if e["subject"] == "main" {
            format!("{} · {author}", sanitize(role))
        } else {
            author
        }
    } else {
        role.to_owned()
    };
    lines.push(Line::from(format!(" {}", tr(&role)).fg(OK)));
    lines.extend(
        app.markdown
            .borrow_mut()
            .lines(e, width)
            .into_iter()
            .map(|mut line| {
                line.spans.insert(0, Span::raw(" "));
                line
            }),
    );
    lines.push(Line::default());
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Message {
    Prompt(usize),
    Entry(usize),
    // Preview only. Never contributes to continuous read coverage.
    Excerpt(usize),
    Card(usize),
    Input(usize),
    Run(usize),
    Summary,
    Preview(usize),
    System,
}
pub type Starts = Vec<(usize, Message)>;
/// The console, and where the blocks are that change by themselves.
pub(crate) fn stage(app: &App, width: usize) -> (Lines, Starts, Vec<work::Block>) {
    let mut blocks = vec![];
    let (mut lines, mut starts) = if let Some(turns) = app.data["timeline"].as_array() {
        timeline::render(app, width, turns, &mut blocks)
    } else {
        legacy_stage(app, width, &mut blocks)
    };
    if app.data["mainstage"] == false {
        starts.push((lines.len(), Message::System));
        lines.push(Line::from(
            tr(" Console disabled. Run aeolus setup console.").fg(WARN),
        ));
        lines.push(Line::from(
            tr(" Check aeolus doctor. Restart the daemon when idle.").fg(ACCENT),
        ));
    }
    (lines, starts, blocks)
}

fn exchange_status(x: &Value) -> Option<&'static str> {
    match (x["kind"].as_str(), x["status"].as_str()) {
        (Some("failed"), _) | (_, Some("failed")) => Some(tr("Failed")),
        (Some("interrupted"), _) | (_, Some("interrupted")) => Some(tr("Interrupted")),
        (_, Some(status @ ("queued" | "running"))) => Some(crate::live::receipt(status)),
        (_, Some("unknown" | "uncertain")) => Some(tr("Needs review")),
        (_, Some("waiting")) => Some(tr("Waiting for reply")),
        (_, Some("waiting_quota")) => Some(tr("Waiting for quota")),
        _ => None,
    }
}

// Preserve the older wire format when only the terminal has been upgraded.
fn legacy_stage(app: &App, width: usize, blocks: &mut Vec<work::Block>) -> (Lines, Starts) {
    let mut starts = vec![];
    let mut lines = vec![];
    let xs = items(&app.data["exchanges"]);
    let positions: HashMap<_, _> = xs
        .iter()
        .enumerate()
        .filter_map(|(i, x)| Some((x["id"].as_str()?, i)))
        .collect();
    let inputs: HashMap<_, _> = items(&app.data["inputs"])
        .iter()
        .filter_map(|i| Some((i["id"].as_str()?, i)))
        .collect();
    let linked: std::collections::HashSet<_> =
        xs.iter().filter_map(|x| x["inputId"].as_str()).collect();
    let mut replies = vec![vec![]; xs.len()];
    let mut notices = vec![vec![]; xs.len() + 1];
    let mut position = 0;
    // A run may be shared by multiple exchanges. Keep its notifications in
    // arrival order between prompts, while pairing direct replies by ID.
    // Project replies are display-only here. Follow the actual mirrored
    // question and run, never a matching text or a project title.
    let entries = items(&app.data["entries"]);
    let owners: HashMap<_, _> = items(&app.data["runs"])
        .iter()
        .filter_map(|r| Some((r["id"].as_str()?, r["subject"].as_str()?)))
        .collect();
    // Each live update belongs to the last matching dispatch only.
    let now = now_ms();
    let waits: HashMap<_, _> = items(&app.data["runs"])
        .iter()
        .filter_map(|r| {
            if !live_children(r)
                && background_commands(r).is_none()
                && native_retry_at(r, now).is_none()
                && !(r["parallel"].is_object() && r["group"].is_null() && r["ended"].is_null())
            {
                external_wait(r)?;
            }
            Some((r["id"].as_str()?, r))
        })
        .collect();
    let last_dispatch: HashMap<_, _> = xs
        .iter()
        .enumerate()
        .filter_map(|(i, x)| {
            let id = x["run"].as_str()?;
            (owners.get(id) == Some(&x["subject"].as_str()?)).then_some((id, i))
        })
        .collect();
    let answers: HashMap<_, _> = entries
        .iter()
        .enumerate()
        .filter_map(|(i, e)| {
            let run = e["run"].as_str()?;
            let key = e["answerTo"].as_str()?;
            (owners.get(run) == Some(&e["subject"].as_str()?)).then_some(((key, run), (i, e)))
        })
        .collect();
    for (index, e) in entries
        .iter()
        .enumerate()
        .filter(|(_, e)| e["subject"] == "main")
    {
        if let Some(&i) = e["run"].as_str().and_then(|id| positions.get(id)) {
            if e["role"] == "You" {
                position = i + 1;
            } else {
                replies[i].push((index, e));
            }
        } else {
            // Background notices use the subject title as their role. A reply
            // can share the input ID, so only collapse the actual error reason.
            let input_id = e["inputId"].as_str();
            let error = input_id.and_then(|id| inputs.get(id)).filter(|input| {
                matches!(input["status"].as_str(), Some("unknown" | "rejected"))
                    && e["text"] == input["reason"]
            });
            if error.is_some() && input_id.is_some_and(|id| linked.contains(id)) {
                continue;
            }
            notices[position].push((index, e, error.copied()));
            if let (Some(id), Some(run)) = (e["id"].as_str(), e["run"].as_str())
                && let Some(&(i, answer)) = answers.get(&(id, run))
            {
                notices[position].push((i, answer, None));
            }
        }
    }
    let render_notices = |lines: &mut Lines, starts: &mut Starts, position: usize| {
        for (index, e, error) in &notices[position] {
            starts.push((lines.len(), Message::Entry(*index)));
            if e["subject"] != "main" {
                reply(lines, app, e, true);
            } else if let Some(input) = error {
                message(
                    lines,
                    e["role"].as_str().unwrap_or_default(),
                    &receipt(input),
                    DANGER,
                );
            } else {
                entry(lines, app, e, width);
            }
        }
    };
    render_notices(&mut lines, &mut starts, 0);
    for (i, x) in xs.iter().enumerate() {
        starts.push((lines.len(), Message::Prompt(i)));
        message(
            &mut lines,
            tr("You"),
            crate::archive::answered(x["text"].as_str().unwrap_or_default()),
            ACCENT,
        );
        let input = x["inputId"].as_str().and_then(|id| inputs.get(id));
        // A dispatch acknowledgement is superseded by the current native
        // receipt. Do not keep saying "waiting" after completion or rejection.
        if let Some(input) = input {
            lines.push(Line::from(format!(" {}", receipt(input)).fg(WARN)));
        }
        for (index, e) in &replies[i] {
            if input.is_none() || e["role"] != "Console" {
                starts.push((lines.len(), Message::Entry(*index)));
                entry(&mut lines, app, e, width);
            }
        }
        if crate::live::unanswered(&x["status"]) {
            let sent = entries
                .iter()
                .find(|e| e["subject"] == "main" && e["role"] == "You" && e["run"] == x["id"]);
            let sent = sent.and_then(|e| e["at"].as_u64());
            work::push(&mut lines, blocks, &app.live, width, x, sent);
            lines.push(Line::default());
        } else if let Some(label) = exchange_status(x) {
            lines.push(Line::from(format!(" {label}").fg(WARN)));
        }
        if let Some(subject) = x["subject"].as_str() {
            lines.push(Line::from(format!(" → {}", app.title(subject)).fg(MUTED)));
        }
        if let Some(id) = x["run"].as_str()
            && last_dispatch.get(id) == Some(&i)
            && let Some(r) = waits.get(id)
            && r["subject"] == x["subject"]
        {
            wait_lines(&mut lines, r, now, true);
            if r["group"].is_null() {
                parallel_lines(&mut lines, r, false);
            }
            if live_children(r) || background_commands(r).is_some() {
                progress::latest(&mut lines, r, width);
                if let Some(step) = current_step(r, now) {
                    lines.push(Line::from(format!("   {step}").fg(FG)));
                }
                subagent_lines(&mut lines, r, width, true);
            }
        }
        render_notices(&mut lines, &mut starts, i + 1);
    }
    let runs = items(&app.data["runs"]);
    // A project started in its own tab has no console dispatch to attach to.
    for (index, run) in runs.iter().enumerate() {
        if (live_children(run)
            || background_commands(run).is_some()
            || native_retry_at(run, now).is_some())
            && let (Some(id), Some(subject)) = (run["id"].as_str(), run["subject"].as_str())
            && !last_dispatch.contains_key(id)
        {
            starts.push((lines.len(), Message::Card(index)));
            lines.push(Line::from(format!(" → {}", app.title(subject)).fg(MUTED)));
            wait_lines(&mut lines, run, now, true);
            progress::latest(&mut lines, run, width);
            if let Some(step) = current_step(run, now) {
                lines.push(Line::from(format!("   {step}").fg(FG)));
            }
            subagent_lines(&mut lines, run, width, true);
        }
    }
    for parent in runs
        .iter()
        .filter(|p| p["group"].is_object() && p["parent"].is_null())
    {
        let Some(subject) = parent["subject"].as_str() else {
            continue;
        };
        let mut first = true;
        for (index, job) in runs.iter().enumerate().filter(|(_, j)| {
            j["parent"] == parent["id"]
                && j["subject"] == subject
                && items(&parent["group"]["jobs"]).contains(&j["id"])
        }) {
            starts.push((lines.len(), Message::Card(index)));
            lines.push(Line::from(format!(" → {}", app.title(subject)).fg(MUTED)));
            if first {
                parallel_lines(&mut lines, parent, false);
                first = false;
            }
            card(&mut lines, app, job, width, false);
        }
    }
    (lines, starts)
}

fn receipt(input: &Value) -> String {
    match input["status"].as_str() {
        Some("held") if input["mode"] == "queue" => tr("Waiting for this turn to finish").into(),
        Some("released") if input["mode"] == "queue" => tr("Next turn").into(),
        Some("sending" | "queued") if input["mode"] == "step" => {
            tr("Queued · read after the current step").into()
        }
        Some("sending" | "queued") if input["mode"] == "interrupt" => tr("Interrupting…").into(),
        Some("interrupted") => tr("Interrupted").into(),
        Some("sending") => tr("Sending").into(),
        Some("queued") => tr("CLI queued").into(),
        Some("started") => tr("Running").into(),
        Some("completed") => tr("Processed").into(),
        status => {
            let label = if status == Some("rejected") {
                tr("Not delivered")
            } else {
                tr("Needs review")
            };
            match input["reason"].as_str() {
                Some(reason) if reason.contains(label) => reason.to_owned(),
                Some(reason) if !reason.is_empty() => format!("{label} · {reason}"),
                _ => label.into(),
            }
        }
    }
}
fn segments(r: &Value) -> &[Value] {
    let timeline = &r["interruptTimeline"];
    if r["attempt"].is_string() && timeline["attempt"] == r["attempt"] {
        items(&timeline["segments"])
    } else {
        &[]
    }
}
fn preview(r: &Value) -> Option<&Value> {
    let reply = &r["interruptTimeline"]["preview"];
    (r["status"] == "running"
        && r["cancel"] != true
        && reply["text"].is_string()
        && segments(r)
            .last()
            .is_some_and(|s| s["id"].is_string() && s["id"] == reply["id"]))
    .then_some(reply)
}
// The latest reply of a turn that continues. It has a text only until the
// daemon has given it an entry of its own.
fn interim(r: &Value) -> Option<&Value> {
    let reply = &r["interimReply"];
    (r["status"] == "running"
        && r["cancel"] != true
        && r["attempt"].is_string()
        && r["attempt"] == reply["attempt"]
        && reply["id"].is_string())
    .then_some(reply)
}
pub(crate) fn reply_preview(run: &Value) -> Option<&Value> {
    if !run["parent"].is_null() {
        return None;
    }
    preview(run).or_else(|| interim(run).filter(|reply| reply["text"].is_string()))
}
// The address of a live reply nobody has read, as a preview or as an entry.
pub(crate) fn unread_reply(run: &Value) -> Option<&str> {
    let reply = reply_preview(run)
        .or_else(|| interim(run).filter(|_| run["parent"].is_null()))
        .filter(|reply| reply["truncated"] == false && reply["read"] != true)?;
    reply["readId"].as_str().filter(|id| !id.is_empty())
}

fn preview_entry(lines: &mut Lines, starts: &mut Starts, app: &App, index: usize, width: usize) {
    let Some(reply) = reply_preview(&app.data["runs"][index]) else {
        return;
    };
    starts.push((lines.len(), Message::Preview(index)));
    let role = if reply["truncated"] == true {
        tr("Reply preview · truncated")
    } else {
        tr("Reply preview")
    };
    let temporary = serde_json::json!({
        "role":role, "id":format!("preview:{}",reply["id"]), "text":reply["text"]
    });
    entry(lines, app, &temporary, width);
}
fn native_retry_at(r: &Value, now: u64) -> Option<u64> {
    let at = r["nativeQuotaRetryAt"].as_u64()?;
    (at > now
        && r["status"] == "running"
        && r["attempt"].is_string()
        && r["parent"].is_null()
        && r["cancel"] != true
        && r["ended"].is_null())
    .then_some(at)
}

fn external_wait(r: &Value) -> Option<(&str, u64)> {
    let wait = &r["externalWait"];
    if r["status"] != "running"
        || !r["parent"].is_null()
        || r["cancel"] == true
        || !r["attempt"].is_string()
        || wait["attempt"] != r["attempt"]
    {
        return None;
    }
    Some((wait["reason"].as_str()?, wait["deadline"].as_u64()?))
}

fn retry_period(r: &Value) -> String {
    match r["nativeQuotaWindowMinutes"].as_u64() {
        Some(m @ 1..) if m % 1440 == 0 => format!(" · {}d", m / 1440),
        Some(m @ 1..) if m % 60 == 0 => format!(" · {}h", m / 60),
        Some(m @ 1..) => format!(" · {m}m"),
        _ => String::new(),
    }
}

pub(crate) fn wait_status(r: &Value, now: u64) -> Option<String> {
    if let Some(at) = native_retry_at(r, now) {
        return Some(format!(
            "{} {}{}",
            tr("Client retry in"),
            span_precise(at - now),
            retry_period(r)
        ));
    }
    let (reason, deadline) = external_wait(r)?;
    let reason = sanitize(reason);
    Some(if now >= deadline {
        format!(
            "{reason} · {} {term0}",
            span_precise(now - deadline),
            term0 = tr("overdue")
        )
    } else {
        format!(
            "{reason} · {} {term0}",
            span_precise(deadline - now),
            term0 = tr("left")
        )
    })
}

fn wait_lines(lines: &mut Lines, r: &Value, now: u64, console: bool) {
    if let Some(at) = native_retry_at(r, now) {
        if console {
            lines.push(Line::from(
                format!("   {}", tr("Client quota wait")).fg(WARN),
            ));
        }
        lines.push(Line::from(
            format!(
                "   {} {}{} · {}",
                tr("Client retry in"),
                span_precise(at - now),
                retry_period(r),
                utc_time(at)
            )
            .fg(WARN),
        ));
    }
    if let Some((reason, deadline)) = external_wait(r) {
        lines.push(Line::from(
            format!("   {term0} {}", sanitize(reason), term0 = tr("Waiting for")).fg(FG),
        ));
        let time = utc_time(deadline).replace(" UTC", &format!(":{:02} UTC", deadline / 1000 % 60));
        lines.push(Line::from(
            format!("   {loc0} {time}", loc0 = tr("Deadline")).fg(MUTED),
        ));
        if now >= deadline {
            lines.push(Line::from(
                format!(
                    "   {term0} {} · Space n",
                    span_precise(now - deadline),
                    term0 = tr("Overdue by")
                )
                .fg(WARN),
            ));
        } else {
            lines.push(Line::from(
                format!(
                    "   {} {term0}",
                    span_precise(deadline - now),
                    term0 = tr("remaining")
                )
                .fg(MUTED),
            ));
        }
        if let Some(ms) = r["externalWait"]["intervalMs"].as_u64() {
            lines.push(Line::from(
                format!(
                    "   {term0} {}",
                    span_precise(ms),
                    term0 = tr("Planned check interval")
                )
                .fg(MUTED),
            ));
        }
    }
}

fn active_architect(r: &Value) -> bool {
    r["status"] == "running"
        && r["parent"].is_null()
        && r["cancel"] != true
        && r["ended"].is_null()
        && r["attempt"].as_str().is_some_and(|id| !id.is_empty())
}

pub(crate) fn quiet_review(r: &Value) -> Option<&Value> {
    let item = &r["quietReview"];
    (active_architect(r)
        && item["attempt"] == r["attempt"]
        && item["subject"] == r["subject"]
        && item["id"].is_string()
        && item["text"].is_string())
    .then_some(item)
}

fn background_commands(r: &Value) -> Option<u64> {
    if !active_architect(r) || r["activity"]["gap"] == true {
        return None;
    }
    r["activity"]["backgroundCommands"]
        .as_u64()
        .filter(|n| (1..=16).contains(n))
}

pub fn state(r: &Value) -> &'static str {
    if r["status"] == "uncertain" {
        // The worker is lost, but its client still works.
        return if r["clientAlive"] == true {
            tr("Still running, connection lost")
        } else {
            tr("Needs review")
        };
    }
    if r["cancel"] == true && r["ended"].is_null() {
        return tr("Cancelling");
    }
    if native_retry_at(r, now_ms()).is_some() {
        return tr("Client quota wait");
    }
    if let Some((_, deadline)) = external_wait(r) {
        return if deadline <= now_ms() {
            tr("Overdue")
        } else {
            tr("Waiting externally")
        };
    }
    if matches!(r["status"].as_str(), Some("queued" | "waiting_quota")) {
        match r["blockedReason"].as_str() {
            Some("session") => return tr("Waiting for session"),
            Some("uncertain") => return tr("Waiting for worker recovery"),
            _ => {}
        }
        match r["member"]["blocked"].as_str() {
            Some("dependencies") => return tr("Waiting for prerequisites"),
            Some("resources") => return tr("Waiting for shared resource"),
            Some("capacity") => return tr("Waiting for worker slot"),
            Some("account") => return tr("Waiting for account slot"),
            Some("workspace") => return tr("Waiting for workspace"),
            Some("review") => return tr("Waiting for review"),
            _ => {}
        }
    }
    let review = r["reviewing"]
        .as_bool()
        .unwrap_or_else(|| r["review"].is_string());
    match r["status"].as_str() {
        Some("queued" | "waiting_quota") if r["slotWait"] == "account" => {
            tr("Waiting for account slot")
        }
        Some("queued" | "waiting_quota") if r["slotWait"] == "capacity" => {
            tr("Waiting for worker slot")
        }
        Some("queued") if !items(&r["blockedBy"]).is_empty() => tr("Waiting for workspace"),
        Some("queued") if review => tr("Review queued"),
        Some("running") if preview(r).is_some() => tr("Reply ready · finishing"),
        Some("running")
            if background_commands(r).is_some()
                && (r["inputClosed"] == true || interim(r).is_some()) =>
        {
            tr("Background work")
        }
        // EOF alone can coexist with active work, especially after a daemon upgrade.
        Some("running")
            if active_architect(r)
                && r["inputClosed"] == true
                && (r["canStopAndSend"] == true
                    || r["stoppingForInput"] == true
                    || r["endingForInput"] == true) =>
        {
            tr("Waiting for client exit")
        }
        Some("running") if review => tr("Reviewing"),
        Some("queued") => tr("Queued"),
        Some("running") => tr("Running"),
        Some("delegated") => tr("Delegating"),
        Some("waiting") => tr("Waiting"),
        Some("waiting_quota") if r["quotaWait"]["selector"] == "pending" => {
            tr("Selecting executor")
        }
        Some("waiting_quota") if r["parent"].is_string() => tr("Waiting for executor"),
        Some("waiting_quota") if r["quotaWait"]["availability"] == "setup" => {
            tr("Check architect sign-in and configuration")
        }
        Some("waiting_quota") if r["quotaWait"]["availability"] == "unknown" => {
            tr("Waiting for architect availability")
        }
        Some("waiting_quota") => tr("Waiting for quota"),
        Some("completed") => tr("Completed"),
        Some("failed") => tr("Failed"),
        Some("cancelled") => tr("Cancelled"),
        _ => tr("Needs review"),
    }
}
/// The step of a running turn in a few words, without a clock. A state that
/// says more than Running comes first.
pub(crate) fn doing(r: &Value) -> String {
    let current = &r["activity"]["current"];
    let label = state(r);
    if r["status"] == "running" && label == tr("Running") && current["label"].is_string() {
        tool_label(current)
    } else {
        label.into()
    }
}
// A short span such as 45s, 12m or 8h 5m.
pub(crate) fn span(ms: u64) -> String {
    let s = ms.div_ceil(1000);
    match s {
        0..60 => format!("{s}s"),
        60..3600 => format!("{}m", s / 60),
        _ if s % 3600 / 60 == 0 => format!("{}h", s / 3600),
        _ => format!("{}h {}m", s / 3600, s % 3600 / 60),
    }
}
// The daemon's next inactivity check for a running delegated child.
pub(crate) fn supervision(r: &Value, absolute: bool) -> Option<String> {
    let s = &r["supervision"];
    if r["status"] != "running" || !s.is_object() || s["attempt"] != r["attempt"] {
        return None;
    }
    let now = now_ms();
    let warning = match (
        s["startedAt"].as_u64(),
        s["hardLimitMs"].as_u64(),
        s["checkAt"].as_u64(),
    ) {
        (Some(start), Some(limit), Some(at)) if start.saturating_add(limit) <= at => {
            format!(
                "{term0} {} {term1} · ",
                span(limit),
                term0 = tr("Hard limit"),
                term1 = tr("before check")
            )
        }
        _ => String::new(),
    };
    if let Some(reason) = s["unavailable"]["reason"].as_str() {
        let retry = s["unavailable"]["retryAt"].as_u64().unwrap_or(now);
        let suffix = if absolute && s["unavailable"]["retryAt"].is_u64() {
            format!(" ({})", utc_time(retry))
        } else {
            String::new()
        };
        return Some(format!(
            "{warning}{term0} · {} · {term1} {}{suffix}",
            sanitize(reason),
            span(retry.saturating_sub(now)),
            term0 = tr("Inspection unavailable"),
            term1 = tr("next try in")
        ));
    }
    if s["paused"] == true {
        return Some(tr("Automatic checks paused · review or cancel").into());
    }
    let at = s["checkAt"].as_u64()?;
    let planned = if s["checkReason"] == "planned" {
        tr("Next planned check in")
    } else {
        tr("Next check in")
    };
    let suffix = if absolute {
        format!(" ({})", utc_time(at))
    } else {
        String::new()
    };
    Some(format!(
        "{warning}{planned} {}{suffix}",
        span(at.saturating_sub(now))
    ))
}
// All relative labels in one draw use the same instant, including side
// panels. Restore the clock before handling input or processing replies.
thread_local! {
    static FRAME_MS: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}
pub(crate) fn at_time<T>(ms: u64, draw: impl FnOnce() -> T) -> T {
    let previous = FRAME_MS.replace(Some(ms));
    let result = draw();
    FRAME_MS.set(previous);
    result
}
pub(crate) fn now_ms() -> u64 {
    FRAME_MS.get().unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    })
}
fn elapsed_ms(r: &Value) -> Option<u64> {
    let now = now_ms();
    let end = r["ended"].as_u64().or_else(|| {
        if r["status"] == "uncertain" {
            return r["activityAt"].as_u64();
        }
        matches!(
            r["status"].as_str(),
            Some("running" | "waiting" | "waiting_quota" | "delegated" | "queued")
        )
        .then_some(now)
    });
    r["started"]
        .as_u64()
        .zip(end)
        .map(|(a, b)| b.saturating_sub(a))
}
pub fn elapsed(r: &Value) -> String {
    elapsed_ms(r)
        .map(span_precise)
        .unwrap_or_else(|| tr("unknown").into())
}
fn architect_name(adapter: &str) -> String {
    let name = truncate(adapter, 48);
    let mut chars = name.chars();
    match chars.next() {
        Some(c) => format!(
            "{term0}-{}{}",
            c.to_uppercase(),
            chars.as_str(),
            term0 = tr("Architect")
        ),
        None => tr("Architect").into(),
    }
}

pub(crate) fn architect_label(app: &App, r: &Value) -> String {
    command_label(app, r, command_id(r))
}

pub(crate) fn command_id(r: &Value) -> &str {
    segments(r)
        .last()
        .and_then(|s| s["id"].as_str())
        .or_else(|| r["id"].as_str())
        .unwrap_or_default()
}

fn command_label(app: &App, r: &Value, id: &str) -> String {
    let adapter = r["architect"]
        .as_str()
        .or_else(|| {
            items(&app.data["subjects"])
                .iter()
                .find(|s| s["id"] == r["subject"])
                .and_then(|s| s["adapter"].as_str())
        })
        .unwrap_or_default();
    format!("{} {:.8}", architect_name(adapter), id)
}

// Advance from the individual operation start, independently of progress
// updates and of the elapsed time of the whole run.
pub(crate) fn current_step(r: &Value, now: u64) -> Option<String> {
    if r["status"] != "running" {
        return None;
    }
    if let Some(reply) = preview(r) {
        let age = now.saturating_sub(reply["at"].as_u64()?);
        return Some(format!(
            "{term0} · {}",
            span_precise(age),
            term0 = tr("Waiting for client exit")
        ));
    }
    let current = &r["activity"]["current"];
    if current.is_null()
        && native_retry_at(r, now).is_none()
        && let Some(start) = r["activity"]["requestStartedAt"].as_u64()
    {
        return Some(format!(
            "{term0} · {}",
            span_precise(now.saturating_sub(start)),
            term0 = tr("Waiting for model")
        ));
    }
    current["label"].as_str()?;
    let label = tool_label(current);
    let name = match current["tool"].as_str() {
        Some("bash") => "Bash",
        Some("read") => "Read",
        Some("edit") => "Edit",
        Some("write") => "Write",
        Some("grep") => "Grep",
        Some("find") => "Find",
        Some("ls") => "Ls",
        Some("subagent") => tr("Subagent call"),
        _ => tr("Tool"),
    };
    let age = current["at"]
        .as_u64()
        .map(|at| {
            format!(
                " · {term0} {}",
                span_precise(now.saturating_sub(at)),
                term0 = tr("running")
            )
        })
        .unwrap_or_default();
    let extra = r["activity"]["operations"]
        .as_u64()
        .filter(|&n| n > 1)
        .map(|n| format!(" (+{} {term0})", n - 1, term0 = tr("open")))
        .unwrap_or_default();
    let detail = if r["parent"].is_null()
        && (label == "Running command" || label == "Running tool" || label == name)
    {
        String::new()
    } else {
        format!(" · {label}")
    };
    Some(format!("{name}{age}{detail}{extra}"))
}

pub(crate) fn executor_label(r: &Value) -> String {
    let mut parts = Vec::new();
    let base = match (r["executor"].as_str(), &r["executorRoute"]) {
        (Some(alias), _) if !alias.is_empty() => sanitize(alias),
        (_, route) if route.is_object() => format!(
            "{term0} {} · {}",
            sanitize(route["route"].as_str().unwrap_or("?")),
            sanitize(route["model"].as_str().unwrap_or("?")),
            term0 = tr("Route")
        ),
        _ => tr("Executor").into(),
    };
    if let Some(name) = r["member"]["name"].as_str() {
        parts.push(sanitize(name));
    }
    parts.push(base);
    if let Some(platform) = r["executorTarget"]["platform"].as_str() {
        let model = r["executorTarget"]["model"].as_str().unwrap_or("?");
        parts.push(format!("{}/{}", sanitize(platform), sanitize(model)));
    }
    if let Some(cat) = r["category"].as_str().filter(|c| !c.is_empty()) {
        parts.push(sanitize(cat));
    }
    if let Some(level) = r["executorTarget"]["effort"].as_str() {
        parts.push(sanitize(level));
    }
    parts.join(" · ")
}
fn recovery_action(r: &Value) -> Option<&'static str> {
    match r["interruption"]["recovery"]["action"].as_str() {
        Some("review") => Some(tr("Architect review")),
        Some("narrow") => Some(tr("Smaller checkpoint")),
        Some("take_over") => Some(tr("Architect takeover")),
        _ => None,
    }
}
fn stop_label(cause: &str) -> String {
    match cause {
        "output_limit" => tr("Output limit").into(),
        _ => sanitize(cause),
    }
}
fn card_phase(r: &Value) -> (&'static str, Color) {
    if r["status"] == "failed" && r["interruption"].is_object() {
        return (tr("Interrupted"), DANGER);
    }
    if r["cancel"] == true && r["ended"].is_null() {
        return (state(r), WARN);
    }
    if r["status"] == "running" {
        if r["interrupt"]["plan"] == "reassign" {
            return (tr("Stopping for reassignment"), WARN);
        }
        if r["interrupt"]["plan"] == "take_over" {
            return (tr("Stopping for review"), WARN);
        }
        if r["directing"] == "deciding" {
            return (tr("Architect deciding"), WARN);
        }
        if r["directing"] == "question" {
            return (tr("Awaiting clarification"), WARN);
        }
    }
    if r["status"] == "running" && r["supervision"]["inspection"].is_object() {
        return (tr("Inspecting"), WARN);
    }
    if r["status"] == "running" && r["supervision"]["deferredAt"].is_u64() {
        return (tr("Waiting"), WARN);
    }
    let color = match r["status"].as_str() {
        Some("completed") => OK,
        Some("failed" | "uncertain") => DANGER,
        Some("cancelled") => MUTED,
        _ => WARN,
    };
    (state(r), color)
}
pub(crate) fn retry_line(r: &Value) -> Option<(&'static str, Color)> {
    if r["activity"]["requestTimedOut"] == true {
        return match r["activity"]["retry"].as_str() {
            Some("recovered") => Some((tr("Earlier request timed out · Recovered"), OK)),
            Some("retrying") if r["status"] == "running" => {
                Some((tr("Request timed out · Retrying"), WARN))
            }
            _ => Some((tr("Request timed out"), WARN)),
        };
    }
    match r["activity"]["retry"].as_str() {
        Some("retrying") => Some((tr("Request failed · Retrying"), WARN)),
        Some("recovered") => Some((tr("Earlier request failed · Recovered"), OK)),
        _ => None,
    }
}
fn ops_summary(completed: u64, failed: u64, open: u64) -> Option<String> {
    let mut parts = Vec::new();
    if completed > 0 {
        parts.push(format!(
            "{completed} {}",
            if completed == 1 { "tool" } else { "tools" }
        ));
    }
    if failed > 0 {
        parts.push(format!("{failed} {term0}", term0 = tr("failed")));
    }
    if open > 0 {
        parts.push(format!("{open} {term0}", term0 = tr("open")));
    }
    (!parts.is_empty()).then(|| parts.join(" · "))
}
fn job_lines(lines: &mut Lines, r: &Value, details: bool) {
    claims(lines, r, details);
    let member = &r["member"];
    if !member.is_object() {
        return;
    }
    let mut tags = Vec::new();
    if member["verificationOnly"] == true {
        tags.push(tr("Verification only"));
    }
    if let Some(review) = match member["review"].as_str() {
        Some("pending") => Some(tr("Awaiting review")),
        Some("reviewing") => Some(tr("Reviewing")),
        Some("accepted") => Some(tr("Accepted")),
        Some("revised") => Some(tr("Revision requested")),
        Some("rejected") => Some(tr("Not accepted")),
        _ => None,
    } {
        tags.push(review);
    }
    if let Some(state) = match r["isolation"]["state"].as_str() {
        Some("creating") => Some(tr("Creating worktree")),
        Some("ready") => Some(tr("Isolated worktree")),
        Some("retained") => Some(tr("Worktree retained")),
        Some("transferred") => Some(tr("Transferred to revision")),
        Some("releasing") => Some(tr("Removing worktree")),
        Some("released") => Some(tr("Worktree removed")),
        _ => None,
    } {
        tags.push(state);
    }
    if !details && let Some(goal) = r["text"].as_str().map(markdown::headline) {
        lines.push(Line::from(
            format!("  {}", truncate(&sanitize(&goal), 110)).fg(FG),
        ));
    }
    if !tags.is_empty() {
        lines.push(Line::from(format!("  {}", tags.join(" · ")).fg(ACCENT)));
    }
    let deps = items(&r["dependencies"])
        .iter()
        .filter_map(|j| {
            let name = j["name"].as_str().or_else(|| j["id"].as_str())?;
            Some(format!(
                "{}{}",
                if j["accepted"] == true { "✓ " } else { "" },
                sanitize(name)
            ))
        })
        .collect::<Vec<_>>();
    if !deps.is_empty() {
        lines.push(Line::from(
            format!("  {} · {}", tr("Depends on"), deps.join(", ")).fg(MUTED),
        ));
    }
    if let Some(prior) = member["replaces"].as_str() {
        lines.push(Line::from(
            format!("  {} · {:.8}", tr("Revision of"), sanitize(prior)).fg(MUTED),
        ));
    }
    if details {
        if let Some(branch) = r["isolation"]["branch"].as_str() {
            lines.push(Line::from(
                format!(
                    "  {} · {:.12}",
                    sanitize(branch),
                    sanitize(r["isolation"]["base"].as_str().unwrap_or_default())
                )
                .fg(MUTED),
            ));
        }
        if let Some(text) = member["evidence"].as_str() {
            message(lines, tr("Review evidence"), text, ACCENT);
        }
    }
}

// Compact evolving card for one delegated child in the normal conversation view.
fn card(lines: &mut Lines, app: &App, r: &Value, width: usize, collapsed: bool) {
    let now = now_ms();
    let label = executor_label(r);
    let (phase, color) = card_phase(r);
    let header = if width >= 44 && label.width() + phase.width() + 6 <= width {
        let gap = width - label.width() - phase.width() - 4;
        format!("  {label}{} {phase}", " ".repeat(gap))
    } else {
        format!("  {label} · {phase}")
    };
    lines.push(Line::from(header.fg(color)));
    history_label(lines, r, None);
    if collapsed
        && matches!(
            r["status"].as_str(),
            Some("completed" | "failed" | "cancelled")
        )
    {
        return;
    }

    job_lines(lines, r, false);
    let elapsed_text = elapsed_ms(r).map(span_precise);
    match r["status"].as_str() {
        Some("running") => {
            if let Some(step) = current_step(r, now) {
                lines.push(Line::from(format!("  {step}").fg(FG)));
            } else if let Some(reason) = r["supervision"]["reason"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
            {
                lines.push(Line::from(format!("  {}", truncate(reason, 120)).fg(FG)));
            } else if let Some(progress) = r["progress"]
                .as_str()
                .map(markdown::headline)
                .filter(|s| !s.is_empty())
            {
                lines.push(Line::from(format!("  {}", truncate(&progress, 100)).fg(FG)));
            }
        }
        Some("waiting_quota") => {
            let detail = r["quotaWait"]["checkAt"]
                .as_u64()
                .map(|at| {
                    format!(
                        "{term0} {}",
                        span(at.saturating_sub(now)),
                        term0 = tr("Next check in")
                    )
                })
                .unwrap_or_else(|| state(r).to_owned());
            lines.push(Line::from(
                format!("  {detail} · {loc0}", loc0 = tr("X to cancel")).fg(WARN),
            ));
        }
        Some("queued") => {
            lines.push(Line::from(format!("  {}", state(r)).fg(MUTED)));
        }
        Some("completed") => {
            let mut parts = vec![tr("Completed").to_owned()];
            if let Some(t) = elapsed_text {
                parts.push(t);
            }
            let c = r["activity"]["completed"].as_u64().unwrap_or(0);
            let f = r["activity"]["failed"].as_u64().unwrap_or(0);
            if let Some(ops) = ops_summary(c, f, 0) {
                parts.push(ops);
            }
            parts.push(tr("Enter for details").into());
            lines.push(Line::from(format!("  {}", parts.join(" · ")).fg(MUTED)));
        }
        Some("failed") => {
            let mut parts = Vec::new();
            if r["interruption"].is_object() {
                let cause =
                    stop_label(r["interruption"]["cause"].as_str().unwrap_or("interrupted"));
                parts.push(format!("{loc0} ({cause})", loc0 = tr("Interrupted")));
                if let Some(action) = recovery_action(r) {
                    parts.push(action.into());
                }
                if let Some(t) = elapsed_text {
                    parts.push(t);
                }
                let ops = &r["interruption"]["operations"];
                if let Some(summary) = ops_summary(
                    ops["completed"].as_u64().unwrap_or(0),
                    ops["failed"].as_u64().unwrap_or(0),
                    ops["interrupted"].as_u64().unwrap_or(0),
                ) {
                    parts.push(summary);
                }
                if r["interruption"]["unknownEffects"] == true {
                    parts.push(tr("unknown effects").into());
                }
            } else {
                parts.push(tr("Failed").into());
                if let Some(t) = elapsed_text {
                    parts.push(t);
                }
                if let Some(err) = r["result"]
                    .as_str()
                    .map(markdown::headline)
                    .filter(|s| !s.is_empty())
                {
                    parts.push(truncate(&err, 80));
                }
            }
            parts.push(tr("Enter for details").into());
            lines.push(Line::from(format!("  {}", parts.join(" · ")).fg(DANGER)));
        }
        Some("uncertain") => {
            let t = elapsed_text.map(|t| format!(" · {t}")).unwrap_or_default();
            lines.push(Line::from(
                format!(
                    "  {loc0}{t} · {term0} · {loc1}",
                    loc0 = state(r),
                    loc1 = tr("Enter for details"),
                    term0 = tr("Space r to inspect")
                )
                .fg(DANGER),
            ));
        }
        Some("cancelled") => {
            let t = elapsed_text.map(|t| format!(" · {t}")).unwrap_or_default();
            lines.push(Line::from(
                format!(
                    "  {loc0}{t} · {loc1}",
                    loc0 = tr("Cancelled"),
                    loc1 = tr("Enter for details")
                )
                .fg(MUTED),
            ));
        }
        _ => {}
    }

    if let Some((text, retry_color)) = retry_line(r) {
        lines.push(Line::from(format!("  {text}").fg(retry_color)));
    }
    if r["activity"]["gap"] == true {
        lines.push(Line::from(
            tr("  Activity incomplete · gap recorded").fg(WARN),
        ));
    }
    if !app.online
        && matches!(
            r["status"].as_str(),
            Some("running" | "queued" | "waiting_quota")
        )
    {
        lines.push(Line::from(
            tr("  Offline · activity may be stale").fg(DANGER),
        ));
    }

    if r["status"] == "running" {
        let mut meta = Vec::new();
        if let Some(ms) = elapsed_ms(r) {
            meta.push(format!(
                "{term0} {}",
                span_precise(ms),
                term0 = tr("Elapsed")
            ));
        }
        if let Some(at) = r["supervision"]["last"]["at"].as_u64() {
            meta.push(format!(
                "{term0} {} {term1}",
                span_precise(now.saturating_sub(at)),
                term0 = tr("Architect checked"),
                term1 = tr("ago")
            ));
        }
        if let Some(at) = r["activity"]["lastProgressAt"]
            .as_u64()
            .or_else(|| r["supervision"]["lastProgressAt"].as_u64())
        {
            meta.push(format!(
                "{term0} {} {term1}",
                span_precise(now.saturating_sub(at)),
                term0 = tr("Last progress"),
                term1 = tr("ago")
            ));
        }
        if let Some(check) = supervision(r, false) {
            meta.push(check);
        }
        if let Some(kind) = r["supervision"]["pending"]["kind"].as_str() {
            meta.push(format!(
                "{term0} {} · Space n",
                sanitize(kind),
                term0 = tr("Pending")
            ));
        }
        if !meta.is_empty() {
            let tone = if r["supervision"]["unavailable"].is_object()
                || r["supervision"]["paused"] == true
                || r["supervision"]["pending"].is_object()
            {
                WARN
            } else {
                MUTED
            };
            lines.push(Line::from(format!("  {}", meta.join(" · ")).fg(tone)));
        }
    }
    lines.push(Line::default());
}

fn tool_label(row: &Value) -> String {
    if row["tool"] == "subagent" {
        return tr("Subagent call").to_owned();
    }
    sanitize(row["label"].as_str().unwrap_or(tr("Running tool")))
}

// Render inspection, interruption and bounded tool history lines for details / Space f.
pub(crate) fn activity_detail_lines(
    lines: &mut Lines,
    app: &App,
    r: &Value,
    max_items: usize,
    indent: &str,
) {
    let mut tags = Vec::new();
    if let Some(level) = r["executorTarget"]["effort"].as_str() {
        tags.push(format!("{} {}", tr("Effort"), sanitize(level)));
    }
    if let Some(tier) = match r["complexity"].as_str() {
        Some("routine") => Some(tr("Routine")),
        Some("standard") => Some(tr("Standard")),
        Some("complex") => Some(tr("Complex")),
        _ => None,
    } {
        tags.push(tier.into());
    }
    if let Some(job) = r["recoveryOf"].as_str() {
        tags.push(format!(
            "{} {}",
            tr("Follows job"),
            sanitize(job).chars().take(8).collect::<String>()
        ));
    }
    if !tags.is_empty() {
        lines.push(Line::from(
            format!("{indent}{}", tags.join(" · ")).fg(MUTED),
        ));
    }
    let timing = &r["activity"]["timing"];
    if let Some(count) = timing["requests"].as_u64() {
        let duration = |key: &str| {
            let a = &r["activity"];
            let active = if !a["current"].is_null() {
                "toolMs"
            } else if a["requestStartedAt"].is_u64() {
                "modelMs"
            } else {
                ""
            };
            let live = r["status"] == "running" && r["ended"].is_null() && a["gap"] != true;
            let extra = a["lastActivityAt"]
                .as_u64()
                .filter(|_| live && key == active)
                .map(|at| now_ms().saturating_sub(at))
                .unwrap_or(0);
            span_precise(timing[key].as_u64().unwrap_or(0).saturating_add(extra))
        };
        let partial = if r["activity"]["gap"] == true {
            tr(" (partial)")
        } else {
            ""
        };
        lines.push(Line::from(
            format!(
                "{indent}{term0} {count} · {term1} {}{partial}",
                duration("modelMs"),
                term0 = tr("Requests"),
                term1 = tr("model")
            )
            .fg(MUTED),
        ));
        lines.push(Line::from(
            format!(
                "{indent}{term0} {} · {term1} {}",
                duration("toolMs"),
                duration("betweenMs"),
                term0 = tr("Tools"),
                term1 = tr("between")
            )
            .fg(MUTED),
        ));
    }
    let mut quota = r["quotaWaitMs"].as_u64().unwrap_or(0);
    if r["status"] == "waiting_quota"
        && r["quotaWait"]["selector"].is_null()
        && let Some(start) = r["quotaWait"]["since"].as_u64()
    {
        quota = quota.saturating_add(now_ms().saturating_sub(start));
    }
    let s = &r["supervision"];
    let mut excess = 0;
    if s["attempt"].is_string()
        && s["attempt"] == r["attempt"]
        && let Some(threshold) = s["quietThreshold"].as_u64()
    {
        let end = r["ended"]
            .as_u64()
            .or_else(|| (r["status"] == "running").then(now_ms));
        excess = s["excessMs"]
            .as_u64()
            .unwrap_or(0)
            .saturating_add(end.unwrap_or(0).saturating_sub(threshold));
    }
    for (label, ms) in [(tr("Quota wait"), quota), (tr("Beyond idle limit"), excess)] {
        if ms > 0 {
            lines.push(Line::from(
                format!("{indent}{label} {}", span_precise(ms)).fg(MUTED),
            ));
        }
    }
    let metrics = &timing["tokens"];
    if let Some(context) = metrics["context"].as_u64() {
        let peak = metrics["peak"].as_u64().unwrap_or(context);
        lines.push(Line::from(
            format!(
                "{indent}{loc0} {context} · {term0} {peak}",
                loc0 = tr("Context"),
                term0 = tr("peak")
            )
            .fg(MUTED),
        ));
        for (key, label) in [
            ("cacheRead", tr("Cache read")),
            ("output", tr("Output")),
            ("reasoning", tr("Reasoning used")),
        ] {
            if let Some(tokens) = metrics[key].as_u64() {
                lines.push(Line::from(
                    format!("{indent}{label} {tokens} {term0}", term0 = tr("tokens")).fg(MUTED),
                ));
            }
        }
    }
    if r["activity"]["gap"] != true {
        for (key, label) in [
            ("output", tr("Last response output")),
            ("reasoning", tr("Last response reasoning")),
        ] {
            if let Some(n) = timing["lastUsage"][key].as_u64() {
                lines.push(Line::from(
                    format!("{indent}{label} {n} {}", tr("tokens")).fg(MUTED),
                ));
            }
        }
    }
    if let (Some(ok), Some(failed)) = (
        r["activity"]["completed"].as_u64(),
        r["activity"]["failed"].as_u64(),
    ) {
        lines.push(Line::from(
            format!(
                "{indent}{term0} {} · {term1} {failed}",
                ok.saturating_add(failed),
                term0 = tr("Tool calls"),
                term1 = tr("failed")
            )
            .fg(MUTED),
        ));
    }
    for (key, label) in [
        ("repeatedFailures", tr("Repeated failures")),
        ("repeatedWrites", tr("Large rewrites")),
    ] {
        if let Some(count) = r["activity"][key].as_u64().filter(|n| *n > 0) {
            lines.push(Line::from(format!("{indent}{label} {count}").fg(WARN)));
        }
    }
    if let Some(last) = r["supervision"]["last"].as_object()
        && let Some(decision) = last.get("decision").and_then(Value::as_str)
    {
        let when = last
            .get("at")
            .and_then(Value::as_u64)
            .map(utc_time)
            .unwrap_or_default();
        let reason = last
            .get("reason")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(|s| format!(" · {}", truncate(s, 100)))
            .unwrap_or_default();
        lines.push(Line::from(
            format!(
                "{indent}{term0}: {} ({when}){reason}",
                sanitize(decision),
                term0 = tr("Last inspection")
            )
            .fg(MUTED),
        ));
    }
    if let Some(stop) = r["interrupt"].as_object() {
        let actor = stop.get("actor").and_then(Value::as_str).unwrap_or("user");
        let when = stop
            .get("at")
            .and_then(Value::as_u64)
            .map(utc_time)
            .unwrap_or_default();
        let reason = stop
            .get("reason")
            .and_then(Value::as_str)
            .map(|s| format!(" · {}", truncate(s, 100)))
            .unwrap_or_default();
        lines.push(Line::from(
            format!(
                "{indent}{term0} {} ({when}){reason}",
                sanitize(actor),
                term0 = tr("Stop approved by")
            )
            .fg(WARN),
        ));
    }
    if let Some(int) = r["interruption"].as_object() {
        let cause = stop_label(int.get("cause").and_then(Value::as_str).unwrap_or("exit"));
        let est = sanitize(
            int.get("established")
                .and_then(Value::as_str)
                .unwrap_or("receipt"),
        );
        let ops = int.get("operations");
        let mut parts = vec![format!("{loc0}: {cause} ({est})", loc0 = tr("Interrupted"))];
        if let Some(summary) = ops_summary(
            ops.and_then(|o| o["completed"].as_u64()).unwrap_or(0),
            ops.and_then(|o| o["failed"].as_u64()).unwrap_or(0),
            ops.and_then(|o| o["interrupted"].as_u64()).unwrap_or(0),
        ) {
            parts.push(summary);
        }
        if int.get("unknownEffects").and_then(Value::as_bool) == Some(true) {
            parts.push(tr("unknown effects").into());
        } else if int.get("eligible").and_then(Value::as_bool) == Some(true) {
            parts.push(tr("continuable").into());
        }
        lines.push(Line::from(
            format!("{indent}{}", parts.join(" · ")).fg(DANGER),
        ));
        if let Some(action) = recovery_action(r) {
            let change = match r["interruption"]["recovery"]["change"].as_str() {
                Some("changed") => Some(tr("Workspace changed")),
                Some("unchanged") => Some(tr("No workspace change")),
                Some("unknown") => Some(tr("Workspace comparison unavailable")),
                _ => None,
            };
            let note = change.map(|s| format!(" · {s}")).unwrap_or_default();
            lines.push(Line::from(format!("{indent}{action}{note}").fg(WARN)));
        }
    }
    if let Some((text, color)) = retry_line(r) {
        lines.push(Line::from(format!("{indent}{text}").fg(color)));
    }
    let Some(run_id) = r["id"].as_str() else {
        return;
    };
    if !app.online && app.activity.contains_key(run_id) {
        lines.push(Line::from(
            format!(
                "{indent}{loc0} · cached activity may be stale",
                loc0 = tr("Offline")
            )
            .fg(DANGER),
        ));
    }
    if let Some(view) = app.activity.get(run_id) {
        progress::history(lines, r, view, max_items, indent);
    } else if let Some(err) = app.activity_error.get(run_id) {
        lines.push(Line::from(
            format!(
                "{indent}{term0} · {}",
                truncate(err, 80),
                term0 = tr("Activity details unavailable")
            )
            .fg(MUTED),
        ));
    }
}

pub(crate) fn history_label(lines: &mut Lines, r: &Value, panel_width: Option<u16>) {
    if r["earlierVersion"] != true {
        return;
    }
    // The reader wraps logical lines itself. The activity panel clips
    // them, so fit each notice inside its own columns before painting.
    let mut note = |text: &str| {
        if let Some(width) = panel_width {
            let available = usize::from(width.saturating_sub(2));
            for row in crate::markdown::wrap_plain_limited(text, available, usize::MAX) {
                lines.push(Line::from(format!("  {row}").fg(MUTED)));
            }
        } else {
            lines.push(Line::from(format!("  {text}").fg(MUTED)));
        }
    };
    note(tr("Recorded by an earlier version"));
    if r["issue"] == "timeout"
        && r["timeoutMs"].is_null()
        && r["hardLimitMs"].is_null()
        && r["supervision"]["hardLimitMs"].is_null()
    {
        note(tr("The 15-minute limit no longer applies."));
    }
}

fn takeover(lines: &mut Lines, r: &Value) {
    let text = match r["takeover"].as_str() {
        Some("finishing") => format!(
            "{} {}",
            tr("Finishing executor jobs"),
            r["parallel"]["running"].as_u64().unwrap_or_default()
        ),
        Some("pending") => tr("Takeover pending").to_owned(),
        Some("review") => tr("Executor review").to_owned(),
        Some("resumed") => tr("Architect resumed").to_owned(),
        _ => return,
    };
    lines.push(Line::from(
        format!("   {} · {text}", tr("Delegation off")).fg(MUTED),
    ));
}

pub(crate) fn architect_progress(lines: &mut Lines, r: &Value, now: u64, width: usize) {
    takeover(lines, r);
    if r["parent"].is_string() || r["status"] != "running" || !r["ended"].is_null() {
        return;
    }
    wait_lines(lines, r, now, false);
    progress::latest(lines, r, width);
    if r["inputClosed"] == true {
        let hint = if r["stoppingForInput"] == true {
            tr("   Stopping client · correction held until exit")
        } else if r["endingForInput"] == true {
            tr("   Ending turn · message held until exit")
        } else if r["canStopAndSend"] == true {
            tr("   Input closed · Ctrl+X stop & send · Ctrl+E queue")
        } else if r["canEndAndSend"] == true {
            tr("   Input closed · Ctrl+X end turn & send · Ctrl+E queue")
        } else {
            tr("   Input closed · Ctrl+E queues the next turn")
        };
        lines.push(Line::from(hint.fg(WARN)));
    }
    let start = segments(r)
        .last()
        .and_then(|s| s["started"].as_u64())
        .or_else(|| r["started"].as_u64())
        .unwrap_or_default();
    let age = r["activity"]["lastProgressAt"]
        .as_u64()
        .filter(|&at| at >= start)
        .map(|at| {
            format!(
                "{} {term0}",
                span_precise(now.saturating_sub(at)),
                term0 = tr("ago")
            )
        })
        .unwrap_or_else(|| tr("unknown").into());
    lines.push(Line::from(
        format!("   {loc0} {age}", loc0 = tr("Last progress")).fg(MUTED),
    ));
}

fn run_details(lines: &mut Lines, app: &App, r: &Value, width: usize) {
    parallel_lines(lines, r, true);
    job_lines(lines, r, true);
    let (role, duration) = if let Some(parent) = r["parent"].as_str() {
        let owner = match (r["executor"].as_str(), &r["executorRoute"]) {
            (Some(alias), _) => format!("{loc0} {alias}", loc0 = tr("Executor")),
            (_, route) if route.is_object() => format!(
                "{term0} {} · {}",
                route["route"].as_str().unwrap_or("?"),
                route["model"].as_str().unwrap_or("?"),
                term0 = tr("Route")
            ),
            _ => tr("Executor ?").into(),
        };
        (
            format!(
                "  ↳ {owner} · {} · {term0} {:.8}",
                r["category"].as_str().unwrap_or("?"),
                parent,
                term0 = tr("parent")
            ),
            elapsed(r),
        )
    } else {
        turn_identity(app, r)
    };
    let usage = if r["usage"].is_null() {
        tr("unknown").into()
    } else {
        r["usage"].to_string()
    };
    lines.push(Line::from(
        format!(
            " {role} · {} · {term0} {} · {term1} {usage}",
            state(r),
            duration,
            term0 = tr("Time"),
            term1 = tr("Usage")
        )
        .fg(MUTED),
    ));
    if r["parent"].is_null() && !segments(r).is_empty() {
        lines.push(Line::from(
            format!("   {} {}", tr("Total run time"), elapsed(r)).fg(MUTED),
        ));
    }
    history_label(lines, r, None);
    if let Some(platform) = r["executorTarget"]["platform"].as_str() {
        let target = &r["executorTarget"];
        let decision = &r["executorDecision"];
        let model = target["model"].as_str().unwrap_or("?");
        let native = target["modelId"].as_str().unwrap_or("?");
        let reason = if decision["emergency"] == true {
            tr("emergency allowance")
        } else {
            decision["reason"].as_str().unwrap_or(tr("bound session"))
        };
        let trial = if decision["trial"] == true {
            tr(" · recovery trial")
        } else {
            ""
        };
        lines.push(Line::from(
            format!("   {platform} · {model} → {native} · {reason}{trial}").fg(CURSOR),
        ));
        if decision["selected"] == true {
            let note = decision["explanation"]
                .as_str()
                .map(|s| format!(" · {s}"))
                .unwrap_or_default();
            lines.push(Line::from(
                format!("   {loc0}{note}", loc0 = tr("Local selector")).fg(MUTED),
            ));
        }
    }
    if r["status"] == "waiting_quota" {
        let check = r["quotaWait"]["checkAt"]
            .as_u64()
            .map(|at| {
                let seconds = at.saturating_sub(now_ms()).div_ceil(1000);
                if r["quotaWait"]["selector"] == "paused" {
                    format!("{loc0} {seconds}s", loc0 = tr("Next selection in"))
                } else {
                    format!("{loc0} {seconds}s", loc0 = tr("Next quota check in"))
                }
            })
            .unwrap_or_else(|| {
                if r["quotaWait"]["selector"] == "pending" {
                    tr("Waiting for local selector").into()
                } else if r["parent"].is_string() {
                    tr("Waiting for executor availability").into()
                } else {
                    tr("Waiting for fresh quota evidence").into()
                }
            });
        lines.push(Line::from(
            format!("   {check} · {loc0}", loc0 = tr("X to cancel")).fg(WARN),
        ));
    }
    if let Some(check) = supervision(r, true) {
        lines.push(Line::from(format!("   {check}").fg(MUTED)));
    }
    let now = now_ms();
    architect_progress(lines, r, now, width);
    if let Some(step) = current_step(r, now) {
        lines.push(Line::from(format!("   {step}").fg(FG)));
    }
    subagent_lines(lines, r, width, true);
    activity_detail_lines(lines, app, r, 12, "   ");
    if r["reviewStartedAt"].is_number() {
        lines.push(Line::from(tr("   Architect review started").fg(MUTED)));
    }
    if r["parent"].is_string()
        && matches!(r["status"].as_str(), Some("failed" | "uncertain"))
        && let Some(reason) = r["result"].as_str()
    {
        lines.push(Line::from(
            format!("   {}", truncate(&markdown::headline(reason), 160)).fg(DANGER),
        ));
    }
    for blocker in items(&r["blockedBy"]) {
        if let Some(owner) = items(&app.data["runs"])
            .iter()
            .find(|other| other["id"] == *blocker)
        {
            let subject = owner["subject"].as_str().unwrap_or_default();
            let cwd = items(&app.data["subjects"])
                .iter()
                .find(|s| s["id"] == subject)
                .and_then(|s| s["cwd"].as_str())
                .unwrap_or_default();
            lines.push(Line::from(
                format!(
                    " {term0} {} · {} · {} · {:.8}",
                    app.title(subject),
                    state(owner),
                    cwd,
                    blocker.as_str().unwrap_or_default(),
                    term0 = tr("Blocked by")
                )
                .fg(WARN),
            ));
        }
    }
    if let Some(at) = r["activityAt"].as_u64()
        && r["ended"].is_null()
    {
        lines.push(Line::from(
            format!(
                " {term0} {} {term1}",
                span_precise(now_ms().saturating_sub(at)),
                term0 = tr("Last activity"),
                term1 = tr("ago")
            )
            .fg(MUTED),
        ));
    }
    if r["activity"]["current"].is_null()
        && let Some(p) = r["progress"].as_str()
    {
        lines.push(Line::from(format!(" {}", sanitize(p)).fg(FG)));
    }
}

fn interrupted_card(lines: &mut Lines, app: &App, r: &Value, input: &Value) {
    let parts = segments(r);
    let Some(index) = parts.iter().position(|s| s["id"] == input["id"]) else {
        return;
    };
    previous_card(lines, app, r, index);
}

fn previous_card(lines: &mut Lines, app: &App, r: &Value, index: usize) {
    let parts = segments(r);
    let Some(next) = parts.get(index) else { return };
    let prior = if index == 0 { r } else { &parts[index - 1] };
    let (Some(start), Some(end)) = (prior["started"].as_u64(), next["started"].as_u64()) else {
        return;
    };
    let label = command_label(app, r, prior["id"].as_str().unwrap_or_default());
    lines.push(Line::from(
        format!(
            " ▸ {label} · {term0} · {}",
            span_precise(end.saturating_sub(start)),
            term0 = if next["superseded"] == true {
                tr("Superseded")
            } else {
                tr("Interrupted")
            }
        )
        .fg(MUTED),
    ));
    lines.push(Line::default());
}

// A confirmed interruption changes the visible command and its clock
// even though the daemon keeps the architect run.
fn turn_identity(app: &App, r: &Value) -> (String, String) {
    let correction = segments(r).last();
    let label = architect_label(app, r);
    let duration = correction
        .and_then(|s| s["started"].as_u64())
        .map(|started| {
            let end = preview(r)
                .and_then(|p| p["at"].as_u64())
                .or_else(|| r["interruptTimeline"]["answeredAt"].as_u64())
                .or_else(|| r["ended"].as_u64())
                .or_else(|| {
                    (r["status"] == "uncertain")
                        .then(|| r["activityAt"].as_u64())
                        .flatten()
                })
                .unwrap_or_else(now_ms);
            span_precise(end.saturating_sub(started))
        })
        .unwrap_or_else(|| elapsed(r));
    (label, duration)
}

fn turn_summary(lines: &mut Lines, app: &App, r: &Value, width: usize, latest: bool) {
    if r["ended"].is_null() {
        parallel_lines(lines, r, false);
    }
    if let Some(jobs) = r["group"]["jobs"].as_array() {
        lines.push(Line::from(
            format!("  {} · {}", tr("Open jobs"), jobs.len()).fg(ACCENT),
        ));
    }
    let (label, duration) = turn_identity(app, r);
    lines.push(Line::from(
        format!(
            " ▸ {} · {} · {} · {term0}",
            label,
            state(r),
            duration,
            term0 = tr("Enter to expand")
        )
        .fg(card_phase(r).1),
    ));
    history_label(lines, r, None);
    let now = now_ms();
    architect_progress(lines, r, now, width);
    if let Some(step) = current_step(r, now) {
        lines.push(Line::from(format!("   {step}").fg(FG)));
    }
    subagent_lines(lines, r, width, latest);
    if r["activity"]["gap"] == true {
        lines.push(Line::from(
            tr("   Activity incomplete · gap recorded").fg(WARN),
        ));
    }
    if !app.online && r["status"] == "running" {
        lines.push(Line::from(
            tr("   Offline · activity may be stale").fg(DANGER),
        ));
    }
}

#[derive(Default)]
struct Turn {
    parent: Option<usize>,
    children: Vec<usize>,
    entries: Vec<(usize, Option<usize>)>,
    inputs: Vec<usize>,
    held: Vec<(Message, usize)>,
}

fn held_turn(input: &Value) -> bool {
    input["mode"] == "queue" && input["status"] == "held"
}

// Keep snapshot indices as reader addresses. A child, a correction or a
// late answer can arrive long after the request that owns it.
fn turns(app: &App, id: &str, inputs: &[&Value]) -> Vec<Turn> {
    let runs = items(&app.data["runs"])
        .iter()
        .enumerate()
        .filter(|(_, r)| r["subject"] == id);
    let mut turns = vec![Turn::default()];
    let mut owners = HashMap::new();
    for (i, r) in runs.clone().filter(|(_, r)| !r["parent"].is_string()) {
        if let Some(run) = r["id"].as_str() {
            owners.insert(run, turns.len());
        }
        turns.push(Turn {
            parent: Some(i),
            ..Turn::default()
        });
    }
    // Detached fragments of older history have no parent in this view.
    // Keep them with the preamble, outside the latest turn.
    for (i, r) in runs.filter(|(_, r)| r["parent"].is_string()) {
        let order = r["parent"]
            .as_str()
            .and_then(|p| owners.get(p))
            .copied()
            .unwrap_or(0);
        turns[order].children.push(i);
        if let Some(child) = r["id"].as_str() {
            owners.insert(child, order);
        }
    }
    let indices: HashMap<_, _> = inputs
        .iter()
        .enumerate()
        .filter_map(|(i, input)| Some((input["id"].as_str()?, i)))
        .collect();
    let mut position = 0;
    let mut linked = HashSet::new();
    for (index, e) in items(&app.data["entries"])
        .iter()
        .enumerate()
        .filter(|(_, e)| e["subject"] == id)
    {
        let input = e["inputId"]
            .as_str()
            .and_then(|key| indices.get(key))
            .copied();
        let mut receipt = None;
        if let Some(i) = input {
            if e["role"] == "You" {
                if linked.insert(i) {
                    receipt = Some(i);
                }
            } else if e["kind"] == "status"
                && e["role"] == "Not delivered"
                && inputs[i]["mode"] == "queue"
            {
                // A cancelled held turn has just one permanent entry.
                linked.insert(i);
            } else if matches!(e["role"].as_str(), Some("Not delivered" | "Needs review")) {
                // Other errors are already part of the input receipt.
                continue;
            }
        }
        let order = e["run"]
            .as_str()
            .or_else(|| input.and_then(|i| inputs[i]["run"].as_str()))
            .and_then(|k| owners.get(k))
            .copied()
            .unwrap_or(position);
        if let Some(i) = receipt.filter(|&i| held_turn(inputs[i])) {
            // The queue belongs to the next turn, even when an older input
            // record still names the worker that originally accepted it.
            turns[order].held.push((Message::Entry(index), i));
        } else {
            turns[order].entries.push((index, receipt));
        }
        position = position.max(order);
    }
    for (index, i) in inputs.iter().enumerate() {
        if i["id"].is_string() && !linked.contains(&index) {
            let order = i["run"]
                .as_str()
                .and_then(|k| owners.get(k))
                .copied()
                .unwrap_or(position);
            if held_turn(i) {
                turns[order].held.push((Message::Input(index), index));
            } else {
                turns[order].inputs.push(index);
            }
        }
    }
    turns
}

pub fn transcript(app: &App, id: &str, expanded: Option<usize>, width: usize) -> (Lines, Starts) {
    let mut starts = vec![];
    let mut lines = vec![];
    let inputs: Vec<_> = items(&app.data["inputs"])
        .iter()
        .filter(|v| v["subject"] == id)
        .collect();
    let entries = items(&app.data["entries"]);
    let runs = items(&app.data["runs"]);
    let turns = turns(app, id, &inputs);
    for (position, turn) in turns.iter().enumerate() {
        let latest = position + 1 == turns.len();
        let children: HashMap<_, _> = turn
            .children
            .iter()
            .filter_map(|&i| Some((runs[i]["id"].as_str()?, i)))
            .collect();
        let mut rendered = HashSet::new();
        for &(index, receipt) in &turn.entries {
            let e = &entries[index];
            // Collapse only typed assignments and reports. Never infer a
            // child from the message's author or its contents.
            if matches!(e["kind"].as_str(), Some("assignment" | "job_result")) {
                if let Some(&i) = e["run"].as_str().and_then(|key| children.get(key)) {
                    if expanded != Some(i) {
                        if latest && rendered.insert(i) {
                            starts.push((lines.len(), Message::Card(i)));
                            card(&mut lines, app, &runs[i], width, false);
                        }
                        continue;
                    }
                } else {
                    starts.push((lines.len(), Message::Entry(index)));
                    lines.push(Line::from(
                        tr("  Delegated job · Enter for details").fg(MUTED),
                    ));
                    lines.push(Line::default());
                    continue;
                }
            }
            if let (Some(parent), Some(i)) = (turn.parent, receipt) {
                interrupted_card(&mut lines, app, &runs[parent], inputs[i]);
            }
            starts.push((lines.len(), Message::Entry(index)));
            if let Some(i) = receipt {
                input_message(&mut lines, inputs[i]);
            } else {
                entry(&mut lines, app, e, width);
            }
        }
        for &index in &turn.inputs {
            if let Some(parent) = turn.parent {
                interrupted_card(&mut lines, app, &runs[parent], inputs[index]);
            }
            starts.push((lines.len(), Message::Input(index)));
            input_message(&mut lines, inputs[index]);
        }
        if let Some(index) = turn.parent {
            preview_entry(&mut lines, &mut starts, app, index, width);
        }
        for &index in &turn.children {
            if expanded == Some(index) {
                starts.push((lines.len(), Message::Run(index)));
                run_details(&mut lines, app, &runs[index], width);
                continue;
            }
            // An older snapshot can omit typed delegation entries.
            let child = &runs[index];
            if !rendered.contains(&index)
                && (!latest
                    || child["earlierVersion"] == true
                    || turn.parent.is_none_or(|p| {
                        child["id"].is_string()
                            && (runs[p]["child"] == child["id"]
                                || items(&runs[p]["group"]["jobs"]).contains(&child["id"]))
                    }))
            {
                starts.push((lines.len(), Message::Card(index)));
                card(&mut lines, app, &runs[index], width, !latest);
            }
        }
        if let Some(index) = turn.parent {
            if expanded == Some(index) {
                starts.push((lines.len(), Message::Run(index)));
                run_details(&mut lines, app, &runs[index], width);
            } else {
                starts.push((
                    lines.len(),
                    if latest {
                        Message::Summary
                    } else {
                        Message::Run(index)
                    },
                ));
                turn_summary(&mut lines, app, &runs[index], width, latest);
            }
        }
        // Keep the next request below even a tall live card or open details.
        // Promotion and cancellation reuse the same entry in normal history.
        for &(address, index) in &turn.held {
            starts.push((lines.len(), address));
            input_message(&mut lines, inputs[index]);
        }
    }
    if let Some(r) = app.active(id).filter(|r| r["status"] == "uncertain") {
        lines.push(Line::from(
            format!(" {} · {}", state(r), tr("Space r to inspect")).fg(WARN),
        ));
    }
    (lines, starts)
}

fn input_message(lines: &mut Lines, input: &Value) {
    message(
        lines,
        &format!("{term0} · {}", receipt(input), term0 = tr("You")),
        input["text"].as_str().unwrap_or(""),
        ACCENT,
    );
}
