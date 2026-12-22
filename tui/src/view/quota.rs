use super::*;
use crate::i18n::tr;
use crate::shell::UsageTarget;
use ratatui::widgets::Borders;
use serde_json::Value;
use unicode_width::UnicodeWidthStr;

fn reset(seconds: u64) -> String {
    let minutes = seconds.div_ceil(60);
    match minutes {
        0..60 => format!("{minutes}m"),
        60..1440 => format!("{}h {}m", minutes / 60, minutes % 60),
        _ => format!("{}d {}h", minutes / 1440, minutes / 60 % 24),
    }
}

fn age(seconds: u64) -> String {
    match seconds {
        0..5 => tr("just now").into(),
        5..60 => format!("{seconds}s{}", tr(" ago")),
        60..3600 => format!("{}m{}", seconds / 60, tr(" ago")),
        3600..86400 => format!("{}h{}", seconds / 3600, tr(" ago")),
        _ => format!("{}d{}", seconds / 86400, tr(" ago")),
    }
}

#[derive(Clone, Copy)]
enum Refresh {
    Idle,
    Busy,
    Failed,
}

fn refresh_status(app: &App, target: &UsageTarget) -> Refresh {
    if !app.online {
        return Refresh::Idle;
    }
    if let Some(path) = target.path() {
        if app.quota_pending.contains(&path) || app.quota_queue.contains(&path) {
            return Refresh::Busy;
        }
        if app.quota_failed.contains(&path) {
            return Refresh::Failed;
        }
    }
    Refresh::Idle
}

fn heading(
    name: &str,
    state: Span<'static>,
    width: usize,
    elapsed: Option<u64>,
    refresh: Refresh,
) -> Line<'static> {
    let label = match refresh {
        Refresh::Idle => None,
        Refresh::Busy => Some(tr("Refreshing").fg(ACCENT)),
        Refresh::Failed => Some(tr("Refresh failed").fg(WARN)),
    };
    if let Some(label) = label {
        let end = width.saturating_sub(label.width() + 4);
        let mut header = Line::from(vec![
            "  ".into(),
            compact(name, end.saturating_sub(3)).bold(),
        ]);
        if state.width() > 0 && header.width() + state.width() + 4 <= end {
            header.push_span("   ");
            header.push_span(state);
        }
        header.push_span(" ".repeat(end.saturating_sub(header.width()).max(1)));
        header.push_span(label);
        return header;
    }
    let mut header = Line::from(vec!["  ".into(), name.to_owned().bold()]);
    if state.width() > 0 {
        header.push_span("   ");
        header.push_span(state);
    }
    if let Some(ms) = elapsed {
        let age = age(ms / 1000);
        let room = width.saturating_sub(header.width() + 4);
        if room > age.width() {
            let label = if room > age.width() + tr("Updated ").width() {
                format!("{loc0} {age}", loc0 = tr("Updated"))
            } else {
                age
            };
            let pad = room - label.width();
            header.push_span(" ".repeat(pad).fg(MUTED));
            header.push_span(label.fg(ACCENT));
        } else {
            let short = age.strip_suffix(tr(" ago")).unwrap_or("now");
            let room = width.saturating_sub(header.width() + 2);
            if room > short.width() {
                header.push_span(" ".repeat(room - short.width()));
                header.push_span(short.to_owned().fg(ACCENT));
            }
        }
    }
    header
}

fn section(
    lines: &mut Vec<Line<'static>>,
    name: &str,
    q: &Value,
    width: usize,
    now: u64,
    refresh: Refresh,
) {
    let windows = items(&q["windows"]);
    let elapsed = q["checkedAt"].as_u64().map(|t| now.saturating_sub(t));
    let stale = elapsed.is_none_or(|ms| ms > 60000);
    let reset_due = windows
        .iter()
        .any(|w| w["cached"] != true && w["resetsAt"].as_u64().is_some_and(|t| t <= now / 1000));
    let state = match q["state"].as_str() {
        Some("available") if !stale && !reset_due => tr("available").fg(ACCENT),
        Some("exhausted") if !stale && !reset_due => tr("exhausted").fg(DANGER),
        _ if reset_due => tr("reset · refresh").fg(WARN),
        _ if q["pendingConfirmation"] == true => tr("confirming").fg(WARN),
        _ if stale && !windows.is_empty() => tr("cached").fg(MUTED),
        _ if !windows.is_empty() => tr("reported").fg(CURSOR),
        _ => tr("no current data").fg(MUTED),
    };
    // Unknown windows can have a request timestamp but no observation.
    let elapsed = elapsed.filter(|_| {
        !windows.is_empty() || matches!(q["state"].as_str(), Some("available" | "exhausted"))
    });
    lines.push(heading(name, state, width, elapsed, refresh));
    let credits = &q["usageCredits"];
    let status = match credits["state"].as_str() {
        Some("disabled") => Some("disabled"),
        Some("limit_reached") => Some("spending limit reached"),
        Some("unavailable") => Some("unavailable"),
        Some("available") => Some("available"),
        _ => None,
    };
    if let Some(status) = status {
        let status = tr(status);
        let cached = if credits["checkedAt"]
            .as_u64()
            .is_none_or(|at| now.saturating_sub(at) > 60000)
        {
            tr(" (cached)")
        } else {
            ""
        };
        lines.push(Line::from(
            format!("  {loc0} · {status}{cached}", loc0 = tr("Usage credits")).fg(MUTED),
        ));
    }
    for denial in items(&q["creditLimits"]) {
        let model = crate::transcript::sanitize(denial["model"].as_str().unwrap_or(tr("Model")));
        lines.push(Line::from(
            format!("  {model} · {loc0}", loc0 = tr("usage credits required")).fg(WARN),
        ));
        if let Some(t) = denial["resetsAt"].as_u64() {
            let remaining = t.saturating_sub(now / 1000);
            let when = if remaining == 0 {
                tr("refresh to check").to_owned()
            } else {
                reset(remaining)
            };
            lines.push(Line::from(
                format!("  {loc0} · {when}", loc0 = tr("Credit reset")).fg(MUTED),
            ));
        }
    }
    for w in windows {
        if w["resetsAt"].as_u64().is_some_and(|at| at <= now / 1000) {
            continue;
        }
        let label = match w["minutes"].as_u64() {
            Some(300) => "5h".to_owned(),
            Some(10080) => "7d".to_owned(),
            Some(n) => format!("{n}m"),
            None => "—".to_owned(),
        };
        let cached = w["cached"] == true
            || w["observedAt"]
                .as_u64()
                .is_some_and(|at| now.saturating_sub(at) >= 60000 && !stale);
        let left = w["usedPercent"]
            .as_f64()
            .map(|n| (100.0 - n).clamp(0., 100.))
            .or_else(|| (w["limited"] == true).then_some(0.0));
        let until = w["resetsAt"]
            .as_u64()
            .map(|t| reset(t.saturating_sub(now / 1000)));
        let mut row = vec![format!("  {label:<6}").fg(FG)];
        if let Some(n) = left {
            let color = if n <= 10.0 { WARN } else { ACCENT };
            let extra = if cached { tr(" (cached)").width() } else { 0 };
            let count = width.saturating_sub(39 + extra).min(22);
            if count >= 4 {
                let fill = (count as f64 * n / 100.).round() as usize;
                row.push("━".repeat(fill).fg(color));
                row.push("━".repeat(count - fill).fg(SELECT));
                row.push("  ".into());
            }
            let percent = if n > 99.99 && n < 100. {
                ">99.99".to_owned()
            } else {
                quantity(n)
            };
            row.push(format!("{percent:>3}% {loc0}", loc0 = tr("left")).fg(FG));
        } else {
            row.push("—".fg(MUTED));
        }
        if cached {
            row.push(tr(" (cached)").fg(MUTED));
        }
        if let Some(t) = until {
            row.push(
                if width >= 39 {
                    format!("   {loc0} {t}", loc0 = tr("resets in"))
                } else {
                    format!("  ↻ {t}")
                }
                .fg(CURSOR),
            );
        }
        lines.push(Line::from(row));
    }
}

fn compact(label: &str, limit: usize) -> String {
    use unicode_segmentation::UnicodeSegmentation;
    if label.width() <= limit {
        return label.to_owned();
    }
    let mut out = String::new();
    for g in label.graphemes(true) {
        if out.width() + g.width() >= limit {
            break;
        }
        out.push_str(g);
    }
    out.push('…');
    out
}

fn quantity(n: f64) -> String {
    if n > 0. && n < 0.01 {
        return "<0.01".to_owned();
    }
    format!("{n:.2}")
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_owned()
}

// Keep a number and its unit together when an account card narrows.
fn field(
    lines: &mut Vec<Line<'static>>,
    row: &mut Line<'static>,
    width: usize,
    value: Span<'static>,
) {
    if row.width() > 0 && row.width() + value.width() + 4 > width {
        lines.push(std::mem::take(row));
    }
    let indent = if row.width() == 0 && value.width() + 6 <= width {
        "    "
    } else {
        "  "
    };
    row.push_span(indent);
    row.push_span(value);
}

fn progress(
    lines: &mut Vec<Line<'static>>,
    row: &mut Line<'static>,
    width: usize,
    amount: Span<'static>,
    ratio: f64,
    percent: bool,
) {
    let ratio = ratio.clamp(0., 1.);
    let pct = if ratio > 0. && ratio < 0.001 {
        "<0.1%".to_owned()
    } else if ratio > 0.999 + f64::EPSILON && ratio < 1. {
        // Dividing a displayed 99.9 by 100 can round one ULP above 0.999.
        ">99.9%".to_owned()
    } else {
        format!("{:.1}%", ratio * 100.)
    };
    let extra = if percent { pct.len() + 2 } else { 0 };
    let bar = width
        .saturating_sub(row.width() + amount.width() + extra + 8)
        .min(16);
    if bar >= 6 {
        let fill = (ratio * bar as f64).round() as usize;
        row.push_span("  ");
        row.push_span(
            "━"
                .repeat(fill)
                .fg(if ratio <= 0.1 { WARN } else { ACCENT }),
        );
        row.push_span("─".repeat(bar - fill).fg(SELECT));
    }
    if amount.width() + 2 > width
        && let Some((left, total)) = amount.content.split_once('/')
    {
        field(
            lines,
            row,
            width,
            Span::styled(format!("{left}/"), amount.style),
        );
        field(
            lines,
            row,
            width,
            Span::styled(total.to_owned(), amount.style),
        );
    } else {
        field(lines, row, width, amount);
    }
    if percent {
        if row.width() + extra + 4 <= width {
            let space = width - row.width() - pct.len() - 4;
            row.push_span(" ".repeat(space));
            row.push_span(pct.fg(MUTED));
            lines.push(std::mem::take(row));
        } else {
            lines.push(std::mem::take(row));
            field(
                lines,
                row,
                width,
                format!("{pct} {loc0}", loc0 = tr("left")).fg(MUTED),
            );
        }
    }
}

fn counter(lines: &mut Vec<Line<'static>>, item: &Value, width: usize, now: u64) {
    let used = item["used"].as_f64();
    let unlimited = item["unlimited"] == true;
    if unlimited && used.is_none_or(|n| n == 0.) {
        return;
    }
    let until = |key: &str| {
        item[key]
            .as_f64()
            .map(|at| (at as u64).saturating_sub(now / 1000))
    };
    let renewal = until("resetsAt");
    let expiry = until("expiresAt");
    let label = compact(
        item["name"].as_str().unwrap_or_default(),
        width.saturating_sub(6).min(28),
    );
    let mut row = Line::from(vec!["  ".into(), label.fg(FG)]);
    if expiry == Some(0) || renewal == Some(0) {
        let note = if expiry == Some(0) {
            tr("expired")
        } else {
            tr("reset · refresh")
        };
        field(lines, &mut row, width, note.fg(WARN));
        lines.push(row);
        return;
    }

    if unlimited {
        field(lines, &mut row, width, tr("Unlimited").fg(ACCENT));
    } else if let Some(left) = item["remaining"].as_f64() {
        let total = item["total"].as_f64();
        let unit = item["unit"].as_str().unwrap_or_default();
        // Use one display value for text, color and fill. Custom units have no
        // declared monetary precision, so retain their small-value marker.
        let left = if item["type"] == "subscription"
            && matches!(unit, "CNY" | "USD")
            && total.is_some_and(|n| n > 0.)
            && (0.0..0.005).contains(&left)
        {
            0.
        } else {
            left
        };
        let amount = match total {
            Some(n) => format!("{}/{} {unit}", quantity(left), quantity(n)),
            None => format!("{} {unit}", quantity(left)),
        };
        let amount = amount.fg(if left == 0. { DANGER } else { FG });
        if let Some(total) = total.filter(|n| *n > 0.) {
            progress(
                lines,
                &mut row,
                width,
                amount,
                left / total,
                used.is_some() || item["type"] == "subscription",
            );
        } else {
            field(lines, &mut row, width, amount);
        }
    } else {
        field(lines, &mut row, width, tr("unavailable").fg(WARN));
    }
    if let Some(n) = used {
        field(
            lines,
            &mut row,
            width,
            format!("{} {term0}", quantity(n), term0 = tr("used")).fg(MUTED),
        );
    }
    if let Some(t) = renewal {
        field(lines, &mut row, width, format!("↻ {}", reset(t)).fg(CURSOR));
    }
    if let Some(t) = expiry {
        field(
            lines,
            &mut row,
            width,
            format!("{term0} {}", reset(t), term0 = tr("expires in")).fg(MUTED),
        );
    }
    if item["displayOnly"] == true {
        field(lines, &mut row, width, tr("display only").fg(WARN));
    }
    lines.push(row);
}

fn account(q: &Value, width: usize, now: u64, refresh: Refresh) -> Vec<Line<'static>> {
    let elapsed = q["checkedAt"].as_u64().map(|at| now.saturating_sub(at));
    let state = if q["checking"] == true {
        tr("checking").fg(CURSOR)
    } else if q["failed"] == true {
        if elapsed.is_some() {
            tr("failed")
        } else {
            tr("unavailable")
        }
        .fg(WARN)
    } else if q["stale"] == true {
        tr("stale").fg(WARN)
    } else {
        Span::default()
    };
    let reserved = if elapsed.is_some() {
        if state.width() == 0 {
            9
        } else {
            state.width() + 12
        }
    } else {
        17
    };
    let name = compact(
        q["id"].as_str().unwrap_or_default(),
        width.saturating_sub(reserved),
    );
    let mut lines = vec![heading(&name, state, width, elapsed, refresh)];
    if let Some(billing) = q["billing"].as_str() {
        lines.push(format!("  {billing}").fg(MUTED).into());
    }
    for b in items(&q["budgets"]) {
        let id = compact(
            b["id"].as_str().unwrap_or_default(),
            width.saturating_sub(19).min(16),
        );
        let mut row = Line::from(format!("  {loc0} {id}", loc0 = tr("Budget")).fg(MUTED));
        let unit = b["unit"]
            .as_str()
            .map(|s| format!(" {s}"))
            .unwrap_or_default();
        let color = if b["eligible"] == true { FG } else { WARN };
        match (b["remaining"].as_f64(), b["allowance"].as_f64()) {
            _ if b["reason"] == "unlimited" => {
                field(&mut lines, &mut row, width, tr("Unlimited").fg(ACCENT))
            }
            _ if b["reason"] == "unavailable" => {
                field(&mut lines, &mut row, width, tr("unavailable").fg(WARN))
            }
            (Some(left), Some(limit)) if limit > 0. => {
                let amount = format!("{}/{}{unit}", quantity(left), quantity(limit)).fg(color);
                progress(&mut lines, &mut row, width, amount, left / limit, true);
            }
            (Some(left), Some(limit)) => field(
                &mut lines,
                &mut row,
                width,
                format!("{}/{}{unit}", quantity(left), quantity(limit)).fg(WARN),
            ),
            (Some(left), None) => field(
                &mut lines,
                &mut row,
                width,
                format!("{}{unit} {term0}", quantity(left), term0 = tr("left")).fg(color),
            ),
            _ => field(&mut lines, &mut row, width, tr("unavailable").fg(WARN)),
        }
        if let Some(held) = b["reserved"].as_f64().filter(|n| *n > 0.) {
            field(
                &mut lines,
                &mut row,
                width,
                format!("{} {term0}", quantity(held), term0 = tr("held")).fg(CURSOR),
            );
        }
        if let Some(spent) = b["spent"].as_f64() {
            field(
                &mut lines,
                &mut row,
                width,
                format!("{} {term0}", quantity(spent), term0 = tr("used")).fg(MUTED),
            );
        }
        if row.width() > 0 {
            lines.push(row);
        }
        if let Some(extra) = b["emergencyRemaining"].as_f64() {
            lines.push(
                format!(
                    "  {term0} {}",
                    quantity(extra),
                    term0 = tr("Emergency up to")
                )
                .fg(WARN)
                .into(),
            );
        }
    }
    // Keep wallet balances visible before long subscription lists.
    let counters = items(&q["items"]);
    for item in counters
        .iter()
        .filter(|i| i["type"] == "balance")
        .chain(counters.iter().filter(|i| i["type"] != "balance"))
    {
        counter(&mut lines, item, width, now);
    }
    lines
}

fn platforms(values: &[Value], runs: &[Value], width: usize, now: u64) -> Vec<Line<'static>> {
    // Activity comes from the live run snapshot, independent of quota polling.
    let mut active = std::collections::HashMap::<&str, usize>::new();
    for run in runs {
        if run["status"] == "running"
            && run["parent"].is_string()
            && let Some(platform) = run["executorTarget"]["platform"].as_str()
        {
            *active.entry(platform).or_default() += 1;
        }
    }
    let mut lines = Vec::new();
    let healthy = |source: &Value| {
        source["phase"] == "healthy"
            && !source["blocked"].is_string()
            && source["trial"] != true
            && !source["next"].is_u64()
    };
    if active.is_empty()
        && values
            .iter()
            .all(|p| healthy(p) && items(&p["models"]).iter().all(healthy))
    {
        let mut row = Line::from(tr("  Healthy").fg(ACCENT));
        for p in values {
            let name = compact(
                p["id"].as_str().unwrap_or_default(),
                width.saturating_sub(4),
            );
            field(&mut lines, &mut row, width, name.fg(FG));
        }
        lines.push(row);
        return lines;
    }
    for p in values {
        let models = items(&p["models"]).iter().filter(|m| !healthy(m));
        for (level, source) in std::iter::once(p).chain(models).enumerate() {
            let state = source["blocked"]
                .as_str()
                .or_else(|| source["phase"].as_str())
                .unwrap_or("unknown");
            let indent = if level == 0 { "  " } else { "    ↳ " };
            let id = compact(
                source["id"].as_str().unwrap_or_default(),
                width.saturating_sub(indent.width() + tr(state).width() + 4),
            );
            let mut row = Line::from(vec![
                format!("{indent}{id}  ").fg(FG),
                tr(state)
                    .to_owned()
                    .fg(if state == "healthy" { ACCENT } else { WARN }),
            ]);
            if level == 0
                && let Some(count) = p["id"].as_str().and_then(|id| active.get(id))
            {
                let label = if *count == 1 {
                    tr("● Active").to_owned()
                } else {
                    format!("● Active × {count}")
                };
                field(&mut lines, &mut row, width, label.fg(ACCENT).bold());
            }
            let extra = if source["trial"] == true {
                tr("checking").into()
            } else if let Some(next) = source["next"].as_u64() {
                let seconds = next.saturating_sub(now).div_ceil(1000);
                if seconds < 60 {
                    format!("{loc0} {seconds}s", loc0 = tr("retry in"))
                } else {
                    format!("{term0} {}", reset(seconds), term0 = tr("retry in"))
                }
            } else if state != "healthy" && p["mode"] == "task" {
                tr("awaiting task").into()
            } else {
                String::new()
            };
            if !extra.is_empty() {
                if row.width() + 2 + extra.width() > width.saturating_sub(2) {
                    lines.push(row);
                    row = Line::default();
                }
                row.push_span(format!("  {extra}").fg(CURSOR));
            }
            lines.push(row);
        }
    }
    lines
}

enum Part {
    Row(Line<'static>),
    Card(Vec<Line<'static>>),
}

impl Part {
    fn group(label: &str, width: usize) -> Self {
        let mut line = Line::from(format!("  {label}  ").fg(CURSOR).bold());
        line.push_span("─".repeat(width.saturating_sub(line.width())).fg(MUTED));
        Self::Row(line)
    }

    fn height(&self) -> usize {
        match self {
            Self::Row(_) => 1,
            // The first line is the top border's title.
            Self::Card(lines) => lines.len() + 1,
        }
    }

    fn draw(self, f: &mut Frame, area: Rect, offset: usize, selected: bool) {
        match self {
            Self::Row(line) => f.render_widget(line, area),
            Self::Card(lines) => {
                let end = offset + area.height as usize;
                let mut borders = Borders::LEFT | Borders::RIGHT;
                if end > lines.len() {
                    borders |= Borders::BOTTOM;
                }
                let mut frame = panel_frame(selected);
                // Repeat the title after scrolling, provided a body row still fits.
                let mut start = offset;
                if start == 0 || start + 1 < end.min(lines.len()) {
                    borders |= Borders::TOP;
                    let mut title = lines[0].clone();
                    title.push_span(" ");
                    frame = frame.title(title);
                    start += 1;
                }
                let body: Vec<_> = lines.into_iter().skip(start).take(end - start).collect();
                f.render_widget(
                    Paragraph::new(body).block(frame.borders(borders)),
                    area.inner(Margin::new(1, 0)),
                );
            }
        }
    }
}

pub(super) fn draw(f: &mut Frame, app: &App) {
    let area = f.area();
    let width = area.width.saturating_sub(2).min(70);
    let content = width.saturating_sub(4) as usize;
    let mut parts = Vec::new();
    let cards = app.usage_cards();
    let selected = app.usage_index(&cards);
    let cards_empty = cards.is_empty();
    let mut lines = Vec::new();
    match (&app.quota, &app.quota_error) {
        (None, _) if !app.online => lines.push(tr("  Daemon offline").fg(WARN).into()),
        (None, None) => lines.push(tr("  Checking quota…").fg(CURSOR).into()),
        (None, Some(e)) => {
            if e == "not found" {
                lines.push(
                    tr("  This daemon does not support usage queries.")
                        .fg(WARN)
                        .into(),
                );
                lines.push(tr("  Restart the daemon when idle.").into());
            } else {
                lines.push(tr("  Cannot query the daemon.").fg(WARN).into());
                lines.push(format!("  {e}").fg(CURSOR).into());
            }
        }
        (Some(_), _) => {
            let now = crate::transcript::now_ms();
            let mut architects = false;
            let mut accounts = false;
            for (target, value) in cards {
                let mut card = Vec::new();
                let refresh = refresh_status(app, &target);
                match &target {
                    UsageTarget::Architect(id, group) => {
                        if !architects {
                            parts.push(Part::group(tr("Architects"), content));
                            architects = true;
                        }
                        let mut name = id.clone();
                        if let Some(first) = name.get_mut(..1) {
                            first.make_ascii_uppercase();
                        }
                        if group.is_some() {
                            let family =
                                crate::transcript::sanitize(value["name"].as_str().unwrap_or("—"));
                            name.push_str(&format!(" · {family}"));
                        }
                        section(&mut card, &name, value, content, now, refresh);
                    }
                    UsageTarget::Account(_) => {
                        if !accounts {
                            parts.push(Part::group(tr("Executor accounts"), content));
                            accounts = true;
                        }
                        card = account(value, content, now, refresh);
                    }
                    UsageTarget::Platforms => {
                        let runs = if app.online {
                            items(&app.data["runs"])
                        } else {
                            &[]
                        };
                        card.push(heading(
                            tr("Executor platforms"),
                            Span::default(),
                            content,
                            None,
                            refresh,
                        ));
                        card.extend(platforms(items(value), runs, content, now));
                    }
                }
                if matches!(refresh, Refresh::Failed)
                    && let Some(at) = value["checkedAt"].as_u64()
                {
                    card.insert(
                        1,
                        format!(
                            "  {term0} {}",
                            age(now.saturating_sub(at) / 1000),
                            term0 = tr("Last updated")
                        )
                        .fg(MUTED)
                        .into(),
                    );
                }
                parts.push(Part::Card(card));
            }
        }
    }
    let rows = lines.len() + parts.iter().map(Part::height).sum::<usize>();
    let height = (rows + 3).min(area.height as usize) as u16;
    let r = Rect::new(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    );
    clear_overlay(f, r);
    let title = if !app.online && app.quota.is_some() {
        tr("Usage · Offline · last snapshot")
    } else {
        tr("Usage")
    };
    let outer = panel(title, cards_empty);
    let inner = outer.inner(r);
    f.render_widget(outer, r);
    let footer = inner.bottom().saturating_sub(1);
    let available = inner.height.saturating_sub(1) as usize;
    let max_scroll = rows.saturating_sub(available);
    let mut positions = Vec::new();
    let mut top = lines.len();
    for part in &parts {
        if matches!(part, Part::Card(_)) {
            positions.push((top, part.height()));
        }
        top += part.height();
    }
    let mut offset = app.quota_scroll.get().min(max_scroll);
    if let Some(&(top, height)) = positions.get(selected) {
        let limit = height.saturating_sub(available);
        app.quota_limit.set(limit);
        app.quota_page.set(available.saturating_sub(2).max(1));
        let inside = app.quota_inside.get().min(limit);
        app.quota_inside.set(inside);
        if limit > 0 {
            offset = top + inside;
        } else if selected == 0 {
            offset = (top + height).saturating_sub(available);
        } else if selected + 1 == positions.len() {
            offset = max_scroll;
        } else {
            // Reveal the next title (including a possible group heading)
            // when there is room, without clipping the selected frame.
            let reveal = (positions[selected + 1].0 + 1).min(top + available);
            offset = offset.clamp(reveal.saturating_sub(available), top);
        }
    }
    offset = offset.min(max_scroll);
    app.quota_scroll.set(offset);
    let mut card_index = 0;
    let mut y = inner.y;
    for part in lines.into_iter().map(Part::Row).chain(parts) {
        if y >= footer {
            break;
        }
        let highlight = matches!(part, Part::Card(_)) && card_index == selected;
        if matches!(part, Part::Card(_)) {
            card_index += 1;
        }
        let height = part.height();
        if offset >= height {
            offset -= height;
            continue;
        }
        let visible = (height - offset).min((footer - y) as usize) as u16;
        part.draw(
            f,
            Rect::new(inner.x, y, inner.width, visible),
            offset,
            highlight,
        );
        offset = 0;
        y += visible;
    }
    if inner.height > 0 {
        f.render_widget(
            Line::from(if app.quota_busy() || !app.online {
                tr("j/k select  Esc close ")
            } else if inner.width < 31 {
                tr("j/k  r  R all  Esc ")
            } else if inner.width < 51 {
                tr("j/k select  r  R all  Esc close")
            } else if app.quota_limit.get() > 0 {
                tr("j/k select  PgUp/Dn  r selected  R all  Esc close ")
            } else {
                tr("j/k select   r selected   R all   Esc close  ")
            })
            .right_aligned()
            .fg(CURSOR),
            Rect::new(inner.x, footer, inner.width, 1),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn limited_window_without_utilization_and_older_sibling_have_distinct_evidence() {
        let now = 1_700_000_000_000u64;
        let q = json!({"state":"exhausted","checkedAt":now,"windows":[
            {"minutes":300,"resetsAt":now/1000+60,"limited":true},
            {"minutes":10080,"resetsAt":now/1000+3600,"usedPercent":31,"cached":true},
            {"minutes":90,"resetsAt":now/1000+240},
            {"minutes":30,"resetsAt":now/1000-1,"cached":true,"usedPercent":42},
        ]});
        let mut lines = vec![];
        section(&mut lines, "Example", &q, 68, now, Refresh::Idle);
        let rows: Vec<_> = lines.iter().map(ToString::to_string).collect();
        assert!(rows[0].contains("exhausted"));
        assert!(rows[1].contains("0% left") && rows[1].contains("resets in 1m"));
        assert!(rows[2].contains("69% left (cached)"));
        assert!(!rows[3].contains('%') && rows[3].contains('—'));
        assert_eq!(rows.len(), 4);
    }
    #[test]
    fn an_expired_window_does_not_hide_a_sibling_or_make_it_fresh() {
        let now = 1_700_000_000_000u64;
        let q = json!({"state":"exhausted","checkedAt":now,"windows":[
            {"minutes":300,"resetsAt":now/1000+60,"limited":true},
            {"minutes":10080,"resetsAt":now/1000,"usedPercent":31},
            {"minutes":90,"resetsAt":now/1000+240,"usedPercent":3,"cached":true},
        ]});
        let mut lines = vec![];
        section(&mut lines, "Example", &q, 68, now, Refresh::Idle);
        let rows: Vec<_> = lines.iter().map(ToString::to_string).collect();
        assert!(rows[0].contains("reset · refresh"));
        assert_eq!(rows.len(), 3);
        assert!(rows[1].contains("5h") && rows[1].contains("0% left"));
        assert!(rows[2].contains("97% left (cached)"));
    }

    #[test]
    fn percentages_distinguish_both_endpoints_from_small_differences() {
        for (used, left, budget) in [
            (0., "100%", "100.0%"),
            (0.001, ">99.99%", ">99.9%"),
            (0.1, "99.9%", "99.9%"),
            (99.999, "<0.01%", "<0.1%"),
            (100., "0%", "0.0%"),
        ] {
            let q = json!({"windows":[{"minutes":300,"usedPercent":used}]});
            let mut lines = vec![];
            section(&mut lines, "Example", &q, 68, 0, Refresh::Idle);
            assert!(lines[1].to_string().contains(&format!(" {left} left")));
            lines.clear();
            let item = json!({"used":used, "remaining":100.-used, "total":100.});
            counter(&mut lines, &item, 68, 0);
            assert!(
                lines[0].to_string().ends_with(&format!(" {budget}")),
                "{used} {budget} {:?}",
                lines[0].to_string()
            );
        }
    }

    #[test]
    fn usage_rounds_amounts_and_distinguishes_small_balances_from_zero() {
        for (n, label) in [
            (0., "0"),
            (0.0000001, "<0.01"),
            (0.0099, "<0.01"),
            (0.01, "0.01"),
            (0.4199, "0.42"),
            (1.2, "1.2"),
            (49.876, "49.88"),
            (72.000002, "72"),
            (9876.999998, "9877"),
            (10_000. / 3., "3333.33"),
        ] {
            assert_eq!(quantity(n), label);
        }
    }

    #[test]
    fn usage_credits_do_not_label_a_subscription_exhausted() {
        let q = json!({"checkedAt":1000,"state":"available","usageCredits":{"state":"disabled","checkedAt":1000}});
        let mut lines = Vec::new();
        section(&mut lines, "Claude", &q, 66, 1000, Refresh::Idle);
        assert!(lines[0].to_string().contains("available"));
        assert_eq!(lines[1].to_string(), "  Usage credits · disabled");
    }
    #[test]
    fn credit_refusal_keeps_subscription_windows_separate() {
        let q = json!({"checkedAt":1000,"state":"available","windows":[{"minutes":300,"usedPercent":14},{"minutes":10080,"usedPercent":41}],"creditLimits":[{"model":"pro","resetsAt":86401}]});
        let mut lines = Vec::new();
        section(&mut lines, "Claude", &q, 66, 1000, Refresh::Idle);
        assert!(lines[0].to_string().contains("available"));
        assert!(
            lines[1]
                .to_string()
                .contains("pro · usage credits required")
        );
        assert!(lines[2].to_string().contains("Credit reset"));
        assert!(lines[3].to_string().contains("86% left"));
        assert!(lines[4].to_string().contains("59% left"));
    }
    #[test]
    fn usage_age_tracks_each_observation_and_fits_the_header() {
        let now = 200_000_000;
        for (seconds, expected) in [
            (0, "just now"),
            (59, "59s ago"),
            (60, "1m ago"),
            (3600, "1h ago"),
            (86400, "1d ago"),
        ] {
            let q = json!({"checkedAt":now-seconds*1000,"windows":[{"usedPercent":25}]});
            let mut lines = Vec::new();
            section(&mut lines, "Claude", &q, 66, now, Refresh::Idle);
            assert!(
                lines[0]
                    .to_string()
                    .ends_with(&format!("Updated {expected}"))
            );
            assert_eq!(lines[0].width(), 62);
        }
        for (ms, expected) in [(0, "now"), (18000, "18s"), (240000, "4m")] {
            let q = json!({"id":"very-long-account-name","checkedAt":now-ms});
            let card = account(&q, 29, now, Refresh::Idle);
            assert!(card[0].to_string().ends_with(expected));
            assert!(card[0].width() <= 27);
        }
        let mut lines = Vec::new();
        let q = json!({"checkedAt":now+1000,"state":"available"});
        section(&mut lines, "Codex", &q, 33, now, Refresh::Idle);
        assert!(lines[0].to_string().ends_with("just now"));
        section(&mut lines, "Codex", &q, 24, now, Refresh::Idle);
        assert_eq!(lines[1].to_string(), "  Codex   available");
        section(
            &mut lines,
            "Claude",
            &json!({"checkedAt":now,"state":"unknown"}),
            66,
            now,
            Refresh::Idle,
        );
        assert_eq!(lines[2].to_string(), "  Claude   no current data");
    }

    #[test]
    fn confirming_quota_keeps_the_previous_age_and_reset() {
        let mut lines = Vec::new();
        let q = json!({"checkedAt":1000,"state":"unknown","pendingConfirmation":true,
            "windows":[{"minutes":300,"usedPercent":14,"resetsAt":3721}]});
        section(&mut lines, "Client", &q, 66, 121000, Refresh::Idle);
        assert!(lines[0].to_string().contains("confirming"));
        assert!(lines[0].to_string().contains("Updated 2m ago"));
        assert!(lines[1].to_string().contains("86% left"));
        assert!(lines[1].to_string().contains("resets in 1h 0m"));
        lines.clear();
        section(&mut lines, "Client", &q, 32, 3721000, Refresh::Idle);
        assert!(lines[0].to_string().contains("reset · refresh"));
        assert_eq!(lines.len(), 1);
    }
}
