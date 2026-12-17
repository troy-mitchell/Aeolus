use crate::{
    shell::{App, items},
    theme::*,
};
use ratatui::prelude::*;
use serde_json::Value;
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

type Lines = Vec<Line<'static>>;
fn message(lines: &mut Lines, role: &str, text: &str, color: Color) {
    lines.push(Line::from(format!(" {role}").fg(color)));
    for l in text.lines() {
        lines.push(Line::from(format!(" {l}").fg(FG)))
    }
    lines.push(Line::default());
}
fn entry(lines: &mut Lines, e: &Value, width: usize) {
    let role = e["role"].as_str().unwrap_or_default();
    if !matches!(
        role,
        "You" | "Error" | "Needs review" | "Not delivered" | "Delegated task"
    ) {
        lines.push(Line::from(format!(" {role}").fg(OK)));
        lines.extend(
            crate::markdown::logical(
                e["text"].as_str().unwrap_or_default(),
                width,
                &Theme::default(),
            )
            .into_iter()
            .map(|mut line| {
                line.spans.insert(0, Span::raw(" "));
                line
            }),
        );
        lines.push(Line::default());
        return;
    }
    message(
        lines,
        role,
        e["text"].as_str().unwrap_or_default(),
        match role {
            "You" => ACCENT,
            "Error" | "Needs review" => DANGER,
            _ => OK,
        },
    );
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Message {
    Prompt(usize),
    Entry(usize),
    Input(usize),
    Run(usize),
    Summary,
    System,
}
pub type Starts = Vec<(usize, Message)>;
pub fn stage(app: &App, width: usize) -> (Lines, Starts) {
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
    for (index, e) in items(&app.data["entries"])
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
        }
    }
    let render_notices = |lines: &mut Lines, starts: &mut Starts, position: usize| {
        for (index, e, error) in &notices[position] {
            starts.push((lines.len(), Message::Entry(*index)));
            if let Some(input) = error {
                message(
                    lines,
                    e["role"].as_str().unwrap_or_default(),
                    &receipt(input),
                    DANGER,
                );
            } else {
                entry(lines, e, width);
            }
        }
    };
    render_notices(&mut lines, &mut starts, 0);
    for (i, x) in xs.iter().enumerate() {
        starts.push((lines.len(), Message::Prompt(i)));
        message(
            &mut lines,
            "You",
            x["text"].as_str().unwrap_or_default(),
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
                entry(&mut lines, e, width);
            }
        }
        let state = match x["kind"]
            .as_str()
            .filter(|s| matches!(*s, "failed" | "interrupted"))
            .or(x["status"].as_str())
        {
            Some("done" | "completed") => None,
            Some("failed") => Some("Failed"),
            Some("interrupted") => Some("Interrupted"),
            Some("unknown" | "uncertain") => Some("Needs review"),
            Some("waiting") => Some("Waiting for reply"),
            Some("waiting_quota") => Some("Waiting for quota"),
            _ => Some("◐ Running"),
        };
        if let Some(label) = state {
            lines.push(Line::from(format!(" {label}").fg(WARN)));
        }
        if let Some(subject) = x["subject"].as_str() {
            lines.push(Line::from(format!(" → {}", app.title(subject)).fg(MUTED)));
        }
        render_notices(&mut lines, &mut starts, i + 1);
    }
    if app.data["mainstage"] == false {
        starts.push((lines.len(), Message::System));
        lines.push(Line::from(
            " Console disabled. Check settings and restart the daemon.".fg(WARN),
        ));
        lines.push(Line::from(
            " Provide models.fast and enable the console to start work.".fg(ACCENT),
        ));
    }
    (lines, starts)
}

fn receipt(input: &Value) -> String {
    match input["status"].as_str() {
        Some("sending") => "Sending".into(),
        Some("queued") => "CLI queued".into(),
        Some("started") => "Running".into(),
        Some("completed") => "Processed".into(),
        status => {
            let label = if status == Some("rejected") {
                "Not delivered"
            } else {
                "Needs review"
            };
            match input["reason"].as_str() {
                Some(reason) if reason.contains(label) => reason.to_owned(),
                Some(reason) if !reason.is_empty() => format!("{label} · {reason}"),
                _ => label.into(),
            }
        }
    }
}
pub fn state(r: &Value) -> &str {
    if r["status"] == "uncertain" {
        return "Needs review";
    }
    if r["cancel"] == true && r["ended"].is_null() {
        return "Cancelling";
    }
    match r["status"].as_str() {
        Some("queued") if !items(&r["blockedBy"]).is_empty() => "Waiting for workspace",
        Some("queued") if r["review"].is_string() => "Review queued",
        Some("running") if r["review"].is_string() => "Reviewing",
        Some("queued") => "Queued",
        Some("running") => "Running",
        Some("delegated") => "Delegating",
        Some("waiting") => "Waiting",
        Some("waiting_quota") if r["quotaWait"]["selector"] == "pending" => "Selecting executor",
        Some("waiting_quota") if r["parent"].is_string() => "Waiting for executor",
        Some("waiting_quota") => "Waiting for quota",
        Some("completed") => "Completed",
        Some("failed") => "Failed",
        Some("cancelled") => "Cancelled",
        _ => "Needs review",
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
fn supervision(r: &Value) -> Option<String> {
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
            format!("Hard limit {} before check · ", span(limit))
        }
        _ => String::new(),
    };
    if let Some(reason) = s["unavailable"]["reason"].as_str() {
        let retry = s["unavailable"]["retryAt"].as_u64().unwrap_or(now);
        return Some(format!(
            "{warning}Inspection unavailable · {reason} · next try in {}",
            span(retry.saturating_sub(now))
        ));
    }
    if s["paused"] == true {
        return Some("Automatic checks paused · review or cancel".into());
    }
    let at = s["checkAt"].as_u64()?;
    let planned = if s["checkReason"] == "planned" {
        "planned "
    } else {
        ""
    };
    Some(format!(
        "{warning}Next {planned}check in {}",
        span(at.saturating_sub(now))
    ))
}
pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn elapsed(r: &Value) -> String {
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
        .map(|(a, b)| format!("{}s", b.saturating_sub(a) / 1000))
        .unwrap_or_else(|| "unknown".into())
}
pub fn transcript(app: &App, id: &str, details: bool, width: usize) -> (Lines, Starts) {
    let mut starts = vec![];
    let mut lines = vec![];
    let inputs = items(&app.data["inputs"])
        .iter()
        .filter(|v| v["subject"] == id);
    let all: HashMap<_, _> = inputs
        .clone()
        .filter_map(|i| Some((i["id"].as_str()?, i)))
        .collect();
    let mut pending = all.clone();
    for (index, e) in items(&app.data["entries"])
        .iter()
        .enumerate()
        .filter(|(_, e)| e["subject"] == id)
    {
        if matches!(e["role"].as_str(), Some("Not delivered" | "Needs review"))
            && e["inputId"].as_str().is_some_and(|id| all.contains_key(id))
        {
            continue;
        }
        starts.push((lines.len(), Message::Entry(index)));
        if e["role"] == "You"
            && let Some(i) = e["inputId"].as_str().and_then(|id| pending.remove(id))
        {
            message(
                &mut lines,
                &format!("You · {}", receipt(i)),
                i["text"].as_str().unwrap_or(""),
                ACCENT,
            );
        } else {
            entry(&mut lines, e, width);
        }
    }
    for (index, i) in inputs
        .enumerate()
        .filter(|(_, i)| pending.contains_key(i["id"].as_str().unwrap_or("")))
    {
        starts.push((lines.len(), Message::Input(index)));
        message(
            &mut lines,
            &format!("You · {}", receipt(i)),
            i["text"].as_str().unwrap_or(""),
            ACCENT,
        );
    }
    let runs = items(&app.data["runs"])
        .iter()
        .filter(|r| r["subject"] == id);
    if details {
        for (index, r) in runs.enumerate() {
            starts.push((lines.len(), Message::Run(index)));
            let role = if let Some(parent) = r["parent"].as_str() {
                let owner = match (r["executor"].as_str(), &r["executorRoute"]) {
                    (Some(alias), _) => format!("Executor {alias}"),
                    (_, route) if route.is_object() => format!(
                        "Route {} · {}",
                        route["route"].as_str().unwrap_or("?"),
                        route["model"].as_str().unwrap_or("?")
                    ),
                    _ => "Executor ?".into(),
                };
                format!(
                    "  ↳ {owner} · {} · parent {:.8}",
                    r["category"].as_str().unwrap_or("?"),
                    parent
                )
            } else {
                format!("Architect {:.8}", r["id"].as_str().unwrap_or_default())
            };
            let usage = if r["usage"].is_null() {
                "unknown".into()
            } else {
                r["usage"].to_string()
            };
            lines.push(Line::from(
                format!(
                    " {role} · {} · Time {} · Usage {usage}",
                    state(r),
                    elapsed(r)
                )
                .fg(MUTED),
            ));
            if let Some(platform) = r["executorTarget"]["platform"].as_str() {
                let target = &r["executorTarget"];
                let decision = &r["executorDecision"];
                let model = target["model"].as_str().unwrap_or("?");
                let native = target["modelId"].as_str().unwrap_or("?");
                let reason = if decision["emergency"] == true {
                    "emergency allowance"
                } else {
                    decision["reason"].as_str().unwrap_or("bound session")
                };
                let trial = if decision["trial"] == true {
                    " · recovery trial"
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
                    lines.push(Line::from(format!("   Local selector{note}").fg(MUTED)));
                }
            }
            if r["status"] == "waiting_quota" {
                let check = r["quotaWait"]["checkAt"]
                    .as_u64()
                    .map(|at| {
                        let seconds = at.saturating_sub(now_ms()).div_ceil(1000);
                        if r["quotaWait"]["selector"] == "paused" {
                            format!("Next selection in {seconds}s")
                        } else {
                            format!("Next quota check in {seconds}s")
                        }
                    })
                    .unwrap_or_else(|| {
                        if r["quotaWait"]["selector"] == "pending" {
                            "Waiting for local selector".into()
                        } else if r["parent"].is_string() {
                            "Waiting for executor availability".into()
                        } else {
                            "Waiting for fresh quota evidence".into()
                        }
                    });
                lines.push(Line::from(format!("   {check} · X to cancel").fg(WARN)));
            }
            if let Some(check) = supervision(r) {
                lines.push(Line::from(format!("   {check}").fg(MUTED)));
            }
            if r["reviewStartedAt"].is_number() {
                lines.push(Line::from("   Architect review started".fg(MUTED)));
            }
            if r["parent"].is_string()
                && matches!(r["status"].as_str(), Some("failed" | "uncertain"))
                && let Some(reason) = r["result"].as_str()
            {
                lines.push(Line::from(
                    format!("   {}", reason.lines().next().unwrap_or_default()).fg(DANGER),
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
                            " Blocked by {} · {} · {} · {:.8}",
                            app.title(subject),
                            state(owner),
                            cwd,
                            blocker.as_str().unwrap_or_default()
                        )
                        .fg(WARN),
                    ));
                }
            }
            if let Some(at) = r["activityAt"].as_u64()
                && r["ended"].is_null()
            {
                lines.push(Line::from(
                    format!(" Last activity {}s ago", now_ms().saturating_sub(at) / 1000).fg(MUTED),
                ));
            }
            if let Some(p) = r["progress"].as_str() {
                lines.push(Line::from(format!(" {p}").fg(FG)));
            }
        }
    } else if let Some(r) = app
        .active(id)
        .or_else(|| runs.rev().find(|r| r["parent"].is_null()))
    {
        starts.push((lines.len(), Message::Summary));
        lines.push(Line::from(
            format!(" ▸ {} · {} · Enter to expand", state(r), elapsed(r)).fg(WARN),
        ));
    }
    if app.active(id).is_some_and(|r| r["status"] == "uncertain") {
        lines.push(Line::from(" Needs review · Space r to inspect".fg(WARN)));
    }
    (lines, starts)
}
