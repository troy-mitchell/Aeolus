//! The console uses the daemon's turn order. None of these rows enter the
//! router history or change the recipient of the main editor.
use super::*;
use crate::archive;
use unicode_segmentation::UnicodeSegmentation;

fn index(value: &Value) -> Option<usize> {
    usize::try_from(value.as_u64()?).ok()
}

pub(crate) fn selected(data: &Value, message: Message) -> Option<&Value> {
    items(&data["timeline"]).iter().find(|turn| match message {
        Message::Prompt(i) => index(&turn["exchange"]) == Some(i),
        Message::Entry(i) | Message::Excerpt(i) => {
            items(&turn["entries"]).iter().any(|v| index(v) == Some(i))
        }
        Message::Card(i) | Message::Preview(i) => index(&turn["run"]) == Some(i),
        _ => false,
    })
}

pub(crate) fn target<'a>(data: &'a Value, turn: &Value) -> Option<&'a Value> {
    items(&data["entries"]).get(index(&turn["target"])?)
}

pub(crate) fn key(data: &Value, turn: &Value) -> Option<String> {
    if let Some(i) = index(&turn["exchange"]) {
        let id = items(&data["exchanges"]).get(i)?["id"].as_str()?;
        return Some(format!("exchange:{id}"));
    }
    let id = target(data, turn)?["id"].as_str()?;
    Some(format!("entry:{id}"))
}

// Bound the work as well as the result. A folded report can contain a
// megabyte table or one very long untrusted line.
fn excerpt(text: &str, width: usize) -> String {
    let max = width.clamp(8, 140);
    let prefix = &text[..text.floor_char_boundary(1024)];
    let clean = sanitize(&crate::markdown::flatten(prefix));
    let mut end = 0;
    let mut cells = 0;
    for cluster in clean.graphemes(true) {
        cells += cluster.width();
        if cells > max.saturating_sub(1) {
            break;
        }
        end += cluster.len();
    }
    if end < clean.len() || prefix.len() < text.len() {
        format!("{}…", &clean[..end])
    } else {
        clean
    }
}

fn compact(lines: &mut Lines, label: &str, text: &str, width: usize, color: Color) {
    let mut body = excerpt(text, width.saturating_sub(label.width() + 4));
    // What the user wrote keeps its emphasis, as in the open message.
    if color == OK {
        body = crate::markdown::plain(&body);
    }
    lines.push(Line::from(vec![
        Span::styled(format!(" {label} · "), color),
        Span::styled(body, FG),
    ]));
}

fn progress(
    lines: &mut Lines,
    app: &App,
    run: &Value,
    jobs: &[&Value],
    width: usize,
    folded: bool,
) {
    let (name, duration) = turn_identity(app, run);
    let (status, color) = card_phase(run);
    let mut label = format!("   {name} · {status}");
    if run["started"].is_number() {
        label += &format!(" · {duration}");
    }
    let top = lines.len();
    let live = matches!(
        run["status"].as_str(),
        Some("running" | "delegated" | "waiting_quota" | "queued" | "waiting" | "uncertain")
    );
    if live && let Some(id) = run["subject"].as_str() {
        label += &format!(" · {}", truncate(app.title(id), 64));
    }
    lines.push(Line::from(label.fg(if live || run["status"] == "failed" {
        color
    } else {
        MUTED
    })));
    if !live {
        return;
    }

    let now = now_ms();
    if run["status"] == "waiting_quota"
        && let Some(at) = run["quotaWait"]["checkAt"].as_u64()
    {
        lines.push(Line::from(
            format!(
                "   {} {}",
                tr("Next quota check in"),
                span_precise(at.saturating_sub(now))
            )
            .fg(WARN),
        ));
    }
    if !app.online {
        lines.push(Line::from(
            tr("   Offline · activity may be stale").fg(DANGER),
        ));
    }
    if folded {
        super::takeover(lines, run);
        super::progress::latest(lines, run, width);
        if let Some(wait) = wait_status(run, now) {
            lines.push(Line::from(format!("   {wait}").fg(WARN)));
        }
    } else {
        architect_progress(lines, run, now, width);
        if let Some(step) = current_step(run, now) {
            lines.push(Line::from(format!("   {step}").fg(FG)));
        }
    }
    if live_children(run) {
        super::subagents::list(lines, run, width, !folded);
    }
    if !jobs.is_empty() || run["parallel"]["total"].as_u64().unwrap_or(0) > 0 {
        parallel_lines(lines, run, false);
    }
    for job in jobs.iter().filter(|job| job["subject"] == run["subject"]) {
        let (phase, color) = card_phase(job);
        let mut label = format!("   {} · {phase}", executor_label(job));
        if job["started"].is_number() {
            label += &format!(" · {}", elapsed(job));
        }
        lines.push(Line::from(label.fg(color)));
        if !folded && let Some(step) = current_step(job, now) {
            lines.push(Line::from(format!("     {step}").fg(FG)));
        }
    }
    // It takes the place of the block of the console and keeps its height.
    if !folded {
        let rows = |line| crate::reader::rows(line, width);
        let used = lines[top..].iter().map(rows).sum();
        lines.extend((used..work::ROWS).map(|_| work::blank()));
    }
}

/// The console's notes that it has passed a request on, when the turn shows
/// the work itself. A message to a running turn has an input, and its note
/// says how far it got. After an adoption only the note tells which request
/// was sent.
fn passed<'a>(data: &'a Value, turn: &'a Value, x: &'a Value) -> impl Fn(&Value) -> bool + 'a {
    let entries = items(&data["entries"]);
    let runs = items(&data["runs"]);
    let own = move |e: &Value| e["run"] == x["id"];
    let shows = || {
        let run = index(&turn["run"]).and_then(|i| runs.get(i));
        run.is_some_and(|r| r["parent"].is_null())
            || turn["previous"].is_object()
            || items(&turn["entries"])
                .iter()
                .filter_map(|i| entries.get(index(i)?))
                .any(|e| !own(e))
    };
    let passed = x["kind"] == "dispatch"
        && x["run"].is_string()
        && x["inputId"].is_null()
        && x["previewsRequest"] != true
        && shows();
    move |e| passed && own(e) && !items(&data["inbox"]).iter().any(|n| n["id"] == e["id"])
}

pub(super) fn render(
    app: &App,
    width: usize,
    turns: &[Value],
    blocks: &mut Vec<work::Block>,
) -> (Lines, Starts) {
    let mut starts = Starts::new();
    let mut lines = Lines::new();
    let data = &app.data;
    let runs = items(&data["runs"]);
    let entries = items(&data["entries"]);
    let exchanges = items(&data["exchanges"]);
    let inputs: HashMap<_, _> = items(&data["inputs"])
        .iter()
        .filter_map(|i| Some((i["id"].as_str()?, i)))
        .collect();
    let sent: HashMap<_, _> = entries
        .iter()
        .filter(|e| e["subject"] == "main" && e["role"] == "You")
        .filter_map(|e| Some((e["run"].as_str()?, e["at"].as_u64()?)))
        .collect();
    let titles: HashMap<_, _> = items(&data["subjects"])
        .iter()
        .filter_map(|s| Some((s["id"].as_str()?, truncate(s["title"].as_str()?, 56))))
        .collect();
    let mut jobs: HashMap<&str, Vec<&Value>> = HashMap::new();
    for r in runs {
        if let Some(parent) = r["parent"].as_str()
            && matches!(
                r["status"].as_str(),
                Some("running" | "queued" | "waiting_quota" | "uncertain")
            )
        {
            jobs.entry(parent).or_default().push(r);
        }
    }
    for turn in turns {
        let direct = turn["exchange"].is_null() && target(data, turn).is_some();
        let folded = key(data, turn).is_some_and(|k| direct ^ app.console_folds.contains(&k));
        let title = |row: &Value| row["subject"].as_str().and_then(|id| titles.get(id));
        let input = |e: &Value| e["inputId"].as_str().and_then(|id| inputs.get(id).copied());
        let exchange = index(&turn["exchange"]).and_then(|i| Some((i, exchanges.get(i)?)));
        if let Some((i, x)) = exchange {
            starts.push((lines.len(), Message::Prompt(i)));
            let text = archive::answered(x["text"].as_str().unwrap_or_default());
            let mut label = format!("{} {}", if folded { "▸" } else { "▾" }, tr("You"));
            if let Some(project) = title(x)
                && (folded || x["kind"] != "dispatch" || x["inputId"].is_string())
            {
                label += &format!(" → {project}");
            }
            if folded {
                compact(&mut lines, &label, text, width, ACCENT);
            } else {
                message(&mut lines, &label, text, ACCENT);
            }
            if let Some(cmd) = input(x) {
                lines.push(Line::from(format!("   {}", receipt(cmd)).fg(WARN)));
            }
            if !folded && crate::live::unanswered(&x["status"]) {
                let sent = x["id"].as_str().and_then(|id| sent.get(id).copied());
                work::push(&mut lines, blocks, &app.live, width, x, sent);
            } else if let Some(label) = exchange_status(x) {
                lines.push(Line::from(format!("   {label}").fg(WARN)));
            }
        }
        let passed = exchange.map(|(_, x)| passed(data, turn, x));

        for i in items(&turn["entries"]).iter().filter_map(index) {
            let Some(e) = entries.get(i) else { continue };
            if passed.as_ref().is_some_and(|passed| passed(e)) {
                continue;
            }
            let first = direct && index(&turn["target"]) == Some(i);
            let cmd = first.then(|| input(e)).flatten();
            let author = if e["role"] == "Architect" {
                tr("Architect")
            } else {
                tr("You")
            };
            starts.push((
                lines.len(),
                if folded {
                    Message::Excerpt(i)
                } else {
                    Message::Entry(i)
                },
            ));
            if folded {
                let role = e["role"].as_str().unwrap_or_default();
                let mut label = if first {
                    format!(
                        "▸ {} → {}",
                        author,
                        title(e).map(String::as_str).unwrap_or(tr("Subject"))
                    )
                } else if let Some(adapter) = e["architect"].as_str() {
                    format!("  {}", architect_name(adapter))
                } else {
                    format!("  {}", truncate(tr(role), 60))
                };
                if let Some(cmd) = cmd {
                    label += &format!(" · {}", receipt(cmd));
                }
                if e["pendingAnswer"] == true {
                    label += &format!(" · {}", tr("receipt pending"));
                }
                let text = e["text"].as_str().unwrap_or_default();
                let text = if role == "Console" {
                    archive::spoken(text)
                } else {
                    text.into()
                };
                compact(
                    &mut lines,
                    &label,
                    &text,
                    width,
                    if first { ACCENT } else { OK },
                );
            } else if first {
                let mut label = format!(
                    "▾ {} → {}",
                    author,
                    title(e).map(String::as_str).unwrap_or(tr("Subject"))
                );
                if let Some(cmd) = cmd {
                    label += &format!(" · {}", receipt(cmd));
                }
                message(
                    &mut lines,
                    &label,
                    e["text"].as_str().unwrap_or_default(),
                    ACCENT,
                );
            } else {
                entry(&mut lines, app, e, width);
            }
        }
        // A replaced command stays with its prompt. Only the current card
        // has a live run address for controls and activity.
        if let Some(i) = index(&turn["previous"]["run"])
            && let Some(segment) = index(&turn["previous"]["segment"])
            && let Some(r) = runs.get(i)
            && r["parent"].is_null()
        {
            previous_card(&mut lines, app, r, segment);
        }
        if let Some(i) = index(&turn["run"])
            && let Some(r) = runs.get(i)
            && r["parent"].is_null()
            && let Some(id) = r["id"].as_str()
        {
            if !folded {
                preview_entry(&mut lines, &mut starts, app, i, width);
            }
            starts.push((lines.len(), Message::Card(i)));
            progress(
                &mut lines,
                app,
                r,
                jobs.get(id).map(Vec::as_slice).unwrap_or_default(),
                width,
                folded,
            );
        }
        if lines.last().is_some_and(|l| !l.spans.is_empty()) {
            lines.push(Line::default());
        }
    }
    (lines, starts)
}
