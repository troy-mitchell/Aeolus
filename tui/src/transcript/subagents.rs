use super::Lines;
use crate::{i18n::tr, shell::items, theme::*};
use ratatui::prelude::*;
use serde_json::Value;
use unicode_width::UnicodeWidthStr;

pub(super) fn live_children(run: &Value) -> bool {
    run["parent"].is_null()
        && run["status"] == "running"
        && run["ended"].is_null()
        && !items(&run["activity"]["subagents"]["items"]).is_empty()
}

fn role(row: &Value) -> Option<&'static str> {
    Some(match row["role"].as_str()? {
        "explore" => tr("Explore"),
        "plan" => tr("Plan"),
        "review" => tr("Review"),
        "worker" => tr("Worker"),
        "general" => tr("General"),
        _ => return None,
    })
}

fn phase(row: &Value, live: bool) -> (&'static str, &'static str, Color) {
    match row["status"].as_str() {
        Some("completed") => ("✓", tr("Completed"), OK),
        Some("failed") => ("✗", tr("Failed"), DANGER),
        Some("stopped") => ("■", tr("Stopped"), MUTED),
        Some("running") if live => {
            let label = match row["step"].as_str() {
                Some("read") => tr("Reading"),
                Some("edit") => tr("Editing"),
                Some("write") => tr("Writing"),
                Some("search") => tr("Searching"),
                Some("command") => tr("Running command"),
                Some("tool") => tr("Running tool"),
                Some("reply") => tr("Replying"),
                Some("wait") => tr("Waiting"),
                _ => tr("Running"),
            };
            ("●", label, ACCENT)
        }
        _ => ("?", tr("Unconfirmed"), WARN),
    }
}

// Use one physical row per child, including in the narrow Activity pane.
// Drop optional columns before shortening the status or the token count.
fn child(row: &Value, live: bool, width: usize) -> Option<Line<'static>> {
    let slot = row["slot"].as_u64().filter(|s| (1..=64).contains(s))?;
    let (mark, step, color) = phase(row, live);
    let count = row["tokens"]
        .as_u64()
        .map_or_else(|| "—".into(), |n| n.to_string());
    let label = format!("  #{slot} {mark}");
    let tokens = format!(" · {count} {}", tr("tokens"));
    let mut summary = format!(" {step}");
    let available = width.saturating_sub(label.width() + tokens.width());
    if row["resumed"] == true {
        let resumed = format!(" {} ·{summary}", tr("Resumed"));
        if resumed.width() <= available {
            summary = resumed;
        } else if summary.width() + 2 <= available {
            summary = format!(" ↻{summary}");
        }
    }
    if let Some(role) = role(row)
        && summary.width() + role.width() + 3 <= available
    {
        summary = format!(" {role} ·{summary}");
    }
    if let Some(n) = row["tools"].as_u64() {
        let tools = format!(" · {} {n}", tr("Tools"));
        if summary.width() + tools.width() <= available {
            summary.push_str(&tools);
        }
    }
    if summary.width() > available {
        let compact = format!("#{slot} {mark} {step} · {count}");
        if compact.width() <= width {
            return Some(Line::from(compact.fg(color)));
        }
        summary.clear();
    }
    if label.width() + tokens.width() > width {
        let compact = format!("#{slot} {mark} {count}");
        let text = if compact.width() <= width {
            compact
        } else {
            format!("#{slot} {mark}").chars().take(width).collect()
        };
        return Some(Line::from(text.fg(color)));
    }
    Some(Line::from(vec![
        label.fg(color),
        summary.fg(FG),
        tokens.fg(MUTED),
    ]))
}

pub(crate) fn subagent_lines(lines: &mut Lines, run: &Value, width: usize, details: bool) {
    if !run["parent"].is_null() {
        return;
    }
    let group = &run["activity"]["subagents"];
    let rows = items(&group["items"]);
    if rows.is_empty() {
        return;
    }
    let live = live_children(run);
    let count = rows.len().min(64);
    let more = if group["truncated"] == true || rows.len() > count {
        "+"
    } else {
        ""
    };
    let mut title = format!("  {} {count}{more}", tr("Subagents"));
    if live {
        let running = rows
            .iter()
            .take(count)
            .filter(|row| row["status"] == "running")
            .count();
        let detail = format!(" · {} {running}", tr("Running"));
        if title.width() + detail.width() <= width {
            title.push_str(&detail);
        }
    }
    if title.width() > width {
        title = format!("{count}{more}").chars().take(width).collect();
    }
    lines.push(Line::from(title.fg(ACCENT)));
    if details || live {
        lines.extend(
            rows.iter()
                .take(count)
                .filter_map(|row| child(row, live, width)),
        );
    }
}
