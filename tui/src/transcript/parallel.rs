use super::{Lines, sanitize};
use crate::{i18n::tr, shell::items, theme::*};
use ratatui::prelude::*;
use serde_json::Value;

fn reason(value: &Value) -> Option<&'static str> {
    Some(match value.as_str()? {
        "single_outcome" => tr("One outcome"),
        "dependency" => tr("Prerequisite required"),
        "shared_state" => tr("Shared writes"),
        "isolation_unavailable" => tr("Isolation unavailable"),
        "user_requested" => tr("Requested by user"),
        "revision" => tr("Focused revision"),
        _ => return None,
    })
}

// Use the daemon's counts. In particular, an uncertain worker retains
// its claim but must not appear to be doing useful work.
pub(crate) fn parallel_lines(lines: &mut Lines, run: &Value, details: bool) {
    let p = &run["parallel"];
    let limits = &p["limits"];
    let (Some(active), Some(global), Some(project)) = (
        p["running"].as_u64(),
        limits["global"].as_u64(),
        limits["project"].as_u64(),
    ) else {
        return;
    };
    let mut summary = format!("  {} {active}/{}", tr("Workers"), global.min(project));
    if let Some(peak) = p["peak"].as_u64() {
        summary.push_str(&format!(" · {} {peak}", tr("Peak")));
    }
    if let Some(count) = p["queued"].as_u64().filter(|&n| n > 0) {
        summary.push_str(&format!(" · {} {count}", tr("Queued")));
    }
    lines.push(Line::from(summary.fg(ACCENT)));
    for (key, label) in [
        ("quota", tr("Waiting for quota")),
        ("uncertain", tr("Uncertain")),
        ("reviews", tr("Awaiting review")),
    ] {
        if let Some(n) = p[key].as_u64().filter(|&n| n > 0) {
            lines.push(Line::from(format!("  {label} {n}").fg(MUTED)));
        }
    }
    if let Some(n) = p["consecutiveSerial"].as_u64().filter(|&n| n > 0) {
        let mut text = format!("  {} ×{n}", tr("Serial"));
        if let Some(label) = reason(&p["serialReason"]) {
            text.push_str(&format!(" · {label}"));
        }
        lines.push(Line::from(text.fg(MUTED)));
    }
    if details && let Some(account) = limits["account"].as_u64() {
        lines.push(Line::from(
            format!(
                "  {} {global}/{project}/{account}",
                tr("Limits (global/project/account)")
            )
            .fg(MUTED),
        ));
    }
}

pub(crate) fn claims(lines: &mut Lines, job: &Value, details: bool) {
    if details && let Some(label) = reason(&job["serialReason"]) {
        lines.push(Line::from(
            format!("  {} · {label}", tr("Serial")).fg(MUTED),
        ));
    }
    let resources = items(&job["member"]["resources"])
        .iter()
        .filter_map(Value::as_str)
        .map(sanitize)
        .collect::<Vec<_>>();
    if !resources.is_empty()
        && (details || matches!(job["status"].as_str(), Some("running" | "uncertain")))
    {
        lines.push(Line::from(
            format!("  {} · {}", tr("Exclusive resources"), resources.join(", ")).fg(MUTED),
        ));
    }
    for holder in items(&job["resourceHolders"]) {
        let (Some(resource), Some(id)) = (holder["resource"].as_str(), holder["job"].as_str())
        else {
            continue;
        };
        let name = holder["name"].as_str().map(sanitize).unwrap_or_default();
        lines.push(Line::from(
            format!(
                "  {} · {} · {name} {:.8}",
                tr("Blocked by"),
                sanitize(resource),
                sanitize(id)
            )
            .fg(WARN),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parallel_fields_are_optional_and_reasons_are_typed() {
        let mut lines = Lines::new();
        parallel_lines(&mut lines, &json!({}), true);
        claims(&mut lines, &json!({"serialReason":"unsupported"}), true);
        assert!(lines.is_empty());
        for value in [
            "single_outcome",
            "dependency",
            "shared_state",
            "isolation_unavailable",
            "user_requested",
            "revision",
        ] {
            assert!(reason(&json!(value)).is_some());
        }
        let parent = json!({"parallel":{"running":1,"queued":2,"uncertain":1,"reviews":2,"quota":1,
            "consecutiveSerial":4,"serialReason":"shared_state","limits":{"global":2,"project":3,"account":1}}});
        parallel_lines(&mut lines, &parent, true);
        let text = lines
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("\n");
        for part in [
            "Workers 1/2",
            "Queued 2",
            "Uncertain 1",
            "Waiting for quota 1",
            "Awaiting review 2",
            "Serial ×4 · Shared writes",
            "2/3/1",
        ] {
            assert!(text.contains(part), "{text}");
        }
        assert!(!text.contains("Peak"));
        crate::i18n::select(Some("zh-CN"));
        lines.clear();
        parallel_lines(&mut lines, &parent, false);
        crate::i18n::select(None);
        assert!(lines[0].to_string().contains("执行器 1/2"));
        assert!(lines.last().unwrap().to_string().contains("共用写入目标"));
    }
}
