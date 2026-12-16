use super::*;
use serde_json::Value;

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
        0..5 => "just now".into(),
        5..60 => format!("{seconds}s ago"),
        60..3600 => format!("{}m ago", seconds / 60),
        3600..86400 => format!("{}h ago", seconds / 3600),
        _ => format!("{}d ago", seconds / 86400),
    }
}

fn heading(name: &str, state: Span<'static>, width: usize, elapsed: Option<u64>) -> Line<'static> {
    let mut header = Line::from(vec![
        "  ".into(),
        name.to_owned().bold(),
        "   ".into(),
        state,
    ]);
    if let Some(ms) = elapsed {
        let age = age(ms / 1000);
        let room = width.saturating_sub(header.width() + 4);
        if room > age.len() {
            let label = if room > age.len() + "Updated ".len() {
                format!("Updated {age}")
            } else {
                age
            };
            let pad = room - label.len();
            header.push_span(" ".repeat(pad).fg(MUTED));
            header.push_span(label.fg(ACCENT));
        } else {
            let short = age.strip_suffix(" ago").unwrap_or("now");
            let room = width.saturating_sub(header.width() + 2);
            if room > short.len() {
                header.push_span(" ".repeat(room - short.len()));
                header.push_span(short.to_owned().fg(ACCENT));
            }
        }
    }
    header
}

fn section(lines: &mut Vec<Line<'static>>, name: &str, q: &Value, width: usize, now: u64) {
    let windows = items(&q["windows"]);
    let elapsed = q["checkedAt"].as_u64().map(|t| now.saturating_sub(t));
    let stale = elapsed.is_none_or(|ms| ms > 60000);
    let reset_due = windows
        .iter()
        .any(|w| w["resetsAt"].as_u64().is_some_and(|t| t <= now / 1000));
    let state = match q["state"].as_str() {
        Some("available") if !stale && !reset_due => "available".fg(ACCENT),
        Some("exhausted") if !stale && !reset_due => "exhausted".fg(DANGER),
        _ if reset_due => "reset · refresh".fg(WARN),
        _ if stale && !windows.is_empty() => "cached".fg(MUTED),
        _ if !windows.is_empty() => "reported".fg(CURSOR),
        _ => "no current data".fg(MUTED),
    };
    // Unknown windows can have a request timestamp but no observation.
    let elapsed = elapsed.filter(|_| {
        !windows.is_empty() || matches!(q["state"].as_str(), Some("available" | "exhausted"))
    });
    lines.push(heading(name, state, width, elapsed));
    if reset_due {
        return;
    }
    for w in windows {
        let label = match w["minutes"].as_u64() {
            Some(300) => "5h".to_owned(),
            Some(10080) => "7d".to_owned(),
            Some(n) => format!("{n}m"),
            None => "—".to_owned(),
        };
        let left = w["usedPercent"]
            .as_f64()
            .map(|n| (100.0 - n).clamp(0., 100.));
        let until = w["resetsAt"]
            .as_u64()
            .map(|t| reset(t.saturating_sub(now / 1000)));
        let mut row = vec![format!("  {label:<6}").fg(FG)];
        if let Some(n) = left {
            let color = if n <= 10.0 { WARN } else { ACCENT };
            let count = width.saturating_sub(39).min(22);
            if count >= 4 {
                let fill = (count as f64 * n / 100.).round() as usize;
                row.push("━".repeat(fill).fg(color));
                row.push("━".repeat(count - fill).fg(SELECT));
                row.push("  ".into());
            }
            let percent = if n.fract() == 0.0 {
                format!("{n:.0}")
            } else {
                format!("{n:.2}").trim_end_matches('0').to_owned()
            };
            row.push(format!("{percent:>3}% left").fg(FG));
        } else {
            row.push("—".fg(MUTED));
        }
        if let Some(t) = until {
            row.push(
                if width >= 39 {
                    format!("   resets in {t}")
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
    use unicode_width::UnicodeWidthStr;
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
    if n > 0. && n < 0.000001 {
        return "<0.000001".to_owned();
    }
    format!("{n:.6}")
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

fn counter(lines: &mut Vec<Line<'static>>, item: &Value, width: usize, now: u64) {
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
            "expired"
        } else {
            "reset · refresh"
        };
        field(lines, &mut row, width, note.fg(WARN));
        lines.push(row);
        return;
    }

    let used = item["used"].as_f64();
    let unlimited = item["unlimited"] == true;
    if unlimited {
        field(lines, &mut row, width, "Unlimited".fg(ACCENT));
    } else if let Some(left) = item["remaining"].as_f64() {
        let total = item["total"].as_f64();
        let unit = item["unit"].as_str().unwrap_or_default();
        let amount = match total {
            Some(n) => format!("{}/{} {unit}", quantity(left), quantity(n)),
            None => format!("{} {unit}", quantity(left)),
        };
        let amount = amount.fg(if left == 0. { DANGER } else { FG });
        if let Some(total) = total.filter(|n| *n > 0.) {
            let ratio = (left / total).clamp(0., 1.);
            let pct = format!("{:.1}%", ratio * 100.);
            let extra = if used.is_some() { pct.len() + 2 } else { 0 };
            let bar = width
                .saturating_sub(row.width() + amount.width() + extra + 6)
                .min(16);
            if bar >= 6 {
                let fill = (ratio * bar as f64).round() as usize;
                row.push_span("  ");
                row.push_span(
                    "━"
                        .repeat(fill)
                        .fg(if ratio <= 0.1 { WARN } else { ACCENT }),
                );
                row.push_span("━".repeat(bar - fill).fg(SELECT));
            }
            field(lines, &mut row, width, amount);
            if used.is_some() && row.width() + extra + 2 <= width {
                field(lines, &mut row, width, pct.fg(MUTED));
            }
        } else {
            field(lines, &mut row, width, amount);
        }
    } else {
        field(lines, &mut row, width, "unavailable".fg(WARN));
    }
    if let Some(n) = used.filter(|n| !unlimited || *n > 0.) {
        field(
            lines,
            &mut row,
            width,
            format!("{} used", quantity(n)).fg(MUTED),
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
            format!("expires in {}", reset(t)).fg(MUTED),
        );
    }
    if item["displayOnly"] == true {
        field(lines, &mut row, width, "display only".fg(WARN));
    }
    lines.push(row);
}

fn account(q: &Value, width: usize, now: u64) -> Vec<Line<'static>> {
    let elapsed = q["checkedAt"].as_u64().map(|at| now.saturating_sub(at));
    let state = if q["checking"] == true {
        "checking".fg(CURSOR)
    } else if q["failed"] == true && elapsed.is_none() {
        "unavailable".fg(WARN)
    } else if q["stale"] == true {
        "stale".fg(WARN)
    } else {
        "current".fg(ACCENT)
    };
    let reserved = if elapsed.is_some() {
        state.width() + 12
    } else {
        17
    };
    let name = compact(
        q["id"].as_str().unwrap_or_default(),
        width.saturating_sub(reserved),
    );
    let mut lines = vec![heading(&name, state, width, elapsed)];
    if let Some(billing) = q["billing"].as_str() {
        lines.push(format!("  {billing}").fg(MUTED).into());
    }
    for item in items(&q["items"]) {
        counter(&mut lines, item, width, now);
    }
    for b in items(&q["budgets"]) {
        let id = compact(
            b["id"].as_str().unwrap_or_default(),
            width.saturating_sub(19).min(16),
        );
        let label = match b["remaining"].as_f64() {
            Some(n) => format!("{} left", quantity(n)),
            None => "unavailable".to_owned(),
        };
        let mut row = Line::from(format!("  Budget {id}").fg(MUTED));
        field(
            &mut lines,
            &mut row,
            width,
            label.fg(if b["eligible"] == true { FG } else { WARN }),
        );
        if let Some(held) = b["reserved"].as_f64().filter(|n| *n > 0.) {
            field(
                &mut lines,
                &mut row,
                width,
                format!("{} held", quantity(held)).fg(CURSOR),
            );
        }
        if let (Some(spent), Some(limit)) = (b["spent"].as_f64(), b["allowance"].as_f64()) {
            field(
                &mut lines,
                &mut row,
                width,
                format!("{}/{} used", quantity(spent), quantity(limit)).fg(MUTED),
            );
        }
        lines.push(row);
        if let Some(extra) = b["emergencyRemaining"].as_f64() {
            lines.push(
                format!("  Emergency up to {}", quantity(extra))
                    .fg(WARN)
                    .into(),
            );
        }
    }
    lines
}

fn platforms(values: &[Value], width: usize, now: u64) -> Vec<Line<'static>> {
    let mut lines = vec![Line::from("  Executor platforms".fg(CURSOR).bold())];
    for p in values {
        let models = items(&p["models"])
            .iter()
            .filter(|m| m["phase"] != "healthy" || m["blocked"].is_string());
        for (level, source) in std::iter::once(p).chain(models).enumerate() {
            let id = compact(
                source["id"].as_str().unwrap_or_default(),
                width.saturating_sub(21).min(25),
            );
            let state = source["blocked"]
                .as_str()
                .or_else(|| source["phase"].as_str())
                .unwrap_or("unknown");
            let indent = if level == 0 { "  " } else { "    ↳ " };
            let mut row = Line::from(vec![
                format!("{indent}{id}  ").fg(FG),
                state
                    .to_owned()
                    .fg(if state == "healthy" { ACCENT } else { WARN }),
            ]);
            let extra = if source["trial"] == true {
                "checking".into()
            } else if let Some(next) = source["next"].as_u64() {
                let seconds = next.saturating_sub(now).div_ceil(1000);
                if seconds < 60 {
                    format!("retry in {seconds}s")
                } else {
                    format!("retry in {}", reset(seconds))
                }
            } else if state != "healthy" && p["mode"] == "task" {
                "awaiting task".into()
            } else {
                String::new()
            };
            if !extra.is_empty() {
                if row.width() + 2 + extra.len() > width.saturating_sub(2) {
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

pub(super) fn draw(f: &mut Frame, app: &App) {
    let area = f.area();
    let width = area.width.saturating_sub(2).min(70);
    let mut cards = Vec::new();
    let mut accounts_at = None;
    let mut lines = Vec::new();
    match (&app.quota, &app.quota_error) {
        (None, _) if !app.online => lines.push("  Daemon offline".fg(WARN).into()),
        (None, None) => lines.push("  Checking quota…".fg(CURSOR).into()),
        (None, Some(e)) => {
            if e == "not found" {
                lines.push(
                    "  This daemon does not support usage queries."
                        .fg(WARN)
                        .into(),
                );
                lines.push("  Restart the daemon when idle.".into());
            } else {
                lines.push("  Cannot query the daemon.".fg(WARN).into());
                lines.push(format!("  {e}").fg(CURSOR).into());
            }
        }
        (Some(data), error) => {
            if !app.online {
                lines.push("  Offline · last snapshot".fg(WARN).into());
            } else if error.is_some() {
                lines.push("  Refresh failed · last snapshot".fg(WARN).into());
            }
            let now = crate::transcript::now_ms();
            if let Some(values) = data.as_object() {
                let order = items(&app.data["architects"]);
                let mut entries: Vec<_> = values
                    .iter()
                    .filter(|(id, _)| {
                        !matches!(id.as_str(), "executorAccounts" | "executorPlatforms")
                    })
                    .collect();
                entries.sort_by_key(|(id, _)| {
                    order
                        .iter()
                        .position(|v| v == id.as_str())
                        .unwrap_or(usize::MAX)
                });
                for (id, quota) in entries {
                    let mut name = id.clone();
                    if let Some(first) = name.get_mut(..1) {
                        first.make_ascii_uppercase();
                    }
                    let mut card = Vec::new();
                    section(
                        &mut card,
                        &name,
                        quota,
                        width.saturating_sub(4) as usize,
                        now,
                    );
                    cards.push(card);
                }
                let sources = items(&data["executorPlatforms"]);
                if !sources.is_empty() {
                    cards.push(platforms(sources, width.saturating_sub(4) as usize, now));
                }
                let accounts = items(&data["executorAccounts"]);
                if !accounts.is_empty() {
                    accounts_at = Some(cards.len());
                    cards.extend(
                        accounts
                            .iter()
                            .map(|q| account(q, width.saturating_sub(4) as usize, now)),
                    );
                }
            }
        }
    }
    let rows = lines.len()
        + usize::from(accounts_at.is_some())
        + cards.iter().map(Vec::len).sum::<usize>();
    let framed = width >= 35 && rows + cards.len() * 2 + 3 <= area.height as usize;
    let height =
        (rows + if framed { cards.len() * 2 } else { 0 } + 3).min(area.height as usize) as u16;
    let r = Rect::new(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    );
    f.render_widget(Clear, r);
    let outer = panel("Usage", true);
    let inner = outer.inner(r);
    f.render_widget(outer, r);
    let footer = inner.bottom().saturating_sub(1);
    let available = inner.height.saturating_sub(1) as usize;
    let max_scroll = rows.saturating_sub(available);
    let offset = app.quota_scroll.get().min(max_scroll);
    app.quota_scroll.set(offset);
    let mut y = inner.y;
    let group = || Line::from("  Executor accounts".fg(CURSOR).bold());
    if framed {
        y += lines.len() as u16;
        f.render_widget(Paragraph::new(lines), inner);
        for (index, card) in cards.into_iter().enumerate() {
            if accounts_at == Some(index) {
                f.render_widget(group(), Rect::new(inner.x, y, inner.width, 1));
                y += 1;
            }
            let h = card.len() as u16 + 2;
            let rect = Rect::new(inner.x, y, inner.width, h);
            let border = Block::bordered()
                .border_type(ratatui::widgets::BorderType::Rounded)
                .border_style(Style::default().fg(MUTED));
            f.render_widget(
                Paragraph::new(card).block(border),
                rect.inner(Margin::new(1, 0)),
            );
            y += h;
        }
    } else {
        for (index, card) in cards.into_iter().enumerate() {
            if accounts_at == Some(index) {
                lines.push(group());
            }
            lines.extend(card);
        }
        let visible: Vec<_> = lines.into_iter().skip(offset).take(available).collect();
        f.render_widget(Paragraph::new(visible), inner);
    }
    if inner.height > 0 {
        f.render_widget(
            Line::from(if max_scroll > 0 && inner.width < 30 {
                "j/k  r  Esc "
            } else if max_scroll > 0 && inner.width < 36 {
                "j/k scroll r refresh Esc close"
            } else if max_scroll > 0 {
                "j/k scroll   r refresh   Esc close  "
            } else {
                "r refresh   Esc close  "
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
            section(&mut lines, "Claude", &q, 66, now);
            assert!(
                lines[0]
                    .to_string()
                    .ends_with(&format!("Updated {expected}"))
            );
            assert_eq!(lines[0].width(), 62);
        }
        for (ms, expected) in [(0, "now"), (18000, "18s"), (240000, "4m")] {
            let q = json!({"id":"very-long-account-name","checkedAt":now-ms});
            let card = account(&q, 29, now);
            assert!(card[0].to_string().ends_with(expected));
            assert!(card[0].width() <= 27);
        }
        let mut lines = Vec::new();
        let q = json!({"checkedAt":now+1000,"state":"available"});
        section(&mut lines, "Codex", &q, 33, now);
        assert!(lines[0].to_string().ends_with("just now"));
        section(&mut lines, "Codex", &q, 24, now);
        assert_eq!(lines[1].to_string(), "  Codex   available");
        section(
            &mut lines,
            "Claude",
            &json!({"checkedAt":now,"state":"unknown"}),
            66,
            now,
        );
        assert_eq!(lines[2].to_string(), "  Claude   no current data");
    }
}
