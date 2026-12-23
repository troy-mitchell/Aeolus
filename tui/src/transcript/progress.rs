//! The activity endpoint supplies two bounded streams in one attempt.
//! Keep captions readable through bursts of tools and merge by sequence,
//! never by wall clock, which may move backwards.
use super::{Lines, items, sanitize, stop_label, tool_label, tr};
use crate::{markdown, theme::*};
use ratatui::prelude::*;
use serde_json::Value;
use std::collections::HashSet;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

pub(super) fn caption(value: &Value, limit: usize) -> Option<&str> {
    let raw = value.as_str()?;
    let unsafe_char = |ch: char| {
        ch.is_control() || matches!(ch, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    };
    if raw.len() > limit * 4
        || raw.chars().count() > limit
        || raw.trim().is_empty()
        || raw.chars().any(unsafe_char)
        || sanitize(raw) != raw
    {
        return None;
    }
    Some(raw)
}

pub(crate) fn fit(text: &str, cells: usize) -> String {
    fit_spans(vec![text.to_owned().into()], cells)
        .into_iter()
        .map(|span| span.content)
        .collect()
}

/// Shorten a styled line. The ellipsis has the style of the text it cuts.
pub(crate) fn fit_spans(spans: Vec<Span<'static>>, cells: usize) -> Vec<Span<'static>> {
    if cells == 0 {
        return Vec::new();
    }
    if spans.iter().map(Span::width).sum::<usize>() <= cells {
        return spans;
    }
    let mut left = cells;
    let mut result = Vec::new();
    for span in spans {
        if span.width() < left {
            left -= span.width();
            result.push(span);
            continue;
        }
        let mut text = String::new();
        for cluster in span.content.graphemes(true) {
            if cluster.width() >= left {
                break;
            }
            left -= cluster.width();
            text.push_str(cluster);
        }
        text.push('…');
        result.push(Span::styled(text, span.style));
        break;
    }
    result
}

fn milestone(row: &Value) -> Option<Vec<Span<'static>>> {
    let label = match row["kind"].as_str()? {
        "progress" => tr("Progress"),
        "plan" => tr("Plan"),
        "summary" => tr("Reasoning summary"),
        "child" => {
            let slot = row["slot"].as_u64().filter(|n| (1..=64).contains(n))?;
            let (label, color) = match row["status"].as_str()? {
                "running" => (tr("Started"), ACCENT),
                "completed" => (tr("Completed"), OK),
                "stopped" => (tr("Stopped"), MUTED),
                "failed" => (tr("Failed"), DANGER),
                "unknown" => (tr("Unconfirmed"), WARN),
                _ => return None,
            };
            return Some(vec![
                format!("{} #{slot} · {label}", tr("Subagent")).fg(color),
            ]);
        }
        "continued" => return Some(vec![tr("Architect started another tool").fg(ACCENT)]),
        _ => return None,
    };
    let text = markdown::emphasis(caption(&row["text"], 200)?);
    let mut spans = vec![format!("{label} · ").fg(FG)];
    spans.extend(
        text.into_iter()
            .map(|(text, style)| text.fg(FG).add_modifier(style)),
    );
    Some(spans)
}

pub(super) fn latest(lines: &mut Lines, run: &Value, width: usize) {
    if let Some(count) = super::background_commands(run) {
        lines.push(Line::from(
            format!("   {} {count}", tr("Background commands")).fg(MUTED),
        ));
    }
    let start = super::segments(run)
        .last()
        .and_then(|s| s["started"].as_u64())
        .or_else(|| run["started"].as_u64());
    let at = run["activity"]["latest"]["at"].as_u64();
    if run["parent"].is_null()
        && run["status"] == "running"
        && run["ended"].is_null()
        && at >= start
        && let Some(update) = milestone(&run["activity"]["latest"])
    {
        let mut spans = fit_spans(update, width.saturating_sub(3));
        spans.insert(0, Span::raw("   "));
        lines.push(Line::from(spans));
    }
}

fn event(row: &Value) -> Option<(String, Color)> {
    Some(match row["kind"].as_str()? {
        "tool.started" => (format!("… {}", tool_label(row)), MUTED),
        "tool.ended" if row["outcome"] == "failed" => {
            (format!("✗ {} ({})", tool_label(row), tr("failed")), DANGER)
        }
        "tool.ended" => (format!("✓ {}", tool_label(row)), OK),
        "request.failed" => (
            format!(
                "{} ({})",
                tr("Request failed"),
                stop_label(row["error"].as_str().unwrap_or("other"))
            ),
            WARN,
        ),
        "overflow" => (tr("Activity limit reached (records omitted)").into(), WARN),
        "gap" => (tr("Activity gap recorded").into(), WARN),
        _ => return None,
    })
}

pub(super) fn history(lines: &mut Lines, run: &Value, view: &Value, limit: usize, indent: &str) {
    let tail = items(&view["tail"]);
    let closed: HashSet<_> = tail
        .iter()
        .filter_map(|row| row["startedSeq"].as_u64())
        .collect();
    let mut tools = tail
        .iter()
        .filter_map(|row| {
            if row["kind"] == "tool.started"
                && (run["status"] != "running"
                    || row["seq"].as_u64().is_some_and(|seq| closed.contains(&seq)))
            {
                return None;
            }
            let (text, color) = event(row)?;
            Some((row, vec![text.fg(color)]))
        })
        .collect::<Vec<_>>();
    let omitted = tools.len().saturating_sub(limit);
    tools.drain(..omitted);
    let notes = items(&view["notes"]);
    let count = if limit <= 6 { limit } else { 40 };
    let mut trimmed = omitted > 0;
    if run["parent"].is_null() {
        trimmed |= notes.len() > count || view["notesTruncated"] == true;
        for row in notes.iter().skip(notes.len().saturating_sub(count)) {
            if row["seq"].is_u64()
                && let Some(note) = milestone(row)
            {
                tools.push((row, note));
            }
        }
    }
    if trimmed || view["summary"]["gap"] == true || run["activity"]["gap"] == true {
        lines.push(Line::from(
            format!("{indent}{}", tr("Activity history truncated or incomplete")).fg(WARN),
        ));
    }
    tools.sort_by_key(|(row, _)| row["seq"].as_u64().unwrap_or_default());
    for (row, text) in tools {
        let mut spans = vec![Span::raw(indent.to_owned())];
        if limit > 6
            && !notes.is_empty()
            && let Some(ms) = row["at"].as_u64()
        {
            let s = ms / 1000;
            spans.push(
                format!(
                    "{:02}:{:02}:{:02} UTC · ",
                    s / 3600 % 24,
                    s / 60 % 60,
                    s % 60
                )
                .fg(MUTED),
            );
        }
        spans.extend(text);
        lines.push(Line::from(spans));
    }
}
