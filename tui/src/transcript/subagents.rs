use super::{
    Lines, now_ms,
    progress::{caption, fit},
};
use crate::{i18n::tr, markdown::unmarked, shell::items, theme::*};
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

// Token ticks must not prolong a stale caption. The attached observation
// time is independent of the last tool or count and belongs to this child.
fn description(row: &Value, live: bool, step: &str, now: u64) -> String {
    let title = caption(&row["title"], 80).map(unmarked);
    if !live || row["status"] != "running" {
        return title.map_or_else(|| step.into(), |t| format!("{step} · {t}"));
    }
    for key in ["summary", "progress"] {
        let field = &row[key];
        if let Some(at) = field["at"].as_u64()
            && at > 0
            && at <= now.saturating_add(5_000)
            && now.saturating_sub(at) < 120_000
            && let Some(text) = caption(&field["text"], 120)
        {
            return unmarked(text);
        }
    }
    let action = if row["step"] == "command" {
        caption(&row["action"], 120)
    } else {
        None
    };
    let label = action.unwrap_or(step);
    match title {
        Some(t) if row["step"].is_null() || t == label => t,
        Some(t) => format!("{t} · {label}"),
        None => label.into(),
    }
}

// Use one physical row per child, including in the narrow Activity pane.
// Drop optional columns before shortening the status or the token count.
fn child(row: &Value, live: bool, width: usize, now: u64) -> Option<Line<'static>> {
    let slot = row["slot"].as_u64().filter(|s| (1..=64).contains(s))?;
    let (mark, step, color) = phase(row, live);
    let count = row["tokens"]
        .as_u64()
        .map_or_else(|| "—".into(), |n| n.to_string());
    let label = format!("  #{slot} {mark}");
    let tokens = format!(" · {count} {}", tr("tokens"));
    let available = width.saturating_sub(label.width() + tokens.width());
    let mut text = description(row, live, step, now);
    if mark != "●" && text.width() + 1 > available && available < step.width() + 9 {
        text = step.to_owned();
    }
    let mut summary = format!(" {text}");
    if summary.width() > available {
        // Prefer a readable caption to the literal unit in very narrow panes.
        if available < 10 {
            let prefix = format!("#{slot} {mark} ");
            let suffix = format!(" · {count}");
            let space = width.saturating_sub(prefix.width() + suffix.width());
            if space >= 3 {
                return Some(Line::from(vec![
                    prefix.fg(color),
                    fit(&text, space).fg(FG),
                    suffix.fg(MUTED),
                ]));
            }
        }
        summary = fit(&summary, available);
    }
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
    list(lines, run, width, details || live_children(run));
}

pub(super) fn list(lines: &mut Lines, run: &Value, width: usize, show_rows: bool) {
    if !run["parent"].is_null() {
        return;
    }
    let group = &run["activity"]["subagents"];
    let rows = items(&group["items"]);
    if rows.is_empty() {
        return;
    }
    let live = live_children(run);
    let truncated = group["truncated"] == true || rows.len() > 64;
    let (previous, current): (Vec<_>, Vec<_>) = rows
        .iter()
        .take(64)
        .filter(|row| row["slot"].as_u64().is_some_and(|n| (1..=64).contains(&n)))
        .partition(|row| {
            row["previousSession"] == true && row["status"] == "unknown" && row["resumed"] != true
        });
    if !current.is_empty() {
        let count = current.len();
        let more = if truncated && previous.is_empty() {
            "+"
        } else {
            ""
        };
        let mut title = format!("  {} {count}{more}", tr("Subagents"));
        if live {
            let running = current
                .iter()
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
        if show_rows {
            let now = now_ms();
            lines.extend(
                current
                    .into_iter()
                    .filter_map(|row| child(row, live, width, now)),
            );
        }
    }
    if previous.is_empty() {
        return;
    }
    let count = previous.len();
    let mut title = format!(
        "  {} · {count} {}",
        tr("Previous session"),
        tr("unfinished")
    );
    if title.width() > width {
        title = format!("  {} {count}", tr("Previous session"));
    }
    if title.width() > width {
        title = format!("{count} {}", tr("unfinished"));
    }
    lines.push(Line::from(fit(&title, width).fg(MUTED)));
    if show_rows {
        for row in previous {
            let mut text = format!("  #{} ○ {}", row["slot"], tr("Not resumed"));
            if let Some(label) = caption(&row["title"], 80) {
                text.push_str(" · ");
                text.push_str(&unmarked(label));
            }
            lines.push(Line::from(fit(&text, width).fg(MUTED)));
        }
    }
    if truncated {
        lines.push(Line::from(
            fit(tr("More subagents not shown"), width).fg(MUTED),
        ));
    }
}
