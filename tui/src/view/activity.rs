use crate::i18n::tr;
use crate::{
    feed::{rows, selection},
    markdown,
    shell::App,
    theme::*,
    transcript::{
        activity_detail_lines, architect_label, current_step, elapsed, executor_label,
        history_label, now_ms, retry_line, state, supervision,
    },
};
use ratatui::{prelude::*, widgets::Paragraph};
pub fn render(f: &mut Frame, app: &App, area: Rect, active: bool) {
    let id = &app.tabs[app.tab].id;
    let title = if id == "main" {
        tr("All")
    } else {
        app.title(id)
    };
    let b = super::panel(&format!("{loc0} · {title}", loc0 = tr("Activity")), active);
    let inner = b.inner(area);
    f.render_widget(b, area);
    let rows = rows(&app.data, id);
    let mut lines = Vec::new();
    if !app.online {
        lines.push(Line::from(
            tr(" Offline · activity may be stale").fg(DANGER),
        ));
    }
    if rows.is_empty() {
        lines.push(Line::from(tr(" No activity").fg(MUTED)))
    }
    let mut selected = 0;
    let cursor = selection(&rows, app.feed_target.as_deref());
    let now = now_ms();
    for (i, row) in rows.iter().enumerate() {
        let r = row.run;
        let highlight = active && i == cursor;
        if highlight {
            selected = lines.len()
        }
        // Keep the parent row stable while its current child owns execution.
        let latest_child = row.child(&app.data);
        let visible = latest_child
            .filter(|_| r["status"] == "delegated" && r["group"].is_null())
            .unwrap_or(r);
        let color = match visible["status"].as_str() {
            Some("failed" | "waiting" | "uncertain") => DANGER,
            Some("completed") => OK,
            Some("cancelled") => MUTED,
            _ => WARN,
        };
        let name = if id == "main" {
            app.title(row.subject)
        } else {
            r["text"].as_str().unwrap_or("")
        };
        let mut line = Line::from(vec![
            format!(" {} ", state(visible)).fg(color),
            name.lines().next().unwrap_or("").to_owned().fg(FG),
        ]);
        if highlight {
            line = line.bg(SELECT)
        }
        lines.push(line);
        lines.push(Line::from(
            format!("  {}", architect_label(app, r)).fg(MUTED),
        ));
        history_label(&mut lines, r, Some(inner.width));
        crate::transcript::parallel_lines(&mut lines, r, i == cursor);
        crate::transcript::architect_progress(&mut lines, r, now);
        crate::transcript::subagent_lines(&mut lines, r, inner.width as usize, i == cursor);
        if let Some(step) = current_step(r, now) {
            lines.push(Line::from(format!("  {step}").fg(FG)));
        }
        if i == cursor && r["activity"].is_object() {
            activity_detail_lines(&mut lines, app, r, 6, "  ");
        }
        if let Some(jobs) = r["group"]["jobs"].as_array() {
            for job in crate::shell::items(&app.data["runs"]).iter().filter(|j| {
                j["parent"] == r["id"] && j["subject"] == r["subject"] && jobs.contains(&j["id"])
            }) {
                lines.push(Line::from(
                    format!(
                        "  ↳ {} · {} · {}",
                        executor_label(job),
                        state(job),
                        elapsed(job)
                    )
                    .fg(MUTED),
                ));
                if i == cursor {
                    crate::transcript::claims(&mut lines, job, false);
                }
            }
        } else if let Some(c) = latest_child {
            lines.push(Line::from(
                format!("  ↳ {} · {}", executor_label(c), elapsed(c)).fg(MUTED),
            ));
            history_label(&mut lines, c, Some(inner.width));
            if let Some(step) = current_step(c, now) {
                lines.push(Line::from(format!("  {step}").fg(FG)));
            }
            if let Some(check) = supervision(c, false) {
                lines.push(Line::from(format!("  {check}").fg(MUTED)));
            }
            if i == cursor {
                activity_detail_lines(&mut lines, app, c, 6, "  ");
            } else if let Some((text, retry_color)) = retry_line(c) {
                lines.push(Line::from(format!("  {text}").fg(retry_color)));
            }
        }
        if visible["status"] == "uncertain"
            && let Some(progress) = visible["progress"].as_str()
        {
            lines.push(Line::from(
                format!("  {loc0}: {progress}", loc0 = tr("Last")).fg(MUTED),
            ));
        }
        let detail = ["question", "result", "progress", "text"]
            .iter()
            .filter(|k| **k != "question" || visible["status"] == "waiting")
            .filter(|k| **k != "progress" || visible["activity"]["current"].is_null())
            .filter_map(|k| visible[*k].as_str())
            .find(|v| !v.trim().is_empty() && v.trim() != name.trim());
        if let Some(v) = detail {
            let trimmed = v.trim();
            let sample: String = trimmed.chars().take(240).collect();
            let snippets = markdown::render(
                &sample,
                inner.width.saturating_sub(2).max(1) as usize,
                &Theme::default(),
            );
            let non_empty: Vec<_> = snippets.into_iter().filter(|l| l.width() > 0).collect();
            let truncated = trimmed.chars().count() > 240 || non_empty.len() > 2;
            for mut line in non_empty.into_iter().take(2) {
                line.spans.insert(0, Span::raw("  "));
                lines.push(line);
            }
            if truncated {
                lines.push(Line::from(tr("  Truncated · Enter for details").fg(MUTED)));
            }
        }
        lines.push(Line::default());
    }
    f.render_widget(
        Paragraph::new(lines).scroll(((selected as u16 + 3).saturating_sub(inner.height), 0)),
        inner,
    );
}
